import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Readable } from 'node:stream'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'
import { githubPayload } from '../../src/integrations/ci-link.js'

/**
 * MR webhook linkage end to end through the plugin: signed GitHub deliveries
 * through the real ingress handler, the dispatch-side producer writing
 * `issue.commented` / `issue.mr_review_requested`, the existing wake paths (the
 * follower for comments, a fresh reviewer bot for new PR commits), dedupe,
 * reopening accepted work and the filters that keep everything else quiet.
 */

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)
const decisionsOf = (api, type) => api.runtime.store.entries('decisions').map(([, row]) => row.decision).filter(row => row?.type === type)
const EVIDENCE = [{ criterionId: 'crit-1', command: 'npm test', exitCode: 0 }]
const PR_URL = 'https://github.com/o/r/pull/7'
/** Let the fire-and-forget retirement run its microtasks. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

/** Boot and start one requirement: it is in progress with a follower session. */
async function started(config = {}, options = {}) {
  const plugin = await boot({ ...options, config: { cwd: fixture().root, agentLoadDefault: 1, ...config } })
  const issue = await plugin.api.createIssue({ title: 'ship it', body: 'body', criteria: [{ text: 'suite passes', command: 'npm test' }] })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  return { ...plugin, issueId: issue.id, lead: assigned.leadSessionId }
}

