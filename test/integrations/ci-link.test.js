import assert from 'node:assert/strict'
import test from 'node:test'
import {
  githubPayload, signalOf, matchIssue, foldCiLink, rollup, ciAlert, ciGaps, normalizeConclusion,
  MAX_LINKED_PRS, createCiLink,
} from '../../src/integrations/ci-link.js'
import { foldIssue } from '../../src/domain/issue.js'
import { decide, noWakeCase } from '../../src/domain/policy.js'
import { noticeFor, NOTIFY_EVENTS, createNotify } from '../../src/integrations/notify.js'
import { wakeMessageText } from '../../src/runtime/wake-message.js'

const ID = 'issue-0a1b2c3d-1111-2222-3333-444455556666'
const OTHER = 'issue-9f8e7d6c-1111-2222-3333-444455556666'
const issueOf = (id, extra = {}) => ({ id, title: 't', state: 'in_progress', leadSessionId: `lead-${id}`, ...extra })
const external = (payload, source = 'github', id = 'evt-1') => ({ id, type: 'external.received', source, payload })
const ciEvent = (run, ts = 10) => ({ type: 'issue.ci', ts, payload: { issueId: ID, run } })
const linkEvent = (pr, ts = 10) => ({ type: 'issue.linked', ts, payload: { issueId: ID, pr } })

test('githubPayload slims every mapped GitHub event and leaves others alone', () => {
  const pr = githubPayload('pull_request', {
    action: 'opened', number: 7, repository: { full_name: 'o/r' },
    pull_request: { html_url: 'https://github.com/o/r/pull/7', number: 7, title: 'Fix', body: 'b', head: { ref: `baton/${ID}`, sha: 'abc' }, merged: false, state: 'open', diff: 'x'.repeat(50_000) },
  })
  assert.deepEqual(pr, { githubEvent: 'pull_request', action: 'opened', repository: 'o/r', kind: 'pr', url: 'https://github.com/o/r/pull/7', number: 7, state: 'open', branch: `baton/${ID}`, sha: 'abc', title: 'Fix', body: 'b' })
  assert.ok(JSON.stringify(pr).length < 16 * 1024, 'big bodies fit the bus')
  assert.equal(githubPayload('pull_request', { action: 'closed', pull_request: { merged: true, html_url: 'u' } }).state, 'merged')
  assert.equal(githubPayload('pull_request', { action: 'closed', pull_request: { merged: false, html_url: 'u' } }).state, 'closed')
  assert.equal(githubPayload('pull_request', { action: 'synchronize', pull_request: { html_url: 'u', head: { sha: 'def' } } }).sha, 'def')
  assert.equal(githubPayload('pull_request', { action: 'labeled', pull_request: {} }).kind, null, 'unread actions are slimmed but ignored')

  const run = githubPayload('check_run', { action: 'completed', check_run: { name: 'test', status: 'completed', conclusion: 'failure', html_url: 'https://ci/1', head_sha: 'abc', check_suite: { head_branch: 'feat/x' }, pull_requests: [{ head: { ref: 'feat/x' } }] } })
  assert.deepEqual([run.kind, run.name, run.conclusion, run.url, run.sha, run.branch, run.branches], ['ci', 'test', 'failure', 'https://ci/1', 'abc', 'feat/x', ['feat/x']])
  assert.equal(githubPayload('check_run', { check_run: { name: 'lint', status: 'in_progress' } }).conclusion, 'pending')

  const suite = githubPayload('check_suite', { repository: { html_url: 'https://github.com/o/r' }, check_suite: { status: 'completed', conclusion: 'success', head_sha: 'abc', head_branch: 'b', app: { name: 'GitHub Actions' } } })
  assert.deepEqual([suite.name, suite.conclusion, suite.url, suite.branch], ['GitHub Actions', 'success', 'https://github.com/o/r/commit/abc/checks', 'b'])

  const workflow = githubPayload('workflow_run', { workflow_run: { name: 'CI', status: 'completed', conclusion: 'timed_out', html_url: 'https://ci/w', head_sha: 'abc', head_branch: 'b' } })
  assert.deepEqual([workflow.name, workflow.conclusion, workflow.url], ['CI', 'timed_out', 'https://ci/w'])

  const status = githubPayload('status', { context: 'jenkins', state: 'error', target_url: 'https://j/1', sha: 'abc', branches: [{ name: 'b' }] })
  assert.deepEqual([status.name, status.conclusion, status.url, status.branches], ['jenkins', 'error', 'https://j/1', ['b']])

  assert.equal(githubPayload('push', { ref: 'x' }), undefined)
  assert.equal(githubPayload(undefined, {}), undefined)
})

