import assert from 'node:assert/strict'
import test from 'node:test'
import { MR_GITHUB_EVENTS, mrGithubPayload, createMrLink, mrReviewStillWanted } from '../../src/integrations/mr-link.js'
import { matchIssue } from '../../src/integrations/ci-link.js'
import { sessionModelKey } from '../../src/runtime/auto-review.js'
import { wakeMessageText } from '../../src/runtime/wake-message.js'
import { foldIssue } from '../../src/domain/issue.js'

/**
 * MR webhook linkage, pure half: GitHub payload slimming, matching by linked PR
 * url / branch / explicit id, comment and new-commit producers with their
 * filters, dedupe keys, role binding, model pins and rollback on failed emits.
 */

const ID = 'issue-0a1b2c3d-1111-2222-3333-444455556666'
const URL = 'https://github.com/o/r/pull/7'
const issueOf = (extra = {}) => ({ id: ID, title: 'Add login', state: 'in_progress', leadSessionId: 'lead-1', comments: [], ...extra })
const linkedPr = { url: URL, number: 7, state: 'open', branch: `baton/${ID}`, sha: 'sha-1' }

/** In-memory store with the plugin's table/key shape. */
function fakeRuntime(issues = []) {
  const tables = new Map()
  const slot = (table, key) => `${table}\u0000${key}`
  const store = {
    get: (table, key) => tables.get(slot(table, key)),
    put: (table, key, value) => tables.set(slot(table, key), value),
    del: (table, key) => tables.delete(slot(table, key)),
    entries: table => [...tables.entries()]
      .filter(([key]) => key.startsWith(`${table}\u0000`))
      .map(([key, value]) => [key.slice(table.length + 1), value]),
  }
  for (const issue of issues) store.put('issues', issue.id, { issue })
  return { store, status: {}, tables }
}

function linkFor(runtime, options = {}) {
  const emitted = []
  const binds = []
  const models = []
  const link = createMrLink({
    runtime,
    trace: () => {},
    emit: async input => { emitted.push(input); return { event: { id: 'e-child' }, duplicate: false } },
    knob: (issue, key) => (key === 'mrReviewer' ? 'verifier' : undefined),
    getRole: id => (id === 'verifier' ? { id, name: 'Verifier', prompt: '你是审查员', model: null } : undefined),
    bindRole: (sessionId, roleId) => { binds.push([sessionId, roleId]) },
    reviewerModel: async role => { models.push(role); return { selection: { provider: 'test', model: 'test-1' }, pinned: false } },
    ...options,
  })
  return { link, emitted, binds, models }
}

const external = (payload, { id = 'e-ext-1', source = 'github' } = {}) => ({ id, type: 'external.received', source, payload })