function routeHarness() {
  const routes = new Map()
  const webServer = { register: route => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
  return { routes, webServer }
}

/** POST one request to a captured route handler and resolve its answer. */
function poster(handler) {
  return (body, headers) => new Promise(resolve => {
    const request = Object.assign(Readable.from([Buffer.from(body)]), { headers })
    const response = {
      headersSent: false, status: 0,
      writeHead(status) { this.status = status; this.headersSent = true },
      end(text) { resolve({ status: this.status, json: text ? JSON.parse(text) : undefined }) },
    }
    handler(request, response)
  })
}

/** A signer over the raw body for one GitHub ingress handler. */
function githubSender(handler, secret) {
  const post = poster(handler)
  const sign = text => `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`
  return (eventName, body, delivery) => {
    const raw = JSON.stringify(body)
    return post(raw, { 'x-github-event': eventName, 'x-github-delivery': delivery, 'x-hub-signature-256': sign(raw) })
  }
}

/** A GitHub pull_request webhook slimmed by ci-link's githubPayload when stored directly. */
function pullRequestBody({ action = 'opened', url = PR_URL, number = 7, branch, sha = 'sha-0', title = 'Add login PR' }) {
  return {
    action,
    repository: { full_name: 'o/r', description: 'x'.repeat(20_000) },
    pull_request: {
      html_url: url, number, title, body: 'b'.repeat(5_000), merged: false, state: action === 'closed' ? 'closed' : 'open',
      head: { ref: branch, sha },
    },
  }
}

function prComment({ url = PR_URL, action = 'created', commentId = 101, body = 'please check lint', author = 'alice', authorType = 'User', number = 7 } = {}) {
  return {
    action,
    repository: { full_name: 'o/r', description: 'x'.repeat(20_000) },
    issue: { html_url: url, number, pull_request: { url: 'https://api.github.com/repos/o/r/pulls/7' }, title: 'PR title', body: 'huge' },
    comment: { id: commentId, body, user: { login: author, type: authorType }, html_url: `${url}#issuecomment-${commentId}` },
  }
}

test('a signed GitHub issue_comment on a linked PR becomes one issue.commented and wakes the lead once; redeliveries do not repeat', async () => {
  const { routes, webServer } = routeHarness()
  const secret = 'mr-comment-secret'
  const plugin = await started({ ingress: { github: { secret } } }, { webServer })
  const { api, issueId, lead } = plugin
  const send = githubSender(routes.get('/workbench/ingress/github'), secret)

  const linked = await send('pull_request', pullRequestBody({ branch: `baton/${issueId}`, sha: 'sha-0' }), 'd-link')
  assert.equal(linked.status, 202)
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).links.prs[0].url, PR_URL)
  const leadAgent = plugin.agents.get(lead)
  const before = leadAgent.received.length
  const beforeEvents = ofType(api, 'issue.commented').length

  const body = prComment({ body: 'please fix the lint error', commentId: 101, author: 'alice' })
  const accepted = await send('issue_comment', body, 'd-comment-1')
  assert.equal(accepted.status, 202)
  // Ingress only appends: no requirement event and no wake until dispatch.
  assert.equal(ofType(api, 'issue.commented').length, beforeEvents)
  assert.equal(leadAgent.received.length, before)
  assert.ok(ofType(api, 'external.received').some(event => event.payload?.kind === 'mr_comment'))

  await api.pumpNow()
  const commented = ofType(api, 'issue.commented')
  assert.equal(commented.length, 1)
  const [event] = commented
  const external = ofType(api, 'external.received').find(item => item.payload?.kind === 'mr_comment')
  assert.deepEqual(
    { source: event.source, partition: event.partition, subject: event.subject, causationId: event.causationId, dedupeKey: event.dedupeKey },
    { source: 'workbench', partition: `issue:${issueId}`, subject: { kind: 'issue', id: issueId }, causationId: external.id, dedupeKey: `mr-comment:${PR_URL}:101` },
  )
  assert.deepEqual(event.payload.comment, { id: '101', actor: 'alice', body: 'please fix the lint error' })
  assert.deepEqual([event.payload.issueId, event.payload.via, event.payload.automated, event.payload.by, event.payload.bySessionId, event.payload.externalEventId], [issueId, 'mr', true, 'mr', 'external:github', external.id])
  assert.equal('state' in event.payload, false)
  assert.match(event.payload.summary, /alice/)
  assert.match(event.payload.summary, /https:\/\/github\.com\/o\/r\/pull\/7/)
  assert.match(event.payload.summary, /please fix the lint error/)
  assert.ok(JSON.stringify(external.payload).length < 16 * 1024, 'the slimmed delivery fits the bus')
  assert.deepEqual([external.payload.kind, external.payload.githubEvent, external.payload.action, external.payload.url, external.payload.number], ['mr_comment', 'issue_comment', 'created', PR_URL, 7])
  assert.equal('description' in external.payload, false)

  const issue = api.getIssue(issueId)
  assert.ok(issue.comments.some(comment => comment.id === '101' && comment.actor === 'alice' && comment.body === 'please fix the lint error'))
  const after = plugin.agents.get(lead).received
  assert.equal(after.length, before + 1, 'exactly one wake')
  assert.match(after.at(-1).content[0].text, /issue\.commented/)
  assert.match(after.at(-1).content[0].text, /please fix the lint error/)
  const woke = decisionsOf(api, 'issue.commented')
  assert.equal(woke.length, 1)
  assert.deepEqual([woke[0].mode, woke[0].sessionId, woke[0].suppressed ?? null], ['reuse', lead, null])

  // The same delivery id is swallowed by the bus.
  const replay = await send('issue_comment', body, 'd-comment-1')
  assert.equal(replay.json.duplicate, true)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, 1)
  assert.equal(plugin.agents.get(lead).received.length, before + 1)

  // A new delivery id carrying the same comment hits the producer's dedupe key.
  const again = await send('issue_comment', body, 'd-comment-2')
  assert.equal(again.status, 202)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, 1)
  assert.equal(plugin.agents.get(lead).received.length, before + 1)
  assert.equal(api.runtime.status.lastMrLink.reason, 'duplicate')
  assert.equal(api.runtime.status.lastMrLink.dedupeKey, `mr-comment:${PR_URL}:101`)
})

