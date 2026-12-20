import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveSecret } from '../../src/integrations/ingress.js'
import {
  DEFAULT_NOTIFY_EVENTS, createNotify, dingtalkBody, dingtalkSign, dingtalkUrl, normalizeEndpoint, noticeFor,
} from '../../src/integrations/notify.js'

/**
 * Outbound notices: which events become notices, the endpoint filter, the
 * DingTalk message and signature, and the rule that a failing receiver never
 * reaches the bus.
 */

const ISSUE = { id: 'issue-1', title: 'ship it', state: 'blocked', workspaceTitle: 'demo' }
const event = (type, payload = {}) => ({ id: `e-${type}-${Math.random()}`, type, payload: { issueId: 'issue-1', ...payload } })

function harness(outbound, { respond, now } = {}) {
  const calls = []
  const runtime = { status: {} }
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    if (respond) return respond(url, init)
    return { ok: true, status: 200, json: async () => ({ errcode: 0 }) }
  }
  const notify = createNotify({ runtime, config: { notify: { outbound } }, fetchImpl, now })
  return { calls, runtime, notify }
}

test('blocks are graded: needs=agent is silent, human (or missing) notifies', () => {
  assert.equal(noticeFor(event('issue.blocked', { reason: 'waiting for subtask', needs: 'agent' }), ISSUE), null)
  assert.equal(noticeFor(event('issue.blocked', { reason: 'need a token', needs: 'human' }), ISSUE).type, 'issue.blocked')
  const legacy = noticeFor(event('issue.blocked', { reason: 'old caller' }), ISSUE)
  assert.equal(legacy.type, 'issue.blocked')
  assert.equal(legacy.reason, 'old caller')
  // automatic stops (relive budget, start retries, task budget) are human blocks
  assert.equal(noticeFor(event('issue.blocked', { reason: '自动续跑已达 3 次', automated: true }), ISSUE).type, 'issue.blocked')
})

test('reviewer verdicts, skipped reviews, submissions and task receipts map to notice types', () => {
  assert.equal(noticeFor(event('issue.machine_reviewed', { verdict: 'accept', note: 'ok' })).type, 'issue.machine_reviewed')
  assert.equal(noticeFor(event('issue.reviewed', { verdict: 'reject', machine: true })).type, 'issue.machine_reviewed')
  assert.equal(noticeFor(event('issue.reviewed', { verdict: 'accept' })), null, 'a human verdict is not a machine notice')
  assert.equal(noticeFor(event('issue.review_skipped', { summary: '审查员未派出：same' })).type, 'issue.review_skipped')
  assert.equal(noticeFor(event('issue.submitted', { summary: 'done' })).type, 'issue.submitted')
  assert.equal(noticeFor(event('task.failed', { taskId: 't1' })).type, 'task.failed')
  assert.equal(noticeFor(event('task.completed', { taskId: 't1', notify: false })), null)
  assert.equal(noticeFor(event('issue.commented')), null)
})

test('an endpoint without events keeps the old behaviour: task.completed only', async () => {
  assert.deepEqual([...normalizeEndpoint({ url: 'https://example.test/hook' }).events], [...DEFAULT_NOTIFY_EVENTS])
  const { calls, notify } = harness([{ url: 'https://example.test/hook' }])
  notify.onEvent(event('issue.blocked', { reason: 'x' }), ISSUE)
  notify.onEvent(event('task.failed', { taskId: 't1' }), ISSUE)
  const done = event('task.completed', { taskId: 't1', summary: 'ok' })
  notify.onEvent(done, ISSUE)
  await notify.drain()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.type, 'task.completed')
  assert.equal(calls[0].body.eventId, done.id)
  assert.deepEqual(calls[0].body.payload, done.payload, 'the old body fields are unchanged')
})

test('events filter per endpoint, and one event posts once even when redelivered', async () => {
  const { calls, notify } = harness([
    { url: 'https://a.test/hook', events: ['issue.blocked'] },
    { url: 'https://b.test/hook', events: ['issue.submitted', 'issue.review_skipped'] },
  ])
  const blocked = event('issue.blocked', { reason: 'need a key' })
  notify.onEvent(blocked, ISSUE)
  notify.onEvent(blocked, ISSUE)
  notify.onEvent(event('issue.blocked', { reason: 'subtask', needs: 'agent' }), ISSUE)
  notify.onEvent(event('issue.review_skipped', { summary: 'same model' }), ISSUE)
  await notify.drain()
  assert.deepEqual(calls.map(call => `${new URL(call.url).host}:${call.body.type}`), ['a.test:issue.blocked', 'b.test:issue.review_skipped'])
  assert.equal(calls[0].body.notice.reason, 'need a key')
  assert.equal(calls[0].body.notice.project, 'demo')
})