test('mrGithubPayload slims PR comments, review comments and reviews; non-PR comments stay untouched', () => {
  assert.deepEqual([...MR_GITHUB_EVENTS], ['issue_comment', 'pull_request_review_comment', 'pull_request_review'])

  const comment = {
    action: 'created',
    repository: { full_name: 'o/r' },
    issue: { html_url: URL, number: 7, pull_request: { url: 'https://api.github.com/repos/o/r/pulls/7' }, title: 'x'.repeat(5_000), body: 'huge' },
    comment: { id: 101, body: 'please fix this', user: { login: 'alice', type: 'User' }, html_url: `${URL}#issuecomment-101` },
  }
  assert.deepEqual(mrGithubPayload('issue_comment', comment), {
    kind: 'mr_comment',
    githubEvent: 'issue_comment',
    action: 'created',
    repository: 'o/r',
    url: URL,
    number: 7,
    comment: { id: 101, body: 'please fix this', author: 'alice', authorType: 'User', url: `${URL}#issuecomment-101` },
  })
  assert.equal(mrGithubPayload('issue_comment', { action: 'created', issue: { html_url: 'https://github.com/o/r/issues/3', number: 3 }, comment: { id: 1, body: 'hi', user: { login: 'a' } } }), undefined, 'a plain issue comment is not a PR comment')
  assert.equal(mrGithubPayload('issue_comment', { action: 'created', issue: { pull_request: null }, comment: { id: 1, body: 'hi' } }), undefined)

  const long = mrGithubPayload('issue_comment', { ...comment, comment: { ...comment.comment, body: 'y'.repeat(20_000) } })
  assert.equal(long.comment.body.length, 4_000)
  assert.ok(JSON.stringify(long).length < 16 * 1024, 'the slimmed payload fits the bus inline limit')

  const reviewComment = mrGithubPayload('pull_request_review_comment', {
    action: 'created',
    repository: { full_name: 'o/r' },
    pull_request: { html_url: 'https://github.com/o/r/pull/8', number: 8, head: { ref: 'baton/issue-x', sha: 'abc123' } },
    comment: { id: 201, body: 'nit', user: { login: 'bob', type: 'User' }, html_url: 'https://github.com/o/r/pull/8#discussion_r201' },
  })
  assert.deepEqual(reviewComment, {
    kind: 'mr_comment',
    githubEvent: 'pull_request_review_comment',
    action: 'created',
    repository: 'o/r',
    url: 'https://github.com/o/r/pull/8',
    number: 8,
    branch: 'baton/issue-x',
    sha: 'abc123',
    comment: { id: 201, body: 'nit', author: 'bob', authorType: 'User', url: 'https://github.com/o/r/pull/8#discussion_r201' },
  })

  const review = mrGithubPayload('pull_request_review', {
    action: 'submitted',
    repository: { full_name: 'o/r' },
    pull_request: { html_url: 'https://github.com/o/r/pull/8', number: 8, head: { ref: 'baton/issue-x', sha: 'abc123' } },
    review: { id: 301, body: 'LGTM overall', user: { login: 'carol', type: 'User' }, html_url: 'https://github.com/o/r/pull/8#pullrequestreview-301' },
  })
  assert.equal(review.kind, 'mr_comment')
  assert.equal(review.githubEvent, 'pull_request_review')
  assert.equal(review.action, 'submitted')
  assert.deepEqual(review.comment, { id: 301, body: 'LGTM overall', author: 'carol', authorType: 'User', url: 'https://github.com/o/r/pull/8#pullrequestreview-301' })
  assert.equal(mrGithubPayload('pull_request_review', { action: 'submitted', pull_request: {}, review: { id: 302, body: '', user: { login: 'carol', type: 'User' } } }).comment.body, '')

  assert.equal(mrGithubPayload('push', { ref: 'x' }), undefined)
  assert.equal(mrGithubPayload('issue_comment', null), undefined)
  assert.equal(mrGithubPayload('issue_comment', { issue: { pull_request: {} }, comment: { id: 1, body: 'x' } }).action, null, 'a missing GitHub action stays null for the producer default')
})

test('matchIssue matches mr comments by linked PR url and keeps the existing rules', () => {
  const issues = [issueOf({ links: { prs: [linkedPr] } })]
  assert.deepEqual(matchIssue({ kind: 'mr_comment', branches: [], url: URL }, issues), { issueId: ID, via: 'link' })
  assert.deepEqual(matchIssue({ kind: 'mr_comment', branches: [`baton/${ID}`] }, issues), { issueId: ID, via: 'branch' })
  assert.deepEqual(matchIssue({ kind: 'mr_comment', issueId: ID, branches: [], url: 'https://elsewhere' }, issues), { issueId: ID, via: 'explicit' })
  assert.deepEqual(matchIssue({ kind: 'pr', branches: [], url: URL }, issues), { issueId: ID, via: 'link' }, 'the old PR url rule still works')
  assert.match(matchIssue({ kind: 'mr_comment', branches: [], url: 'https://elsewhere' }, issues).reason, /no branch, link or requirement id/)
  const closed = [issueOf({ state: 'closed', links: { prs: [linkedPr] } })]
  assert.match(matchIssue({ kind: 'mr_comment', branches: [], url: URL }, closed).reason, /no branch, link or requirement id/)
})