test('bot authors and ignoreAuthors comments do not wake; a plain issue comment is left as before', async () => {
  const { routes, webServer } = routeHarness()
  const secret = 'mr-filter-secret'
  const plugin = await started({ ingress: { github: { secret, ignoreAuthors: ['Dependabot'] } } }, { webServer })
  const { api, issueId, lead } = plugin
  const send = githubSender(routes.get('/workbench/ingress/github'), secret)
  await send('pull_request', pullRequestBody({ branch: `baton/${issueId}`, sha: 'sha-0' }), 'd-link')
  await api.pumpNow()
  const before = plugin.agents.get(lead).received.length

  const bot = await send('issue_comment', prComment({ author: 'github-actions[bot]', authorType: 'Bot', commentId: 201 }), 'd-bot')
  assert.equal(bot.status, 202)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, 0)
  assert.equal(api.runtime.status.lastMrLink.reason, 'bot-author')
  assert.equal(plugin.agents.get(lead).received.length, before)

  const ignored = await send('issue_comment', prComment({ author: 'dependabot', authorType: 'User', commentId: 202 }), 'd-ignored')
  assert.equal(ignored.status, 202)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, 0)
  assert.equal(api.runtime.status.lastMrLink.reason, 'ignored-author')
  assert.equal(plugin.agents.get(lead).received.length, before)

  // A plain issue's issue_comment is not a PR comment: stored raw, no MR event.
  const plain = {
    action: 'created',
    repository: { full_name: 'o/r' },
    issue: { html_url: 'https://github.com/o/r/issues/3', number: 3, title: 'plain issue' },
    comment: { id: 203, body: 'hello', user: { login: 'alice', type: 'User' }, html_url: 'https://github.com/o/r/issues/3#issuecomment-203' },
  }
  const raw = await send('issue_comment', plain, 'd-plain')
  assert.equal(raw.status, 202)
  const lastMrLinkBefore = api.runtime.status.lastMrLink
  await api.pumpNow()
  const external = ofType(api, 'external.received').at(-1)
  assert.equal(external.payload.kind, undefined, 'the old raw payload is kept')
  assert.equal(external.payload.issue.number, 3)
  assert.equal(ofType(api, 'issue.commented').length, 0)
  assert.equal(plugin.agents.get(lead).received.length, before)
  assert.deepEqual(api.runtime.status.lastMrLink, lastMrLinkBefore, 'a plain issue comment is not an MR delivery')
  assert.equal(api.getIssue(issueId).comments.length, 0)
})

test('pull_request_review_comment and non-empty pull_request_review both produce comments; an empty review body does not', async () => {
  const { routes, webServer } = routeHarness()
  const secret = 'mr-review-comment-secret'
  const plugin = await started({ ingress: { github: { secret } } }, { webServer })
  const { api, issueId, lead } = plugin
  const send = githubSender(routes.get('/workbench/ingress/github'), secret)
  await send('pull_request', pullRequestBody({ branch: `baton/${issueId}`, sha: 'sha-0' }), 'd-link')
  await api.pumpNow()
  const before = plugin.agents.get(lead).received.length

  const reviewComment = await send('pull_request_review_comment', {
    action: 'created',
    repository: { full_name: 'o/r' },
    pull_request: { html_url: PR_URL, number: 7, title: 'Add login PR', body: 'x'.repeat(20_000), head: { ref: `baton/${issueId}`, sha: 'sha-r' } },
    comment: { id: 501, body: 'nit: rename this', user: { login: 'bob', type: 'User' }, html_url: `${PR_URL}#discussion_r501` },
  }, 'd-rc-1')
  assert.equal(reviewComment.status, 202)
  await api.pumpNow()
  let commented = ofType(api, 'issue.commented')
  assert.equal(commented.length, 1)
  assert.deepEqual(commented[0].payload.comment, { id: '501', actor: 'bob', body: 'nit: rename this' })
  assert.equal(commented[0].dedupeKey, `mr-comment:${PR_URL}:501`)
  assert.equal(api.runtime.status.lastMrLink.via, 'branch')
  let sel = ofType(api, 'external.received').at(-1)
  assert.deepEqual([sel.payload.kind, sel.payload.githubEvent, sel.payload.branch, sel.payload.sha, sel.payload.url], ['mr_comment', 'pull_request_review_comment', `baton/${issueId}`, 'sha-r', PR_URL])

  const review = await send('pull_request_review', {
    action: 'submitted',
    repository: { full_name: 'o/r' },
    pull_request: { html_url: PR_URL, number: 7, title: 'Add login PR', body: 'x'.repeat(20_000), head: { ref: `baton/${issueId}`, sha: 'sha-r' } },
    review: { id: 601, body: 'Looks good, one note', user: { login: 'carol', type: 'User' }, html_url: `${PR_URL}#pullrequestreview-601` },
  }, 'd-rv-1')
  assert.equal(review.status, 202)
  await api.pumpNow()
  commented = ofType(api, 'issue.commented')
  assert.equal(commented.length, 2)
  const second = commented[1]
  assert.deepEqual(second.payload.comment, { id: '601', actor: 'carol', body: 'Looks good, one note' })
  assert.equal(second.dedupeKey, `mr-comment:${PR_URL}:601`)
  assert.equal('state' in second.payload, false)
  assert.notEqual(second.causationId, commented[0].causationId)

  const empty = await send('pull_request_review', {
    action: 'submitted',
    repository: { full_name: 'o/r' },
    pull_request: { html_url: PR_URL, number: 7, head: { ref: `baton/${issueId}`, sha: 'sha-r' } },
    review: { id: 602, body: '', user: { login: 'carol', type: 'User' }, html_url: `${PR_URL}#pullrequestreview-602` },
  }, 'd-rv-2')
  assert.equal(empty.status, 202)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, 2)
  assert.equal(api.runtime.status.lastMrLink.reason, 'empty-body')

  const after = plugin.agents.get(lead).received
  assert.equal(after.length, before + 2)
  const fresh = after.slice(before)
  assert.match(fresh[0].content[0].text, /nit: rename this/)
  assert.match(fresh[1].content[0].text, /Looks good, one note/)
})

