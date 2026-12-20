import assert from 'node:assert/strict'
import { test, boot, callTool, fixture, fakeAgent } from '../helpers/plugin-fixture.js'
import { loadWorkbenchService } from '../../src/host/service.js'

/** Let the fire-and-forget retirement run its microtasks. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

/** Create a requirement owned by `steward` and return it with its live session. */
async function started(hooks = {}) {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 }, ...hooks })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)
  const created = await callTool(plugin.tools, 'baton_issue_create', { title: 'finish me' }, author)
  await plugin.api.assignIssue({ issueId: created.issueId, assignee: 'steward', by: 'human' })
  const issue = plugin.api.getIssue(created.issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(typeof issue.leadSessionId, 'string')
  return { ...plugin, issue, author }
}

/** The panel service class over a booted plugin api. */
async function panelService(api) {
  const Service = await loadWorkbenchService(api)
  return Service === undefined ? undefined : Object.create(Service.prototype)
}

/** Submit the requirement and let its follower retire. */
async function retiredAfterSubmit({ tools, agents, issue }) {
  const lead = issue.leadSessionId
  const worker = agents.get(lead)
  const submitted = await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  assert.equal(submitted.state, 'awaiting_acceptance')
  await settle()
  assert.equal(agents.has(lead), false, 'submission retires the follower')
  return { lead, worker }
}

test('a panel accept with a note neither wakes nor revives the retired follower', async t => {
  const { api, tools, agents, issue } = await started()
  const { lead, worker } = await retiredAfterSubmit({ tools, agents, issue })
  const service = await panelService(api)
  if (service === undefined) return t.skip('optional Typert peer is absent')
  const beforeWake = api.status().lastWake
  const beforeReceived = worker.received.length
  const beforeComments = api.getIssue(issue.id).comments.length

  await service.reviewIssue(issue.id, 'accept', 'looks good', false)
  await settle()

  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'accepted')
  assert.equal(after.acceptedNote, 'looks good', 'the note stays readable on the accepted requirement')
  assert.equal(after.comments.length, beforeComments, 'accepting does not post a second event')
  assert.equal(agents.has(lead), false, 'the retired follower is not resurrected')
  assert.deepEqual(api.status().lastWake, beforeWake, 'acceptance produces no wake')
  assert.equal(worker.received.length, beforeReceived)
  const read = await callTool(tools, 'baton_issue_get', { issueId: issue.id }, fakeAgent('session-reader'))
  assert.equal(read.issue.acceptedNote, 'looks good')
  assert.ok(api.runtime.bus.since(0, 1000).every(event => !(event.type === 'issue.commented' && event.payload?.comment?.body === 'looks good')))
})

test('an agent accept with a note neither wakes nor revives the retired follower', async () => {
  const { api, tools, agents, issue } = await started()
  const { lead, worker } = await retiredAfterSubmit({ tools, agents, issue })
  const beforeWake = api.status().lastWake
  const beforeReceived = worker.received.length
  const reviewer = fakeAgent('session-reviewer')

  const result = await callTool(tools, 'baton_issue_review', { issueId: issue.id, verdict: 'accept', body: 'verified independently' }, reviewer)
  await settle()

  assert.equal(result.state, 'accepted')
  const after = api.getIssue(issue.id)
  assert.equal(after.acceptedNote, 'verified independently')
  assert.equal(after.comments.length, 0)
  assert.equal(agents.has(lead), false, 'the retired follower is not resurrected')
  assert.deepEqual(api.status().lastWake, beforeWake, 'acceptance produces no wake')
  assert.equal(worker.received.length, beforeReceived)
  assert.equal(reviewer.received.length, 0)
})

test('a panel rejection with a note wakes the retired follower exactly once', async t => {
  const { api, tools, agents, issue } = await started()
  const { lead } = await retiredAfterSubmit({ tools, agents, issue })
  const service = await panelService(api)
  if (service === undefined) return t.skip('optional Typert peer is absent')

  const rejected = await service.reviewIssue(issue.id, 'reject', 'please add a test', false)
  await settle()

  assert.equal(rejected.state, 'in_progress')
  assert.equal(api.getIssue(issue.id).progress.rejection.note, 'please add a test')
  assert.equal(agents.has(lead), true, 'the rejection resumes the same follower')
  const received = agents.get(lead).received
  assert.equal(received.length, 1, 'one rejection, one wake')
  assert.match(received[0].content[0].text, /issue\.reviewed/)
  assert.ok(api.runtime.bus.since(0, 1000).every(event => !(event.type === 'issue.commented' && event.payload?.comment?.body === 'please add a test')))
})