test('a linked PR comment becomes one issue.commented event with the MR envelope', async () => {
  const runtime = fakeRuntime([issueOf({ links: { prs: [linkedPr] } })])
  const { link, emitted } = linkFor(runtime)
  const event = external({
    kind: 'mr_comment', githubEvent: 'issue_comment', action: 'created', repository: 'o/r', url: URL, number: 7,
    comment: { id: 101, body: 'please fix this', author: 'alice', authorType: 'User', url: `${URL}#issuecomment-101` },
  })
  await link.onEvent(event)
  assert.equal(emitted.length, 1)
  const [out] = emitted
  assert.deepEqual(
    { source: out.source, type: out.type, partition: out.partition, subject: out.subject, causationId: out.causationId, dedupeKey: out.dedupeKey },
    { source: 'workbench', type: 'issue.commented', partition: `issue:${ID}`, subject: { kind: 'issue', id: ID }, causationId: 'e-ext-1', dedupeKey: `mr-comment:${URL}:101` },
  )
  assert.deepEqual(out.payload.comment, { id: '101', actor: 'alice', body: 'please fix this' })
  assert.equal(out.payload.issueId, ID)
  assert.equal(out.payload.via, 'mr')
  assert.equal(out.payload.externalEventId, 'e-ext-1')
  assert.equal(out.payload.automated, true)
  assert.equal(out.payload.by, 'mr')
  assert.equal(out.payload.bySessionId, 'external:github')
  assert.equal('state' in out.payload, false, 'in_progress stays in_progress')
  assert.match(out.payload.summary, /alice/)
  assert.match(out.payload.summary, /https:\/\/github\.com\/o\/r\/pull\/7/)
  assert.match(out.payload.summary, /please fix this/)
  assert.ok(JSON.stringify(out.payload).length < 16 * 1024)
  assert.deepEqual([runtime.status.lastMrLink.ok, runtime.status.lastMrLink.outcome, runtime.status.lastMrLink.issueId, runtime.status.lastMrLink.via], [true, 'commented', ID, 'link'])
  // Only external.received is read.
  await link.onEvent({ id: 'not-external', type: 'issue.created', payload: { kind: 'mr_comment', issueId: ID, comment: { id: 9, body: 'x' } } })
  assert.equal(emitted.length, 1)
})