test('generic mr_comment matches by explicit issueId, branch and linked PR url; missing action defaults to created', async () => {
  const plugin = await started()
  const { api, issueId, lead } = plugin
  const before = plugin.agents.get(lead).received.length
  const send = async (dedupeKey, payload) => {
    await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey, payload })
    await api.pumpNow()
  }

  await send('g-1', { kind: 'mr_comment', issueId, url: 'https://codeup.example/mr/1', comment: { id: 701, body: 'by id', author: 'carol' } })
  assert.equal(api.runtime.status.lastMrLink.via, 'explicit')
  assert.equal(ofType(api, 'issue.commented').at(-1).payload.comment.id, '701')
  assert.equal(ofType(api, 'issue.commented').at(-1).payload.bySessionId, 'external:generic')

  await send('g-2', { kind: 'mr_comment', branch: `baton/${issueId}`, url: 'https://codeup.example/mr/2', comment: { id: 702, body: 'by branch', author: 'carol' } })
  assert.equal(api.runtime.status.lastMrLink.via, 'branch')
  assert.equal(ofType(api, 'issue.commented').at(-1).payload.comment.id, '702')

  // Link a PR first (through the generic PR path), then match a comment by its url.
  await send('g-link', { kind: 'pr', issueId, url: 'https://codeup.example/mr/9', branch: 'feature/x', state: 'open' })
  assert.equal(api.getIssue(issueId).links.prs[0].url, 'https://codeup.example/mr/9')
  await send('g-3', { kind: 'mr_comment', url: 'https://codeup.example/mr/9', comment: { id: 703, body: 'by link', author: 'carol' } })
  assert.equal(api.runtime.status.lastMrLink.via, 'link')
  assert.equal(ofType(api, 'issue.commented').at(-1).payload.comment.id, '703')

  assert.equal(ofType(api, 'issue.commented').length, 3)
  assert.equal(ofType(api, 'issue.commented').filter(event => event.payload.by === 'mr').length, 3)
  assert.equal(plugin.agents.get(lead).received.length - before, 3, 'each distinct comment wakes the follower once')
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 0, 'no mrReviewer configured')
})

test('an external MR comment reopens accepted work with state in_progress; a closed requirement is skipped', async () => {
  const plugin = await started()
  const { api, tools, issueId, lead } = plugin
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  const accepted = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(accepted.state, 'accepted')

  await api.emit({
    source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: 'g-reopen',
    payload: { kind: 'mr_comment', issueId, url: 'https://codeup.example/mr/3', comment: { id: 801, body: 'one more change', author: 'dave' } },
  })
  await api.pumpNow()
  const [commented] = ofType(api, 'issue.commented')
  assert.equal(commented.payload.state, 'in_progress')
  assert.equal(api.getIssue(issueId).state, 'in_progress')
  assert.equal(api.runtime.status.lastMrLink.ok, true)
  // The reopened follower session is woken by the comment again.
  const woken = plugin.agents.get(lead)?.received ?? []
  assert.ok(woken.some(message => message.content[0].text.includes('one more change')), 'the follower is woken again')

  await api.closeIssue(issueId, 'done', 'human')
  assert.equal(api.getIssue(issueId).state, 'closed')
  const before = ofType(api, 'issue.commented').length
  const wakesBefore = plugin.agents.get(lead)?.received.length ?? 0
  await api.emit({
    source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: 'g-closed',
    payload: { kind: 'mr_comment', issueId, url: 'https://codeup.example/mr/4', comment: { id: 802, body: 'too late', author: 'dave' } },
  })
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.commented').length, before)
  assert.equal((plugin.agents.get(lead)?.received.length ?? 0), wakesBefore)
  assert.equal(api.getIssue(issueId).comments.some(comment => comment.id === '802'), false)
})