test('dingtalk signature matches a fixed-timestamp vector', () => {
  // Vector computed independently with Python: hmac.new(secret, f"{ts}\n{secret}", sha256)
  // -> base64 -> urllib.parse.quote_plus.
  const secret = 'SECtest0123456789'
  const timestamp = 1700000000000
  assert.equal(dingtalkSign(secret, timestamp), 'yBKp5IlG6qCzcQWmgyRK%2FziJBdVNJmHfFE2ST%2FCzT%2Fg%3D')
  assert.equal(
    dingtalkUrl('https://oapi.dingtalk.com/robot/send?access_token=abc', secret, timestamp),
    'https://oapi.dingtalk.com/robot/send?access_token=abc&timestamp=1700000000000&sign=yBKp5IlG6qCzcQWmgyRK%2FziJBdVNJmHfFE2ST%2FCzT%2Fg%3D',
  )
})

test('dingtalk format posts a signed markdown message with title, state, reason and project', async () => {
  process.env.WB_TEST_DINGTALK_SECRET = 'SECtest0123456789'
  try {
    const { calls, notify } = harness([{
      url: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
      secret: 'env:WB_TEST_DINGTALK_SECRET',
      events: ['issue.blocked'],
      format: 'dingtalk',
    }], { now: () => 1700000000000 })
    notify.onEvent(event('issue.blocked', { reason: 'need a token' }), ISSUE)
    await notify.drain()
    assert.equal(calls.length, 1)
    assert.match(calls[0].url, /&timestamp=1700000000000&sign=yBKp5IlG6qCzcQWmgyRK%2FziJBdVNJmHfFE2ST%2FCzT%2Fg%3D$/)
    const body = calls[0].body
    assert.equal(body.msgtype, 'markdown')
    assert.match(body.markdown.title, /需求受阻/)
    for (const part of ['ship it', 'issue-1', 'blocked', 'need a token', 'demo']) assert.match(body.markdown.text, new RegExp(part))
  } finally {
    delete process.env.WB_TEST_DINGTALK_SECRET
  }
})

test('an unresolved env: secret is an error, never an unsigned send', async () => {
  assert.equal(resolveSecret('env:WB_TEST_SURELY_UNSET'), undefined)
  assert.equal(resolveSecret('literal'), 'literal')
  assert.equal(resolveSecret('env:X', { X: 'from-env' }), 'from-env')
  const { calls, runtime, notify } = harness([{ url: 'https://oapi.dingtalk.com/robot/send', secret: 'env:WB_TEST_SURELY_UNSET', events: ['issue.blocked'], format: 'dingtalk' }])
  notify.onEvent(event('issue.blocked', { reason: 'x' }), ISSUE)
  await notify.drain()
  assert.equal(calls.length, 0)
  assert.match(runtime.status.lastNotifyError, /does not resolve/)
})

test('a failing receiver is isolated: no throw, no retry, diagnostic only', async () => {
  let attempts = 0
  const { runtime, notify } = harness([{ url: 'https://down.test/hook', events: ['issue.submitted'] }], {
    respond: () => { attempts += 1; throw new Error('ECONNREFUSED') },
  })
  assert.doesNotThrow(() => notify.onEvent(event('issue.submitted', { summary: 'done' }), ISSUE))
  await notify.drain()
  assert.equal(attempts, 1)
  assert.match(runtime.status.lastNotifyError, /issue\.submitted .* -> down\.test: ECONNREFUSED/)
  assert.doesNotMatch(runtime.status.lastNotifyError, /access_token/)

  const refused = harness([{ url: 'https://oapi.dingtalk.com/robot/send?access_token=secret-token', events: ['issue.submitted'], format: 'dingtalk' }], {
    respond: () => ({ ok: true, status: 200, json: async () => ({ errcode: 310000, errmsg: 'sign not match' }) }),
  })
  refused.notify.onEvent(event('issue.submitted'), ISSUE)
  await refused.notify.drain()
  assert.match(refused.runtime.status.lastNotifyError, /errcode 310000/)
  assert.doesNotMatch(refused.runtime.status.lastNotifyError, /secret-token/, 'the access token never reaches a diagnostic')

  const broken = harness([{ url: 'not a url', events: ['issue.submitted'] }])
  broken.notify.onEvent(event('issue.submitted'), ISSUE)
  await broken.notify.drain()
  assert.match(broken.runtime.status.lastNotifyError, /not a URL/)
})

test('the dingtalk body survives a task receipt without a requirement', () => {
  const body = dingtalkBody({ type: 'task.failed', heading: '子任务失败', reason: '' }, event('task.failed', { taskId: 't9', issueId: undefined }), undefined)
  assert.match(body.markdown.text, /子任务：t9/)
  assert.match(body.markdown.text, /原因：（未说明）/)
})