test('comment filtering: actions, bots, ignored authors, empty bodies, generic defaults and closed requirements', async () => {
  const base = { kind: 'mr_comment', url: URL, comment: { id: 101, body: 'looks good', author: 'alice', authorType: 'User' } }
  const issue = issueOf({ links: { prs: [linkedPr] } })
  const attempt = async (payload, { issues = [issue], options = {}, runtime = fakeRuntime(issues), event = { id: 'e-c', source: 'github' } } = {}) => {
    const helper = linkFor(runtime, options)
    await helper.link.onEvent(external(payload, event))
    return { ...helper, runtime }
  }

  let run = await attempt({ ...base, action: 'edited' })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'unsupported-action')
  run = await attempt({ ...base, action: 'created', authorType: undefined, comment: { ...base.comment, authorType: 'Bot' } })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'bot-author')
  run = await attempt(base, { options: { ignoreAuthors: ['Dependabot'] }, event: { id: 'e-c', source: 'github' } })
  assert.equal(run.emitted.length, 1, 'alice is not ignored')
  const ignoredRuntime = fakeRuntime([issue])
  const ignored = linkFor(ignoredRuntime, { ignoreAuthors: [' Dependabot '] })
  await ignored.link.onEvent(external({ ...base, comment: { ...base.comment, author: 'dependabot' } }))
  assert.equal(ignored.emitted.length, 0)
  assert.equal(ignoredRuntime.status.lastMrLink.reason, 'ignored-author')
  run = await attempt({ ...base, comment: { ...base.comment, body: '   ' } })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'empty-body')

  // Generic payload: a missing action defaults to created; no url → key uses the issue id.
  run = await attempt({ kind: 'mr_comment', issueId: ID, comment: { id: 5, body: 'generic note', author: 'carol' } }, { issues: [issueOf()], event: { id: 'e-g', source: 'generic' } })
  assert.equal(run.emitted.length, 1)
  const [generic] = run.emitted
  assert.equal(generic.payload.bySessionId, 'external:generic')
  assert.equal(generic.dedupeKey, `mr-comment:${ID}:5`)
  assert.equal(run.runtime.status.lastMrLink.via, 'explicit')
  // Generic without a comment id falls back to a content hash, so a redelivery
  // with a new event id still dedupes to the same comment.
  run = await attempt({ kind: 'mr_comment', branches: [`baton/${ID}`], comment: { body: 'by branch', author: 'carol' } }, { issues: [issueOf()], event: { id: 'e-fallback', source: 'generic' } })
  assert.equal(run.emitted.length, 1)
  const fallbackKey = run.emitted[0].dedupeKey
  assert.match(fallbackKey, new RegExp(`^mr-comment:${ID}:h-[0-9a-f]{24}$`))
  assert.equal(run.runtime.status.lastMrLink.via, 'branch')
  run.runtime.store.put('dedupe', fallbackKey, { seq: 1 })
  const redelivered = linkFor(run.runtime)
  await redelivered.link.onEvent(external({ kind: 'mr_comment', branches: [`baton/${ID}`], comment: { body: 'by branch', author: 'carol' } }, { id: 'e-fallback-2', source: 'generic' }))
  assert.equal(redelivered.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'duplicate')
  // Generic matched by the linked PR url.
  run = await attempt({ kind: 'mr_comment', url: URL, comment: { id: 6, body: 'by url', author: 'carol' } }, { issues: [issue], event: { id: 'e-url', source: 'generic' } })
  assert.equal(run.emitted.length, 1)
  assert.equal(run.emitted[0].dedupeKey, `mr-comment:${URL}:6`)
  // A long generic body is clipped before the bus's inline payload limit.
  run = await attempt({ kind: 'mr_comment', issueId: ID, comment: { id: 8, body: 'x'.repeat(9_000), author: 'carol' } }, { issues: [issueOf()] })
  assert.equal(run.emitted.length, 1)
  assert.equal(run.emitted[0].payload.comment.body.length, 4_000)

  // Accepted work reopens via the existing human-comment transition.
  const accepted = issueOf({ state: 'accepted', links: { prs: [linkedPr] } })
  run = await attempt({ ...base, action: 'created' }, { issues: [accepted] })
  assert.equal(run.emitted.length, 1)
  assert.equal(run.emitted[0].payload.state, 'in_progress')
  const reopened = foldIssue(accepted, { id: 'e-child', seq: 2, ts: 10, type: 'issue.commented', payload: run.emitted[0].payload })
  assert.equal(reopened.state, 'in_progress')

  // Closed requirements are skipped, even when named explicitly.
  const closed = issueOf({ state: 'closed' })
  run = await attempt({ kind: 'mr_comment', issueId: ID, comment: { id: 7, body: 'late', author: 'alice' } }, { issues: [closed] })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'closed')

  // Unmatched / ambiguous deliveries only write diagnostics.
  run = await attempt({ ...base, url: 'https://elsewhere' })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'no-match')
  const ambiguous = [issueOf({ links: { prs: [linkedPr] } }), { ...issueOf({ links: { prs: [linkedPr] } }), id: 'issue-other' }]
  run = await attempt(base, { issues: ambiguous })
  assert.equal(run.emitted.length, 0)
  assert.match(run.runtime.status.lastMrLink.detail, /ambiguous/)

  // Pre-checked duplicate key returns before emitting.
  const dedupeRuntime = fakeRuntime([issue])
  dedupeRuntime.store.put('dedupe', `mr-comment:${URL}:101`, { seq: 1 })
  const dup = linkFor(dedupeRuntime)
  await dup.link.onEvent(external(base))
  assert.equal(dup.emitted.length, 0)
  assert.equal(dedupeRuntime.status.lastMrLink.reason, 'duplicate')

  // emit duplicate / skipped / failure are diagnostics, not throws.
  run = await attempt(base, { options: { emit: async () => ({ duplicate: true }) } })
  assert.equal(run.runtime.status.lastMrLink.reason, 'duplicate')
  run = await attempt(base, { options: { emit: async () => ({ skipped: true }) } })
  assert.equal(run.runtime.status.lastMrLink.reason, 'skipped')
  run = await attempt(base, { options: { emit: async () => { throw new Error('disk full') } } })
  assert.equal(run.runtime.status.lastMrLink.reason, 'emit-failed')
  assert.match(run.runtime.status.lastMrLinkError, /e-c: disk full/)
})