test('a signed GitHub pull_request synchronize opens one fresh read-only reviewer session per new sha', async () => {
  const { routes, webServer } = routeHarness()
  const secret = 'mr-pr-secret'
  const created = []
  const plugin = await started(
    { mrReviewer: 'verifier', ingress: { github: { secret } } },
    { webServer, createHook: options => created.push(options) },
  )
  const { api, issueId, lead } = plugin
  const send = githubSender(routes.get('/workbench/ingress/github'), secret)
  const leadBefore = plugin.agents.get(lead).received.length

  const first = await send('pull_request', pullRequestBody({ action: 'synchronize', branch: `baton/${issueId}`, sha: 'sha-1' }), 'pr-1')
  assert.equal(first.status, 202)
  // Ingress never wakes: nothing happened before the pump.
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 0)
  assert.equal(created.length, 1, 'only the follower session exists before dispatch')
  await api.pumpNow()

  const requests = ofType(api, 'issue.mr_review_requested')
  assert.equal(requests.length, 1)
  const [request] = requests
  const { payload } = request
  assert.equal(request.source, 'workbench')
  assert.equal(request.partition, `issue:${issueId}`)
  assert.deepEqual(request.subject, { kind: 'issue', id: issueId })
  assert.equal(request.causationId, ofType(api, 'external.received').at(-1).id)
  assert.equal(request.dedupeKey, `mr-review:${issueId}:${PR_URL}:sha-1`)
  assert.equal(payload.issueId, issueId)
  assert.equal(payload.roleId, 'verifier')
  assert.match(payload.sessionId, /^session-wb-/)
  assert.equal(payload.headSha, 'sha-1')
  assert.equal(payload.prUrl, PR_URL)
  assert.deepEqual(payload.wake, { mode: 'fresh' })
  assert.deepEqual([payload.automated, payload.by, payload.bySessionId, payload.via, payload.externalEventId], [true, 'mr', 'external:github', 'mr', request.causationId])
  assert.deepEqual(payload.model, { provider: 'test', model: 'test-1' })
  for (const needle of [issueId, 'ship it', PR_URL, 'sha-1', `baton/${issueId}`, 'Add login PR', '只读审查', 'baton_issue_comment', '不要改代码', '不要改状态', '不要调用 baton_issue_review', '不要提交']) {
    assert.ok(payload.summary.includes(needle), `summary mentions ${needle}`)
  }
  assert.ok(JSON.stringify(payload).length < 16 * 1024)
  const reviewer = payload.sessionId
  assert.equal(api.roleOf(reviewer), 'verifier', 'the planned session runs as the mrReviewer bot')
  assert.equal(created.length, 2)
  assert.equal(created[1].sessionId, reviewer)
  const reviewerAgent = plugin.agents.get(reviewer)
  assert.ok(reviewerAgent !== undefined)
  const text = reviewerAgent.received[0].content[0].text
  assert.match(text, /你是审查员/, 'the bot prompt opens the session')
  assert.match(text, /issue\.mr_review_requested/)
  assert.match(text, /Add login PR/)
  assert.match(text, /只读审查/)
  assert.match(text, /baton_issue_comment/)
  assert.match(text, /不要改代码/)
  assert.match(text, /不要改状态/)
  assert.match(text, /不要调用 baton_issue_review/)
  assert.match(text, /不要提交/)
  assert.equal(text.includes('核完调用 baton_issue_review'), false, 'unlike acceptance review, this never asks for baton_issue_review')
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'a review request never moves the state')
  assert.equal(plugin.agents.get(lead).received.length, leadBefore, 'the follower is not woken by the reviewer request')
  const woke = decisionsOf(api, 'issue.mr_review_requested')
  assert.equal(woke.length, 1)
  assert.deepEqual([woke[0].level, woke[0].mode, woke[0].suppressed ?? null], ['L-target', 'fresh', null])
  assert.equal(api.runtime.status.lastWake.sessionId, reviewer)

  // Same delivery id: bus dedupe. New delivery id, same sha: producer dedupe.
  const duplicateDelivery = await send('pull_request', pullRequestBody({ action: 'synchronize', branch: `baton/${issueId}`, sha: 'sha-1' }), 'pr-1')
  assert.equal(duplicateDelivery.json.duplicate, true)
  await api.pumpNow()
  const again = await send('pull_request', pullRequestBody({ action: 'synchronize', branch: `baton/${issueId}`, sha: 'sha-1' }), 'pr-2')
  assert.equal(again.status, 202)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 1)
  assert.equal(created.length, 2)
  assert.equal(reviewerAgent.received.length, 1)
  assert.equal(api.runtime.status.lastMrLink.reason, 'duplicate')

  // A new head sha is a new review request and a new fresh session.
  const newer = await send('pull_request', pullRequestBody({ action: 'synchronize', branch: `baton/${issueId}`, sha: 'sha-2', title: 'Add login PR v2' }), 'pr-3')
  assert.equal(newer.status, 202)
  await api.pumpNow()
  const second = ofType(api, 'issue.mr_review_requested')
  assert.equal(second.length, 2)
  const secondPayload = second[1].payload
  assert.equal(secondPayload.headSha, 'sha-2')
  assert.equal(secondPayload.roleId, 'verifier')
  assert.notEqual(secondPayload.sessionId, reviewer)
  assert.equal(second[1].dedupeKey, `mr-review:${issueId}:${PR_URL}:sha-2`)
  assert.equal(created.length, 3)
  assert.equal(api.roleOf(secondPayload.sessionId), 'verifier')
  assert.match(plugin.agents.get(secondPayload.sessionId).received[0].content[0].text, /Add login PR v2/)
  assert.match(plugin.agents.get(secondPayload.sessionId).received[0].content[0].text, /sha-2/)
  assert.equal(api.getIssue(issueId).state, 'in_progress')
  assert.equal(api.getIssue(issueId).links.prs[0].sha, 'sha-2', 'ci-link still links the PR head')
  assert.equal(plugin.agents.get(lead).received.length, leadBefore)
  await settle()
  assert.equal(plugin.agents.has(reviewer), false, 'the superseded reviewer session is retired')
  assert.equal(plugin.agents.has(secondPayload.sessionId), true, 'the current reviewer session stays alive')
})