test('conclusions normalize to success / failure / pending', () => {
  for (const word of ['success', 'neutral', 'skipped', 'passed']) assert.equal(normalizeConclusion(word), 'success')
  for (const word of ['failure', 'error', 'timed_out', 'cancelled', 'action_required', 'unstable']) assert.equal(normalizeConclusion(word), 'failure')
  for (const word of ['pending', 'queued', 'in_progress', 'running']) assert.equal(normalizeConclusion(word), 'pending')
  assert.equal(normalizeConclusion('banana'), null)
})

test('the generic payload: documented ci and pr shapes, and malformed ones', () => {
  const ci = signalOf(external({ kind: 'ci', issueId: ID, sha: 'abc', conclusion: 'FAILED', url: 'https://codeup/1', name: 'build' }, 'generic'))
  assert.deepEqual(ci.signal, { kind: 'ci', issueId: ID, branches: [], sha: 'abc', url: 'https://codeup/1', conclusion: 'failure', name: 'build' })
  const pr = signalOf(external({ kind: 'pr', branch: 'feat/x', url: 'https://codeup/mr/3', number: 3, state: 'merged' }, 'generic'))
  assert.equal(pr.signal.state, 'merged')
  assert.deepEqual(pr.signal.branches, ['feat/x'])
  assert.match(signalOf(external({ kind: 'ci', conclusion: 'maybe' }, 'generic')).error, /unknown CI conclusion/)
  assert.match(signalOf(external({ kind: 'pr', state: 'open' }, 'generic')).error, /needs url/)
  assert.equal(signalOf(external({ hello: 1 }, 'generic')), null, 'other external events are not CI signals')
  assert.equal(signalOf({ type: 'issue.created', payload: { kind: 'ci' } }), null)
})

test('matching: explicit id, baton/<id> branch, linked branch or commit, id in the text, else nothing', () => {
  const issues = [issueOf(ID), issueOf(OTHER, { links: { prs: [{ url: 'https://pr/9', branch: 'feat/other', sha: 'fff', state: 'open' }] } })]
  const sig = extra => ({ kind: 'ci', branches: [], ...extra })
  assert.deepEqual(matchIssue(sig({ issueId: ID }), issues), { issueId: ID, via: 'explicit' })
  assert.match(matchIssue(sig({ issueId: 'issue-nope' }), issues).reason, /no requirement/)
  assert.deepEqual(matchIssue(sig({ branches: [`baton/${ID}`] }), issues), { issueId: ID, via: 'branch' })
  assert.deepEqual(matchIssue(sig({ branches: ['feat/other'] }), issues), { issueId: OTHER, via: 'link' })
  assert.deepEqual(matchIssue(sig({ sha: 'fff' }), issues), { issueId: OTHER, via: 'link' })
  assert.deepEqual(matchIssue({ kind: 'pr', branches: ['feat/y'], title: `Fix login (${ID})`, url: 'u' }, issues), { issueId: ID, via: 'mention' })
  assert.deepEqual(matchIssue({ kind: 'pr', branches: ['feat/y'], body: 'closes issue-0a1b2c3d', url: 'u' }, issues), { issueId: ID, via: 'mention' }, 'the short id the panel shows')
  assert.deepEqual(matchIssue(sig({ branches: [`feat/${ID}-retry`] }), issues), { issueId: ID, via: 'mention' }, 'an id inside a branch name')
  assert.match(matchIssue({ kind: 'pr', branches: [], title: `${ID} and ${OTHER}`, url: 'u' }, issues).reason, /ambiguous/)
  assert.match(matchIssue(sig({ branches: ['main'], sha: 'zzz' }), issues).reason, /no branch, link or requirement id/)
  assert.match(matchIssue({ kind: 'pr', branches: [], title: 'mention issue-0a1b2c3d-1111 nothing', url: 'u' }, [issueOf('issue-0a1b2c3d-x', { state: 'closed' })]).reason, /no branch/)
})