test('a queued MR review request is stale once its head is superseded or the requirement settles', () => {
  const request = { payload: { sessionId: 'session-rev-1', headSha: 'sha-1' } }
  const base = { id: ID, state: 'in_progress', mrReview: { sessionId: 'session-rev-1', headSha: 'sha-1' } }
  assert.equal(mrReviewStillWanted(base, request), true)
  assert.equal(mrReviewStillWanted({ ...base, state: 'awaiting_acceptance' }, request), true)
  assert.equal(mrReviewStillWanted({ ...base, state: 'accepted' }, request), false)
  assert.equal(mrReviewStillWanted({ ...base, state: 'blocked' }, request), false)
  assert.equal(mrReviewStillWanted({ ...base, mrReview: { sessionId: 'session-rev-2', headSha: 'sha-2' } }, request), false)
  assert.equal(mrReviewStillWanted({ ...base, mrReview: { sessionId: 'session-rev-1', headSha: 'sha-2' } }, request), false)
})

test('a new commit asks the mrReviewer bot for a fresh read-only review', async () => {
  const runtime = fakeRuntime([issueOf({ links: { prs: [linkedPr] } })])
  const { link, emitted, binds, models } = linkFor(runtime)
  const event = external({
    kind: 'pr', githubEvent: 'pull_request', action: 'synchronize', repository: 'o/r',
    url: URL, number: 7, state: 'open', branch: `baton/${ID}`, sha: 'sha-1', title: 'Add login PR',
  })
  await link.onEvent(event)
  assert.equal(emitted.length, 1)
  const [out] = emitted
  assert.deepEqual(
    { source: out.source, type: out.type, partition: out.partition, subject: out.subject, causationId: out.causationId, dedupeKey: out.dedupeKey },
    { source: 'workbench', type: 'issue.mr_review_requested', partition: `issue:${ID}`, subject: { kind: 'issue', id: ID }, causationId: 'e-ext-1', dedupeKey: `mr-review:${ID}:${URL}:sha-1` },
  )
  const { payload } = out
  assert.equal(payload.issueId, ID)
  assert.equal(payload.roleId, 'verifier')
  assert.match(payload.sessionId, /^session-wb-[0-9a-f-]+$/)
  assert.equal(payload.headSha, 'sha-1')
  assert.equal(payload.prUrl, URL)
  assert.deepEqual(payload.wake, { mode: 'fresh' })
  assert.equal(payload.automated, true)
  assert.equal(payload.by, 'mr')
  assert.equal(payload.bySessionId, 'external:github')
  assert.equal(payload.via, 'mr')
  assert.equal(payload.externalEventId, 'e-ext-1')
  assert.deepEqual(payload.model, { provider: 'test', model: 'test-1' })
  for (const needle of [ID, 'Add login', URL, 'sha-1', `baton/${ID}`, 'Add login PR', '只读审查', 'baton_issue_comment', '不要改代码', '不要改状态', '不要调用 baton_issue_review', '不要提交']) {
    assert.ok(payload.summary.includes(needle), `summary mentions ${needle}`)
  }
  assert.ok(JSON.stringify(payload).length < 16 * 1024)
  assert.deepEqual(binds, [[payload.sessionId, 'verifier']])
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'verifier')
  assert.equal(runtime.store.get('meta', sessionModelKey(payload.sessionId)), undefined, 'no pin for an unpinned model')
  assert.deepEqual([runtime.status.lastMrLink.ok, runtime.status.lastMrLink.outcome, runtime.status.lastMrLink.roleId, runtime.status.lastMrLink.sessionId], [true, 'review-requested', 'verifier', payload.sessionId])
})