test('an awaiting_acceptance requirement gets a reviewer from a generic pr synchronize without moving state', async () => {
  const created = []
  const plugin = await started({ mrReviewer: 'verifier' }, { createHook: options => created.push(options) })
  const { api, tools, issueId, lead } = plugin
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')

  await api.emit({
    source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: 'gp-sync-1',
    payload: { kind: 'pr', action: 'synchronize', issueId, url: 'https://codeup.example/mr/9', number: 9, state: 'open', branch: 'feat/x', sha: 'gsha-1', title: 'Generic MR' },
  })
  await api.pumpNow()
  const requests = ofType(api, 'issue.mr_review_requested')
  assert.equal(requests.length, 1)
  const { payload } = requests[0]
  assert.equal(payload.roleId, 'verifier')
  assert.equal(payload.issueId, issueId)
  assert.equal(payload.headSha, 'gsha-1')
  assert.equal(payload.prUrl, 'https://codeup.example/mr/9')
  assert.equal(payload.bySessionId, 'external:generic')
  assert.equal(requests[0].dedupeKey, `mr-review:${issueId}:https://codeup.example/mr/9:gsha-1`)
  for (const needle of [issueId, 'ship it', 'https://codeup.example/mr/9', 'gsha-1', 'feat/x', 'Generic MR', '只读审查', 'baton_issue_comment']) {
    assert.ok(payload.summary.includes(needle), `summary mentions ${needle}`)
  }
  assert.equal(api.runtime.status.lastMrLink.via, 'explicit')
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance', 'the requirement still waits for acceptance')
  assert.equal(created.length, 2)
  assert.equal(created[1].sessionId, payload.sessionId)
  assert.equal(api.roleOf(payload.sessionId), 'verifier')
  assert.match(plugin.agents.get(payload.sessionId).received[0].content[0].text, /只读审查/)
})

