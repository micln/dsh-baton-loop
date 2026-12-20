import assert from 'node:assert/strict'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

/**
 * Automatic review (auto-review.js): a submitted requirement gets a fresh
 * session for the configured reviewer bot, once per submission. The reviewer's
 * accept is a machine pre-review while a human keeps the final verdict, a
 * rejection reopens the work, and a same-model reviewer is not sent at all.
 */

const EVIDENCE = [
  { criterionId: 'crit-1', command: 'npm test', exitCode: 0, excerpt: '488 pass' },
  { criterionId: 'crit-2', verdict: 'pass', note: 'README updated' },
]

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)

/** Boot, create a requirement with criteria, start it, and submit it with evidence. */
async function submitted({ config = {}, leadModel, beforeSubmit } = {}) {
  const created = []
  const plugin = await boot({ createHook: options => created.push(options), config: { cwd: fixture().root, agentLoadDefault: 1, ...config } })
  const issue = await plugin.api.createIssue({
    title: 'ship the change',
    body: 'body',
    criteria: [{ text: 'the suite passes', command: 'npm test' }, { text: 'the docs mention it' }],
  })
  const started = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const lead = started.leadSessionId
  if (leadModel !== undefined) plugin.agents.get(lead).model = { current: () => leadModel }
  await beforeSubmit?.(plugin)
  await callTool(plugin.tools, 'baton_issue_submit', { issueId: issue.id, summary: 'all checks ran', evidence: EVIDENCE }, fakeAgent(lead))
  await plugin.api.pumpNow()
  return { ...plugin, issueId: issue.id, lead, created }
}

test('auto-review is off by default: a submission waits for a human as before', async () => {
  const { api, issueId, created } = await submitted()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.reviewRequest, null)
  assert.equal(ofType(api, 'issue.review_requested').length, 0)
  assert.equal(created.length, 1, 'only the follower session was ever opened')
})

test('a submission opens one fresh reviewer session with the brief, the bot prompt and the job', async () => {
  const { api, agents, issueId, lead, created } = await submitted({ config: { autoReviewer: 'verifier' } })
  const issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'requested')
  assert.equal(issue.reviewRequest.roleId, 'verifier')
  const reviewer = issue.reviewRequest.sessionId
  assert.notEqual(reviewer, lead)
  assert.equal(created.length, 2)
  assert.equal(created[1].sessionId, reviewer)
  assert.equal(api.roleOf(reviewer), 'verifier', 'the session runs as the reviewer bot')
  const text = agents.get(reviewer).received[0].content[0].text
  assert.match(text, /你是审查员/, 'the bot prompt opens the session')
  assert.match(text, /\[crit-1\] the suite passes — 命令：`npm test`/)
  assert.match(text, /exitCode=0/)
  assert.match(text, /verdict=pass/)
  assert.match(text, /逐条复核：有 command 的断言就自己重跑一遍/)
  assert.match(text, new RegExp(`baton_issue_review（issueId=${issueId}`))
  const [request] = ofType(api, 'issue.review_requested')
  const [submission] = ofType(api, 'issue.submitted')
  assert.equal(request.payload.submittedEventId, submission.id)
  assert.equal(request.payload.bySessionId, 'workbench')
})

test('one submission is reviewed once, even when the submission is redelivered', async () => {
  const { api, issueId, created } = await submitted({ config: { autoReviewer: 'verifier' } })
  const [submission] = ofType(api, 'issue.submitted')
  const issue = api.getIssue(issueId)
  // Redelivered with the folded request: returns before planning a session.
  await api.runtime.autoReview.onEvent(submission, issue)
  // Redelivered against a snapshot that lost the fold (crash between the bus
  // append and the projection): the dedupe key on the submitted event holds.
  await api.runtime.autoReview.onEvent(submission, { ...issue, reviewRequest: null })
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.review_requested').length, 1)
  assert.equal(created.length, 2, 'no second reviewer session')
  const bound = api.runtime.store.entries('meta').filter(([, row]) => row.value?.role === 'verifier' && row.value?.rolePromptAt === undefined)
    .map(([key]) => key).filter(key => key.startsWith('roleOf_'))
  assert.equal(bound.length, 1, 'the planned-but-unused session binding was rolled back')
})