test('review requests: opened/reopened/awaiting_acceptance/generic trigger, the rest filter out', async () => {
  const pr = extra => ({
    kind: 'pr', githubEvent: 'pull_request', action: 'opened', repository: 'o/r',
    url: URL, number: 7, state: 'open', branch: `baton/${ID}`, sha: 'sha-1', title: 'Add login PR', ...extra,
  })
  const attempt = async ({ payload = pr(), issue = issueOf({ links: { prs: [linkedPr] } }), options = {}, runtime = fakeRuntime([issue]), eventId = 'e-p' } = {}) => {
    const helper = linkFor(runtime, options)
    await helper.link.onEvent(external(payload, { id: eventId }))
    return { ...helper, runtime, issue }
  }

  for (const [action, extra] of [['opened', {}], ['reopened', {}], ['synchronize', {}]]) {
    const run = await attempt({ payload: pr({ action }) })
    assert.equal(run.emitted.length, 1, `${action} triggers a review`)
    assert.equal(run.emitted[0].payload.headSha, 'sha-1')
  }
  let run = await attempt({ issue: issueOf({ state: 'awaiting_acceptance', links: { prs: [linkedPr] } }) })
  assert.equal(run.emitted.length, 1, 'awaiting_acceptance is reviewed too')
  // A generic PR carrying an explicit action and sha works against an explicit id.
  run = await attempt({
    issue: issueOf(),
    payload: { kind: 'pr', action: 'synchronize', issueId: ID, url: 'https://codeup.example/mr/9', sha: 'gsha1', state: 'open' },
    eventId: 'e-generic-pr',
  })
  assert.equal(run.emitted.length, 1)
  assert.equal(run.emitted[0].payload.prUrl, 'https://codeup.example/mr/9')
  assert.equal(run.emitted[0].payload.headSha, 'gsha1')
  assert.equal(run.emitted[0].payload.bySessionId, 'external:github')
  assert.equal(run.runtime.status.lastMrLink.via, 'explicit')

  for (const action of ['edited', 'closed', 'labeled', undefined]) {
    run = await attempt({ payload: pr({ action }) })
    assert.equal(run.emitted.length, 0, `action ${action} never triggers`)
    assert.equal(run.binds.length, 0)
    assert.equal(run.runtime.status.lastMrLink.reason, 'unsupported-action')
  }
  run = await attempt({ payload: pr({ sha: undefined }) })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'missing-sha')
  run = await attempt({ payload: pr({ url: undefined }) })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'invalid-pr')

  for (const state of ['pool', 'ready', 'blocked', 'accepted']) {
    run = await attempt({ issue: issueOf({ state, links: { prs: [linkedPr] } }) })
    assert.equal(run.emitted.length, 0, `${state} does not trigger`)
    assert.equal(run.runtime.status.lastMrLink.reason, 'state')
  }
  run = await attempt({ issue: issueOf({ state: 'closed', links: { prs: [linkedPr] } }) })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'closed')

  // Unmatched / ambiguous only diagnose.
  run = await attempt({ payload: pr({ branch: 'feat/x', title: 'no id here', url: 'https://github.com/o/r/pull/99' }), issue: issueOf() })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'no-match')
  const ambiguous = [issueOf({ links: { prs: [linkedPr] } }), { ...issueOf({ links: { prs: [linkedPr] } }), id: 'issue-other' }]
  run = await attempt({ issue: issueOf(), payload: pr({ branch: 'feat/x' }), runtime: fakeRuntime(ambiguous) })
  assert.equal(run.emitted.length, 0)
  assert.match(run.runtime.status.lastMrLink.detail, /ambiguous/)
})