test('no mrReviewer means no review request event and no session', async () => {
  const makePr = (issueId, sha, url = 'https://codeup.example/mr/11') => ({
    kind: 'pr', action: 'synchronize', issueId, url, number: 11, state: 'open', branch: `baton/${issueId}`, sha, title: 'MR',
  })
  const emitPr = async (api, dedupeKey, payload) => {
    await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey, payload })
    await api.pumpNow()
  }

  // Default: mrReviewer is empty, the feature is off.
  const created = []
  const plugin = await started({}, { createHook: options => created.push(options) })
  await emitPr(plugin.api, 'off-1', makePr(plugin.issueId, 'off-sha'))
  assert.equal(ofType(plugin.api, 'issue.mr_review_requested').length, 0)
  assert.equal(created.length, 1)
  assert.equal(plugin.api.runtime.status.lastMrLink.reason, 'disabled')
})

test('a missing reviewer bot is a diagnostic, never a throw, event or session', async () => {
  // Missing reviewer bot: diagnose reviewer-missing, never throw or bind.
  const created = []
  const plugin = await started({ mrReviewer: 'ghost' }, { createHook: options => created.push(options) })
  const makePr = (issueId, sha, url = 'https://codeup.example/mr/11') => ({
    kind: 'pr', action: 'synchronize', issueId, url, number: 11, state: 'open', branch: `baton/${issueId}`, sha, title: 'MR',
  })
  const emitPr = async (api, dedupeKey, payload) => {
    await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey, payload })
    await api.pumpNow()
  }
  await emitPr(plugin.api, 'ghost-1', makePr(plugin.issueId, 'ghost-sha'))
  assert.equal(ofType(plugin.api, 'issue.mr_review_requested').length, 0)
  assert.equal(created.length, 1)
  assert.equal(plugin.api.runtime.status.lastMrLink.reason, 'reviewer-missing')
  assert.equal(plugin.api.runtime.status.lastMrLink.roleId, 'ghost')
  assert.equal(plugin.api.runtime.status.lastMrLinkError, undefined)
})

test('only in_progress and awaiting_acceptance requirements trigger a PR review request', async () => {
  const makePr = (issueId, sha, url = 'https://codeup.example/mr/11') => ({
    kind: 'pr', action: 'synchronize', issueId, url, number: 11, state: 'open', branch: `baton/${issueId}`, sha, title: 'MR',
  })
  const emitPr = async (api, dedupeKey, payload) => {
    await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey, payload })
    await api.pumpNow()
  }
  const created = []
  const plugin = await boot({ createHook: options => created.push(options), config: { cwd: fixture().root, agentLoadDefault: 1, mrReviewer: 'verifier' } })
  // Pool requirement (never started): no review request and no session.
  const pooled = await plugin.api.createIssue({ title: 'pooled', body: 'body' })
  assert.equal(plugin.api.getIssue(pooled.id).state, 'pool')
  await emitPr(plugin.api, 'pool-1', makePr(pooled.id, 'pool-sha'))
  assert.equal(ofType(plugin.api, 'issue.mr_review_requested').length, 0)
  assert.equal(created.length, 0)
  assert.equal(plugin.api.runtime.status.lastMrLink.reason, 'state')
  assert.equal(plugin.api.runtime.status.lastMrLink.detail, 'pool')

  // Accepted requirement: a new commit does not reopen or get reviewed.
  const issue = await plugin.api.createIssue({ title: 'ship it', body: 'body', criteria: [{ text: 'suite passes', command: 'npm test' }] })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  assert.equal(created.length, 1)
  await callTool(plugin.tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done', evidence: EVIDENCE }, fakeAgent(assigned.leadSessionId))
  await plugin.api.pumpNow()
  await plugin.api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  assert.equal(plugin.api.getIssue(issue.id).state, 'accepted')
  await emitPr(plugin.api, 'accepted-1', makePr(issue.id, 'accepted-sha'))
  assert.equal(ofType(plugin.api, 'issue.mr_review_requested').length, 0)
  assert.equal(created.length, 1)
  assert.equal(plugin.api.runtime.status.lastMrLink.reason, 'state')
  assert.equal(plugin.api.runtime.status.lastMrLink.detail, 'accepted')
  assert.equal(plugin.api.getIssue(issue.id).state, 'accepted')
})