test('humanFinalAcceptance (default): the reviewer accept is a machine pre-review, a human gives the final verdict', async () => {
  const { api, tools, issueId, lead } = await submitted({ config: { autoReviewer: 'verifier' } })
  const reviewer = api.getIssue(issueId).reviewRequest.sessionId
  const leadWakes = () => api.runtime.store.entries('decisions').filter(([, row]) => row.decision?.sessionId === lead && row.decision.suppressed === undefined).length
  const before = leadWakes()
  const result = await callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept', body: 'crit-1 reran: 0; crit-2 checked' }, fakeAgent(reviewer))
  assert.equal(result.state, 'awaiting_acceptance')
  const issue = api.getIssue(issueId)
  assert.equal(issue.machineReview.verdict, 'accept')
  assert.equal(issue.machineReview.reviewerSessionId, reviewer)
  assert.equal(issue.machineReview.note, 'crit-1 reran: 0; crit-2 checked')
  assert.equal(issue.progress?.rejection ?? null, null, 'an accept leaves no rejection note')
  assert.equal(issue.comments.some(comment => comment.body.includes('crit-1 reran')), false, 'a reviewer accept writes no comment')
  assert.equal(issue.acceptedBy, null)
  assert.equal(ofType(api, 'issue.machine_reviewed').length, 1)
  assert.equal(leadWakes(), before, 'a pre-review wakes nobody')
  const accepted = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(accepted.state, 'accepted')
  assert.equal(accepted.machineReview.verdict, 'accept', 'the pre-review stays as history')
})

test('humanFinalAcceptance=false: the reviewer accept finishes the requirement', async () => {
  const { api, tools, issueId } = await submitted({ config: { autoReviewer: 'verifier', humanFinalAcceptance: false } })
  const reviewer = api.getIssue(issueId).reviewRequest.sessionId
  const result = await callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(reviewer))
  assert.equal(result.state, 'accepted')
  const issue = api.getIssue(issueId)
  assert.equal(issue.acceptedIndependently, true)
  assert.equal(issue.acceptedBy, reviewer)
  assert.equal(issue.machineReview.verdict, 'accept')
  assert.equal(ofType(api, 'issue.machine_reviewed').length, 0)
})

test('a reviewer rejection reopens the work and wakes the follower; self-acceptance stays refused', async () => {
  const { api, tools, agents, issueId, lead } = await submitted({ config: { autoReviewer: 'verifier' } })
  await assert.rejects(
    api.reviewIssue({ issueId, verdict: 'accept', by: lead, bySessionId: lead }),
    /owning session cannot accept its own requirement/,
  )
  const reviewer = api.getIssue(issueId).reviewRequest.sessionId
  const result = await callTool(tools, 'baton_issue_review', { issueId, verdict: 'reject', body: 'crit-1 fails locally' }, fakeAgent(reviewer))
  assert.equal(result.state, 'in_progress')
  const issue = api.getIssue(issueId)
  assert.equal(issue.machineReview.verdict, 'reject')
  // The same note has both homes: the machine review and the progress record.
  assert.equal(issue.machineReview.note, 'crit-1 fails locally')
  assert.equal(issue.progress.rejection.note, 'crit-1 fails locally')
  assert.equal(issue.progress.rejection.by, reviewer)
  assert.equal(api.runtime.status.lastWake.sessionId, lead, 'the rejection reaches the follower session')
  const followerTexts = agents.get(lead).received.map(message => message.content[0].text).join('\n')
  assert.match(followerTexts, /验收结果是被打回/)
})

test('the reviewer session is retired after its verdict', async () => {
  const { api, tools, issueId } = await submitted({ config: { autoReviewer: 'verifier' } })
  const reviewer = api.getIssue(issueId).reviewRequest.sessionId
  await callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(reviewer))
  for (let attempt = 0; attempt < 50 && api.runtime.status.lastRetire?.sessionId !== reviewer; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal(api.runtime.status.lastRetire?.sessionId, reviewer)
})

test('a superseded reviewer cannot decide a newer submission', async () => {
  const { api, tools, issueId, lead } = await submitted({ config: { autoReviewer: 'verifier' } })
  const r1 = api.getIssue(issueId).reviewRequest.sessionId
  await api.reviewIssue({ issueId, verdict: 'reject', by: 'human', note: 'redo' })
  assert.equal(api.getIssue(issueId).state, 'in_progress')
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'v2', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  const current = api.getIssue(issueId)
  assert.equal(current.state, 'awaiting_acceptance')
  const r2 = current.reviewRequest.sessionId
  assert.notEqual(r2, r1)

  for (const verdict of ['accept', 'reject']) {
    await assert.rejects(
      callTool(tools, 'baton_issue_review', { issueId, verdict }, fakeAgent(r1)),
      /stale reviewer: this review session belongs to an older submission/,
    )
  }
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance', 'the late verdict changed nothing')
  await callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(r2))
  assert.equal(api.getIssue(issueId).machineReview.reviewerSessionId, r2)
})

test('a legacy reviewer without a tombstone is still stale when a newer review is pending', async () => {
  const { api, tools, issueId, lead } = await submitted({ config: { autoReviewer: 'verifier' } })
  const r1 = api.getIssue(issueId).reviewRequest.sessionId
  const key = api.runtime.store.entries('meta').find(([name, row]) => name.startsWith('reviewerSession') && row.value?.issueId === issueId)?.[0]
  assert.ok(key)
  api.runtime.store.del('meta', key)
  await api.reviewIssue({ issueId, verdict: 'reject', by: 'human', note: 'redo' })
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'v2', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).reviewRequest.sessionId !== r1, true)
  await assert.rejects(
    callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(r1)),
    /stale reviewer: this review session belongs to an older submission/,
  )
})