test('review requests: the switch, missing bot, dedupe and the pinned model pin/cleanup', async () => {
  const issue = issueOf({ links: { prs: [linkedPr] } })
  const payload = { kind: 'pr', githubEvent: 'pull_request', action: 'synchronize', url: URL, number: 7, state: 'open', branch: `baton/${ID}`, sha: 'sha-1', title: 'PR' }
  const attempt = async (options = {}, runtime = fakeRuntime([issue]), eventId = 'e-d') => {
    const helper = linkFor(runtime, options)
    await helper.link.onEvent(external(payload, { id: eventId }))
    return { ...helper, runtime }
  }

  for (const value of ['', '   ', 'none']) {
    const runtime = fakeRuntime([issue])
    const helper = linkFor(runtime, { knob: () => value })
    await helper.link.onEvent(external(payload))
    assert.equal(helper.emitted.length, 0)
    assert.equal(helper.binds.length, 0)
    assert.equal(helper.models.length, 0)
    assert.equal(runtime.status.lastMrLink.reason, 'disabled')
  }

  let run = await attempt({ getRole: () => undefined })
  assert.equal(run.emitted.length, 0)
  assert.equal(run.binds.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'reviewer-missing')
  assert.equal(run.runtime.status.lastMrLink.roleId, 'verifier')

  // Pre-checked dedupe key returns before planning a session.
  const deduped = fakeRuntime([issue])
  deduped.store.put('dedupe', `mr-review:${ID}:${URL}:sha-1`, { seq: 1 })
  run = await attempt({}, deduped)
  assert.equal(run.emitted.length, 0)
  assert.equal(run.binds.length, 0)
  assert.equal(run.runtime.status.lastMrLink.reason, 'duplicate')

  // A pinned model writes meta/sessionModel_<sessionId>.
  const selection = { provider: 'pinned', model: 'm-9' }
  run = await attempt({ reviewerModel: async () => ({ selection, pinned: true }) })
  assert.equal(run.emitted.length, 1)
  const pinnedId = run.emitted[0].payload.sessionId
  assert.deepEqual(run.runtime.store.get('meta', sessionModelKey(pinnedId)), { value: selection })
  assert.equal(run.binds.length, 1)

  // A selection-less reviewer omits `model` from the payload.
  run = await attempt({ reviewerModel: async () => ({ selection: null, pinned: false }) })
  assert.equal(run.emitted.length, 1)
  assert.equal('model' in run.emitted[0].payload, false)

  // Duplicate / skipped emit results roll back the binding and the model pin.
  for (const result of [{ duplicate: true }, { skipped: true }]) {
    const runtime = fakeRuntime([issue])
    const helper = linkFor(runtime, { emit: async () => result, reviewerModel: async () => ({ selection, pinned: true }) })
    await helper.link.onEvent(external(payload))
    const sessionId = helper.binds[0][0]
    assert.deepEqual(helper.binds, [[sessionId, 'verifier'], [sessionId, null]])
    assert.equal(runtime.store.get('meta', sessionModelKey(sessionId)), undefined)
    assert.equal(runtime.status.lastMrLink.ok, false)
    assert.equal(runtime.status.lastMrLink.reason, result.duplicate === true ? 'duplicate' : 'skipped')
  }

  // A failed emit is a diagnostic, never a throw; it also rolls back.
  const failedRuntime = fakeRuntime([issue])
  const failed = linkFor(failedRuntime, { emit: async () => { throw new Error('disk full') }, reviewerModel: async () => ({ selection, pinned: true }) })
  await failed.link.onEvent(external(payload))
  const failedSession = failed.binds[0][0]
  assert.deepEqual(failed.binds, [[failedSession, 'verifier'], [failedSession, null]])
  assert.equal(failedRuntime.store.get('meta', sessionModelKey(failedSession)), undefined)
  assert.match(failedRuntime.status.lastMrLinkError, /e-ext-1: disk full/)
  assert.equal(failedRuntime.status.lastMrLink.reason, 'emit-failed')

  // A throwing reviewerModel also unbinds.
  const modelRuntime = fakeRuntime([issue])
  const modelFail = linkFor(modelRuntime, { reviewerModel: async () => { throw new Error('llm down') } })
  await modelFail.link.onEvent(external(payload))
  assert.equal(modelFail.emitted.length, 0)
  assert.deepEqual(modelFail.binds.map(([, role]) => role), ['verifier', null])
  assert.match(modelRuntime.status.lastMrLinkError, /e-ext-1: llm down/)
  assert.equal(modelRuntime.status.lastMrLink.reason, 'reviewer-model')
})

test('wake message for issue.mr_review_requested carries the read-only instruction without touching others', () => {
  const event = {
    id: 'evt-mr', type: 'issue.mr_review_requested', source: 'workbench', partition: `issue:${ID}`,
    subject: { kind: 'issue', id: ID },
    payload: { issueId: ID, summary: 'MR 有新提交，请只读审查' },
  }
  const text = wakeMessageText(event, { level: 'L-target', reason: 'producer named a fresh session' })
  assert.match(text, /MR 有新提交，请只读审查/)
  for (const needle of ['只读审查', 'baton_issue_comment', '不要改代码', '不要改状态', '不要调用 baton_issue_review', '不要提交']) {
    assert.ok(text.includes(needle), `the closing instruction mentions ${needle}`)
  }
  assert.equal(text.includes('核完调用 baton_issue_review'), false)
  // Other branches keep their wording.
  const review = wakeMessageText({ ...event, type: 'issue.review_requested' }, { level: 'L-target', reason: 'producer named a fresh session' })
  assert.match(review, /逐条复核/)
  assert.match(review, /核完调用 baton_issue_review/)
  const started = wakeMessageText({ ...event, type: 'issue.started' }, { level: 'L-target', reason: 'producer' })
  assert.match(started, /baton_issue_submit/)
  assert.equal(started.includes('这是 MR 新提交触发的代码审查'), false)
})