test('issue.linked dedupes PRs by url, keeps at most N, merged is final, and a new head restarts ci', () => {
  let issue = issueOf(ID)
  issue = foldCiLink(issue, linkEvent({ url: 'https://pr/1', number: 1, state: 'open', branch: 'b', sha: 'a1' }, 1))
  assert.deepEqual(issue.links.prs, [{ url: 'https://pr/1', number: 1, state: 'open', branch: 'b', sha: 'a1', at: 1 }])
  assert.deepEqual(issue.ci, { sha: 'a1', conclusion: 'pending', at: 1, runs: [], previous: [] })
  issue = foldCiLink(issue, ciEvent({ name: 'test', conclusion: 'failure', sha: 'a1' }, 2))
  issue = foldCiLink(issue, linkEvent({ url: 'https://pr/1', state: 'open', sha: 'a2' }, 3))
  assert.equal(issue.links.prs.length, 1)
  assert.equal(issue.links.prs[0].sha, 'a2')
  assert.equal(issue.links.prs[0].branch, 'b', 'fields a later event omits are kept')
  assert.deepEqual([issue.ci.sha, issue.ci.conclusion, issue.ci.runs, issue.ci.previous], ['a2', 'pending', [], ['a1']])
  issue = foldCiLink(issue, linkEvent({ url: 'https://pr/1', state: 'merged' }, 4))
  issue = foldCiLink(issue, linkEvent({ url: 'https://pr/1', state: 'open' }, 5))
  assert.equal(issue.links.prs[0].state, 'merged')
  for (let index = 2; index <= MAX_LINKED_PRS + 3; index += 1) issue = foldCiLink(issue, linkEvent({ url: `https://pr/${index}`, state: 'open' }, 10 + index))
  assert.equal(issue.links.prs.length, MAX_LINKED_PRS)
  assert.equal(issue.links.prs.at(-1).url, `https://pr/${MAX_LINKED_PRS + 3}`)
  assert.equal(foldCiLink(issue, linkEvent({ state: 'open' })), issue, 'a link without url is ignored')
})

test('issue.ci rolls several checks of one commit up: any failure fails, all success passes', () => {
  assert.equal(rollup([]), 'pending')
  let issue = issueOf(ID)
  issue = foldCiLink(issue, ciEvent({ name: 'lint', conclusion: 'success', sha: 's1' }, 1))
  assert.equal(issue.ci.conclusion, 'success')
  issue = foldCiLink(issue, ciEvent({ name: 'test', conclusion: 'pending', sha: 's1' }, 2))
  assert.equal(issue.ci.conclusion, 'pending')
  issue = foldCiLink(issue, ciEvent({ name: 'test', conclusion: 'failure', sha: 's1', url: 'https://ci/t' }, 3))
  issue = foldCiLink(issue, ciEvent({ name: 'build', conclusion: 'success', sha: 's1' }, 4))
  assert.deepEqual([issue.ci.conclusion, issue.ci.name, issue.ci.url, issue.ci.runs.length], ['failure', 'test', 'https://ci/t', 3])
  issue = foldCiLink(issue, ciEvent({ name: 'test', conclusion: 'success', sha: 's1' }, 5))
  assert.equal(issue.ci.conclusion, 'success', 'a rerun replaces the earlier result of that check')
  assert.equal(issue.ci.url, undefined)
  issue = foldCiLink(issue, ciEvent({ name: 'test', conclusion: 'failure', sha: 's2' }, 6))
  assert.deepEqual([issue.ci.sha, issue.ci.runs.length, issue.ci.previous], ['s2', 1, ['s1']])
  const stale = foldCiLink(issue, ciEvent({ name: 'lint', conclusion: 'success', sha: 's1' }, 7))
  assert.equal(stale, issue, 'a late result for a superseded commit is ignored')
  const noSha = foldCiLink(issue, ciEvent({ name: 'jenkins', conclusion: 'success' }, 8))
  assert.equal(noSha.ci.sha, 's2', 'a result without sha joins the current commit')
  assert.equal(foldCiLink(issue, ciEvent({ name: 'x', conclusion: '??' })), issue)
})