test('direct GitHub pull_request payload from ci-link also triggers on opened and reopened', async () => {
  const created = []
  const plugin = await started({ mrReviewer: 'verifier' }, { createHook: options => created.push(options) })
  const { api, issueId } = plugin
  const send = async (action, sha, url, key) => {
    await api.emit({ source: 'github', type: 'external.received', partition: 'external:github', dedupeKey: key, payload: githubPayload('pull_request', pullRequestBody({ action, branch: `baton/${issueId}`, sha, url })) })
    await api.pumpNow()
  }
  await send('opened', 'open-sha', 'https://github.com/o/r/pull/21', 'gh-open')
  await send('reopened', 'reopen-sha', 'https://github.com/o/r/pull/22', 'gh-reopen')
  const requests = ofType(api, 'issue.mr_review_requested')
  assert.deepEqual(requests.map(request => request.payload.headSha), ['open-sha', 'reopen-sha'])
  assert.equal(created.length, 3)
  assert.equal(api.getIssue(issueId).state, 'in_progress')
})

test('the reviewer conclusion comment ends its MR review session and wakes the follower', async () => {
  const { routes, webServer } = routeHarness()
  const secret = 'mr-retire-check'
  const created = []
  const plugin = await started(
    { mrReviewer: 'verifier', ingress: { github: { secret } } },
    { webServer, createHook: options => created.push(options) },
  )
  const { api, issueId, lead } = plugin
  const send = githubSender(routes.get('/workbench/ingress/github'), secret)
  await send('pull_request', pullRequestBody({ action: 'synchronize', branch: `baton/${issueId}`, sha: 'sha-1' }), 'retire-1')
  await api.pumpNow()
  const reviewer = ofType(api, 'issue.mr_review_requested').at(-1).payload.sessionId
  assert.equal(plugin.agents.has(reviewer), true)
  const before = plugin.agents.get(lead).received.length

  await api.addComment({ issueId, body: 'review: looks good', actor: reviewer, bySessionId: reviewer })
  await settle()

  assert.equal(plugin.agents.has(reviewer), false, 'the reviewer session ends after it reports its conclusion')
  assert.ok(plugin.agents.get(lead).received.length > before, 'its comment wakes the follower session')
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'the conclusion comment does not change the state')
})

test('an external comment with GitHub login human still spends the automatic wake budget', async () => {
  const plugin = await started({ mrReviewer: 'verifier', perIssueWakeBudget: 2 }, {})
  const { api, issueId, lead } = plugin
  await api.linkIssue({ issueId, kind: 'pr', url: PR_URL, branch: `baton/${issueId}`, bySessionId: 'human' })
  const budgetKey = `budget:${issueId}`
  assert.equal(api.runtime.store.get('meta', budgetKey)?.value, 1, 'starting the requirement spent one wake')
  const leadAgent = plugin.agents.get(lead)
  const before = leadAgent.received.length
  for (const id of ['h1', 'h2', 'h3']) {
    await api.emit({
      source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: `human-login-${id}`,
      payload: { kind: 'mr_comment', url: PR_URL, comment: { id, body: 'please look', author: 'human', authorType: 'User' } },
    })
  }
  await api.pumpNow()
  assert.equal(api.runtime.store.get('meta', budgetKey)?.value, 2, 'the external comment is not treated as a human wake')
  assert.equal(leadAgent.received.length, before + 1, 'the budget allows only one more wake')
  assert.equal(ofType(api, 'issue.commented').length, 3, 'all comments are recorded even when their wake is suppressed')
})

test('a queued MR review request is dropped after the requirement is accepted', async () => {
  const created = []
  const plugin = await started({ mrReviewer: 'verifier' }, { createHook: options => created.push(options) })
  const { api, tools, issueId, lead } = plugin
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(api.getIssue(issueId).state, 'accepted')
  const before = created.length
  const stale = await api.emit({
    source: 'workbench', type: 'issue.mr_review_requested', partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: {
      issueId, roleId: 'verifier', sessionId: 'session-wb-stale', headSha: 'sha-old', prUrl: PR_URL,
      summary: 'stale review', wake: { mode: 'fresh' }, bySessionId: 'external:github',
    },
  })
  assert.equal(stale.duplicate, false)
  await api.pumpNow()
  assert.equal(created.length, before, 'no reviewer session is opened for a stale request')
  assert.equal(api.getIssue(issueId).state, 'accepted')
})