test('an agent rejection with a note wakes the follower exactly once', async () => {
  const { tools, agents, issue } = await started()
  const { lead } = await retiredAfterSubmit({ tools, agents, issue })
  const reviewer = fakeAgent('session-reviewer')

  await callTool(tools, 'baton_issue_review', { issueId: issue.id, verdict: 'reject', body: 'needs work' }, reviewer)
  await settle()

  const received = agents.get(lead).received
  assert.equal(received.length, 1, 'one rejection, one wake')
  assert.match(received[0].content[0].text, /issue\.reviewed/)
  assert.equal(reviewer.received.length, 0)
})

test('baton_issue_comment never promotes queued requirements', async () => {
  const { api, tools, agents } = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  api.saveRole({ id: 'worker', name: 'Worker', load: 1 })
  const a = await api.createIssue({ title: 'A' })
  await api.assignIssue({ issueId: a.id, assignee: 'worker', by: 'human' })
  assert.equal(api.getIssue(a.id).state, 'in_progress')
  const b = await api.createIssue({ title: 'B' })
  await api.assignIssue({ issueId: b.id, assignee: 'worker', by: 'human' })
  assert.equal(api.getIssue(b.id).state, 'ready', 'B waits for the one slot')

  // Release A's slot without running promotions.
  api.runtime.suppressPromotions += 1
  try {
    await api.emit({
      source: 'workbench',
      type: 'issue.closed',
      dedupeKey: `test-close:${a.id}`,
      partition: `issue:${a.id}`,
      subject: { kind: 'issue', id: a.id },
      payload: { issueId: a.id, by: 'human', bySessionId: 'human', note: 'done' },
    })
    await api.pumpNow({ promote: false })
  } finally {
    api.runtime.suppressPromotions -= 1
  }
  assert.equal(api.getIssue(a.id).state, 'closed')
  assert.equal(api.getIssue(b.id).state, 'ready')
  const sessionsBefore = agents.size

  const commenter = fakeAgent('session-commenter')
  const result = await callTool(tools, 'baton_issue_comment', { issueId: a.id, body: 'just a note' }, commenter)

  assert.equal(result.state, 'closed')
  assert.equal(api.getIssue(a.id).comments.at(-1).body, 'just a note')
  assert.equal(api.getIssue(b.id).state, 'ready', 'a comment must not start the queued requirement')
  assert.equal(api.getIssue(b.id).leadSessionId, null)
  assert.equal(agents.size, sessionsBefore, 'no new session for B')
})

test('a review with a body does not promote queued requirements', async () => {
  const { api, tools, agents } = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  api.saveRole({ id: 'worker', name: 'Worker', load: 1 })
  const a = await api.createIssue({ title: 'A' })
  await api.assignIssue({ issueId: a.id, assignee: 'worker', by: 'human' })
  const b = await api.createIssue({ title: 'B' })
  await api.assignIssue({ issueId: b.id, assignee: 'worker', by: 'human' })
  assert.equal(api.getIssue(b.id).state, 'ready')
  const aLead = api.getIssue(a.id).leadSessionId

  // Move A to awaiting acceptance without running promotions, so B still waits.
  api.runtime.suppressPromotions += 1
  try {
    await api.emit({
      source: 'tool',
      type: 'issue.submitted',
      dedupeKey: `test-submit:${a.id}`,
      partition: `issue:${a.id}`,
      subject: { kind: 'issue', id: a.id },
      payload: { issueId: a.id, by: aLead, bySessionId: aLead, summary: 'done' },
    })
    await api.pumpNow({ promote: false })
  } finally {
    api.runtime.suppressPromotions -= 1
  }
  assert.equal(api.getIssue(a.id).state, 'awaiting_acceptance')
  assert.equal(api.getIssue(b.id).state, 'ready')
  const sessionsBefore = agents.size
  const reviewer = fakeAgent('session-reviewer')

  const result = await callTool(tools, 'baton_issue_review', { issueId: a.id, verdict: 'accept', body: 'ok' }, reviewer)

  assert.equal(result.state, 'accepted')
  assert.equal(api.getIssue(a.id).acceptedNote, 'ok')
  assert.equal(api.getIssue(b.id).state, 'ready', 'a review must not start the queued requirement')
  assert.equal(agents.size, sessionsBefore, 'no new session for B')
})