test('foldIssue routes the new events and never moves state or updatedAt', () => {
  const base = { ...issueOf(ID), updatedAt: 1 }
  const linked = foldIssue(base, { ...linkEvent({ url: 'https://pr/1', state: 'merged' }, 9) })
  const ci = foldIssue(base, { ...ciEvent({ name: 't', conclusion: 'failure' }, 9) })
  for (const next of [linked, ci]) {
    assert.equal(next.state, 'in_progress')
    assert.equal(next.updatedAt, 1)
  }
  assert.equal(linked.links.prs[0].state, 'merged')
  assert.equal(ci.ci.conclusion, 'failure')
})

test('ciAlert: only the first failure of a commit, only while worked on or awaiting acceptance', () => {
  const fail = (name, sha = 's1') => ciEvent({ name, conclusion: 'failure', sha })
  let issue = issueOf(ID)
  assert.equal(ciAlert(issue, ciEvent({ name: 'lint', conclusion: 'success', sha: 's1' })), false, 'success never alerts')
  assert.equal(ciAlert(issue, ciEvent({ name: 'lint', conclusion: 'pending', sha: 's1' })), false)
  assert.equal(ciAlert(issue, fail('test')), true)
  issue = foldCiLink(issue, fail('test'))
  assert.equal(ciAlert(issue, fail('test')), false, 'a redelivery does not alert again')
  assert.equal(ciAlert(issue, fail('build')), false, 'a second failing check of the same commit does not alert')
  assert.equal(ciAlert(issue, fail('test', 's2')), true, 'a new commit failing is new news')
  assert.equal(ciAlert({ ...issue, state: 'awaiting_acceptance' }, fail('test', 's3')), true)
  for (const state of ['pool', 'ready', 'blocked', 'accepted', 'closed']) assert.equal(ciAlert({ ...issueOf(ID), state }, fail('test')), false, state)
  const passedThenFailed = foldCiLink(foldCiLink(issueOf(ID), fail('t')), ciEvent({ name: 't', conclusion: 'success', sha: 's1' }))
  assert.equal(ciAlert(passedThenFailed, fail('t')), true, 'a rerun that fails again after passing is a new failure')
})

test('ciGaps: off means no gate; on needs a green latest result', () => {
  assert.deepEqual(ciGaps(issueOf(ID), false), [])
  assert.deepEqual(ciGaps(issueOf(ID), undefined), [])
  assert.deepEqual(ciGaps(issueOf(ID), true), ['未收到 CI 结果'])
  assert.deepEqual(ciGaps(foldCiLink(issueOf(ID), linkEvent({ url: 'u', sha: 'a1' })), true), ['未收到 CI 结果'], 'a PR head alone is not a result')
  const failing = foldCiLink(issueOf(ID), ciEvent({ name: 'test', conclusion: 'failure', sha: 'abcdef123', url: 'https://ci/1' }))
  assert.deepEqual(ciGaps(failing, true), ['CI 未通过（提交 abcdef1）：test 失败 https://ci/1'])
  assert.deepEqual(ciGaps(foldCiLink(issueOf(ID), ciEvent({ name: 't', conclusion: 'pending' })), true), ['CI 尚未完成'])
  assert.deepEqual(ciGaps(foldCiLink(issueOf(ID), ciEvent({ name: 't', conclusion: 'success' })), true), [])
})

test('policy: a link and a quiet CI result wake nobody; an alerting failure wakes the follower', () => {
  const issues = id => (id === ID ? issueOf(ID, { leadSessionId: 'lead' }) : undefined)
  const event = (type, payload) => ({ type, subject: { kind: 'issue', id: ID }, payload: { issueId: ID, bySessionId: 'external:github', ...payload } })
  assert.equal(decide(event('issue.linked', { pr: { url: 'u', state: 'open' } }), { issues }).mode, 'none')
  for (const payload of [{ alert: false }, {}]) {
    const decision = decide(event('issue.ci', payload), { issues })
    assert.deepEqual([decision.mode, decision.reason], ['none', 'CI passed, pending, or already reported'])
  }
  assert.equal(noWakeCase(event('issue.ci', { alert: true })), undefined)
  const woke = decide(event('issue.ci', { alert: true }), { issues })
  assert.deepEqual([woke.level, woke.mode, woke.sessionId], ['L2', 'reuse', 'lead'])
})