test('a verdict on a requirement that is not awaiting acceptance is refused', async () => {
  const { api, tools, issueId } = await submitted({ config: { autoReviewer: 'verifier' } })
  await api.reviewIssue({ issueId, verdict: 'accept', by: 'human', note: 'ok' })
  assert.equal(api.getIssue(issueId).state, 'accepted')
  await assert.rejects(
    callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent('late-reviewer')),
    /no final review is pending/,
  )
  assert.equal(api.getIssue(issueId).state, 'accepted')
})

test('reviewerDifferentModel: the same effective model skips the review and records why', async () => {
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 } }
  try {
    const { api, issueId, created } = await submitted({
      config: {
        autoReviewer: 'verifier',
        reviewerDifferentModel: true,
        notify: { outbound: [{ url: 'https://notify.test/hook', events: ['issue.review_skipped', 'issue.submitted'] }] },
      },
      // The harness default is test/test-1 and the verifier has no model of its own.
      leadModel: { provider: 'test', model: 'test-1' },
    })
    const issue = api.getIssue(issueId)
    assert.equal(issue.reviewRequest.status, 'skipped')
    assert.equal(issue.reviewRequest.reason, 'same-model')
    assert.equal(created.length, 1, 'no reviewer session')
    assert.equal(api.runtime.status.lastAutoReview.reason, 'same-model')
    await api.runtime.notify.drain()
    assert.deepEqual(calls.map(call => call.body.type).sort(), ['issue.review_skipped', 'issue.submitted'])
    assert.match(calls.find(call => call.body.type === 'issue.review_skipped').body.notice.reason, /同一模型 test\/test-1/)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('reviewerDifferentModel: an unknown follower model is not guessed', async () => {
  const { api, issueId, created } = await submitted({ config: { autoReviewer: 'verifier', reviewerDifferentModel: true } })
  const issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'skipped')
  assert.equal(issue.reviewRequest.reason, 'follower-model-unknown')
  assert.equal(created.length, 1)
})

test('reviewerDifferentModel: a bot model on another route is applied to the reviewer session', async () => {
  const { api, issueId, created } = await submitted({
    config: { autoReviewer: 'verifier', reviewerDifferentModel: true },
    leadModel: { provider: 'test', model: 'test-1' },
    beforeSubmit: plugin => {
      const get = plugin.ctx.get
      plugin.ctx.get = name => name === 'llm'
        ? { listProviders: () => [{ id: 'test' }, { id: 'alt' }], listModels: async id => (id === 'alt' ? [{ id: 'other-1' }] : [{ id: 'test-1' }]) }
        : get(name)
      const verifier = plugin.api.listRoles().find(role => role.id === 'verifier')
      plugin.api.saveRole({ ...verifier, model: 'other-1' })
    },
  })
  const issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'requested')
  assert.equal(created.length, 2)
  assert.deepEqual({ provider: created[1].agentOptions.provider, model: created[1].agentOptions.model }, { provider: 'alt', model: 'other-1' })
})

test('a block that waits for an agent is recorded but not notified; a human block is', async () => {
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => { calls.push(JSON.parse(init.body)); return { ok: true, status: 200 } }
  try {
    const plugin = await boot({ createHook: () => {}, config: { cwd: fixture().root, notify: { outbound: [{ url: 'https://notify.test/hook', events: ['issue.blocked'] }] } } })
    const issue = await plugin.api.createIssue({ title: 'needs triage', body: '' })
    const started = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
    const agent = fakeAgent(started.leadSessionId)
    await callTool(plugin.tools, 'baton_issue_block', { issueId: issue.id, reason: 'waiting for subtask', needs: 'agent' }, agent)
    assert.equal(plugin.api.getIssue(issue.id).blockedNeeds, 'agent')
    await plugin.api.runtime.notify.drain()
    assert.equal(calls.length, 0)
    await callTool(plugin.tools, 'baton_issue_block', { issueId: issue.id, reason: 'need an API key' }, agent)
    assert.equal(plugin.api.getIssue(issue.id).blockedNeeds, 'human', 'missing needs means human')
    await plugin.api.runtime.notify.drain()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].notice.reason, 'need an API key')
    await plugin.api.unblockIssue(issue.id, 'done', 'human')
    assert.equal(plugin.api.getIssue(issue.id).blockedNeeds, null)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('a receiver that fails never stops the bus', async () => {
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('ECONNREFUSED') }
  try {
    const { api, issueId } = await submitted({
      config: { autoReviewer: 'verifier', notify: { outbound: [{ url: 'https://down.test/hook', events: ['issue.submitted'] }] } },
    })
    await api.runtime.notify.drain()
    assert.match(api.runtime.status.lastNotifyError, /ECONNREFUSED/)
    assert.equal(api.getIssue(issueId).reviewRequest.status, 'requested', 'the next consumer still ran')
    assert.equal(api.runtime.bus.deadLetters().length, 0)
  } finally {
    globalThis.fetch = previousFetch
  }
})