test('the wake message names the failing check and its link', () => {
  const event = { id: 'evt-9', type: 'issue.ci', source: 'workbench', partition: `issue:${ID}`, subject: { kind: 'issue', id: ID }, payload: { issueId: ID, alert: true, summary: 'CI 失败：检查「test」未通过，提交 abc1234：https://ci/1' } }
  const text = wakeMessageText(event, { level: 'L2', reason: 'issue follower session' })
  assert.match(text, /检查「test」未通过/)
  assert.match(text, /https:\/\/ci\/1/)
  assert.match(text, /CI 失败了/)
  assert.match(text, /baton_issue_submit/)
})

test('notices: an alerting CI failure and a merged PR are subscribable; quiet ones are not', async () => {
  assert.ok(NOTIFY_EVENTS.includes('issue.ci'))
  assert.ok(NOTIFY_EVENTS.includes('issue.pr_merged'))
  assert.equal(noticeFor({ type: 'issue.ci', payload: { alert: false } }), null)
  assert.equal(noticeFor({ type: 'issue.ci', payload: { alert: true, summary: 'CI 失败：x' } }).type, 'issue.ci')
  assert.equal(noticeFor({ type: 'issue.linked', payload: { pr: { url: 'u', state: 'open' } } }), null)
  const merged = noticeFor({ type: 'issue.linked', payload: { pr: { url: 'https://pr/1', state: 'merged' } } })
  assert.deepEqual([merged.type, merged.reason], ['issue.pr_merged', 'https://pr/1'])

  const posts = []
  const runtime = { status: {} }
  const notify = createNotify({
    runtime,
    config: { notify: { outbound: [{ url: 'https://hook.example/ci', events: ['issue.ci', 'issue.pr_merged'] }, { url: 'https://hook.example/default' }] } },
    fetchImpl: async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: true, json: async () => ({}) } },
  })
  notify.onEvent({ id: 'e1', type: 'issue.ci', payload: { issueId: ID, alert: true, summary: 'CI 失败：test' } }, issueOf(ID))
  notify.onEvent({ id: 'e2', type: 'issue.ci', payload: { issueId: ID, alert: false } }, issueOf(ID))
  notify.onEvent({ id: 'e3', type: 'issue.linked', payload: { issueId: ID, pr: { url: 'https://pr/1', state: 'merged' } } }, issueOf(ID))
  await notify.drain()
  assert.deepEqual(posts.map(post => [post.url, post.body.type]), [['https://hook.example/ci', 'issue.ci'], ['https://hook.example/ci', 'issue.pr_merged']])
  assert.equal(runtime.status.lastNotifyError, undefined)
})

test('createCiLink records an unlinked delivery as a diagnostic and never throws', async () => {
  const runtime = { status: {}, store: { entries: () => [['x', { issue: issueOf(ID) }]], get: () => undefined } }
  const emitted = []
  const link = createCiLink({ runtime, emit: async input => { emitted.push(input); return {} } })
  await link.onEvent(external({ kind: 'ci', branch: 'main', conclusion: 'failure', name: 'build' }, 'generic'))
  assert.equal(emitted.length, 0)
  assert.equal(runtime.status.lastCiLink.linked, false)
  assert.match(runtime.status.lastCiLink.reason, /no branch, link or requirement id/)
  await link.onEvent(external({ kind: 'ci', conclusion: 'nope' }, 'generic', 'evt-2'))
  assert.match(runtime.status.lastCiLink.reason, /unknown CI conclusion/)
  const failing = createCiLink({ runtime, emit: async () => { throw new Error('disk full') } })
  await failing.onEvent(external({ kind: 'ci', branch: `baton/${ID}`, conclusion: 'failure' }, 'generic', 'evt-3'))
  assert.match(runtime.status.lastCiLinkError, /evt-3: disk full/)
  await link.onEvent({ id: 'evt-4', type: 'issue.created', payload: {} })
  assert.equal(emitted.length, 0, 'only external.received is read')
})
