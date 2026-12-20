import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool, MAIN } from '../helpers/plugin-fixture.js'

/**
 * Progress record ("state spine"): the agent writes tried / blocker / next with
 * `baton_progress_update`, `baton_issue_get` reads it back, and resuming wakes carry it.
 * A progress write is bookkeeping: it wakes nobody and never starts, advances or
 * revives a requirement.
 */

/** One requirement started on its own follower session. */
async function started(options = {}) {
  const plugin = await boot({ createHook: () => {}, ...options, config: { cwd: fixture().root, agentLoadDefault: 1, ...(options.config ?? {}) } })
  const issue = await plugin.api.createIssue({ title: 'ship it', body: 'body' })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  const lead = plugin.agents.get(assigned.leadSessionId)
  assert.ok(lead !== undefined, 'the follower session exists')
  return { ...plugin, issue: assigned, lead }
}

test('the tool writes through the project state file and baton_issue_get reads it back', async () => {
  const { api, tools, issue, lead } = await started()
  const result = await callTool(tools, 'baton_progress_update', { issueId: issue.id, tried: 'ran npm test', next: 'fix the parser' }, lead)
  assert.equal(result.progress.tried, 'ran npm test')
  assert.equal(result.progress.bySessionId, lead.id)

  const stored = JSON.parse(readFileSync(join(fixture().root, '.baton', 'issues', `${issue.id}.json`), 'utf8'))
  assert.equal(stored.record.progress.next, 'fix the parser', 'the state file is the source of truth')
  assert.equal(stored.record.progress.bySessionId, lead.id)
  const event = api.runtime.bus.since(0, 1000).find(item => item.type === 'issue.progress')
  assert.equal(event.payload.bySessionId, lead.id, 'the event names its writer')

  const read = await callTool(tools, 'baton_issue_get', { issueId: issue.id }, lead)
  assert.equal(read.issue.progress.tried, 'ran npm test')
  assert.equal(read.issue.progress.blocker, null)
  const fresh = await callTool(tools, 'baton_issue_get', { issueId: (await api.createIssue({ title: 'other' })).id }, lead)
  assert.equal(fresh.issue.progress, null, 'no record reads as null')
})

test('the tool validates its arguments before anything is written', async () => {
  const { api, tools, issue, lead } = await started()
  const before = api.runtime.bus.since(0, 1000).length
  await assert.rejects(callTool(tools, 'baton_progress_update', { issueId: issue.id }, lead), /nothing to record/)
  await assert.rejects(callTool(tools, 'baton_progress_update', { issueId: issue.id, tried: 42 }, lead), /tried must be a string/)
  await assert.rejects(callTool(tools, 'baton_progress_update', { issueId: '', tried: 'x' }, lead), /issueId/)
  await assert.rejects(callTool(tools, 'baton_progress_update', { issueId: 'issue-missing', tried: 'x' }, lead), /no such issue/)
  assert.equal(api.runtime.bus.since(0, 1000).length, before, 'a refused write leaves no event')
  const long = await callTool(tools, 'baton_progress_update', { issueId: issue.id, blocker: 'b'.repeat(5000) }, lead)
  assert.equal(long.progress.blocker.length, 2000)
  assert.match(long.progress.blocker, /…\[已截断\]$/)
})

test('a progress update wakes nobody and changes no state', async () => {
  const { api, tools, issue, lead } = await started()
  const other = fakeAgent('session-other')
  const leadBefore = lead.received.length
  const updatedAt = api.getIssue(issue.id).updatedAt
  await callTool(tools, 'baton_progress_update', { issueId: issue.id, blocker: 'waiting on CI' }, other)
  await api.pumpNow()
  assert.equal(lead.received.length, leadBefore, 'the follower is not woken by someone else recording progress')
  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'in_progress')
  assert.equal(after.updatedAt, updatedAt)
  const decision = api.listDecisions({ includeSuppressed: true, limit: 50 }).find(row => row.type === 'issue.progress')
  assert.equal(decision?.mode, 'none')
})

test('a progress update never claims, starts or revives work', async () => {
  const main = fakeAgent(MAIN)
  const agents = new Map([[MAIN, main]])
  const resumable = new Set()
  const { api, tools } = await boot({ agents, resumable, hideCreated: true, config: { reliveCooldownMs: 0, autoAssignRole: 'steward' } })
  // A pool requirement that auto-assignment would claim on the next promoting pump.
  await api.emit({
    source: 'workbench', type: 'issue.created', partition: 'issue:p-1', subject: { kind: 'issue', id: 'p-1' },
    payload: { issueId: 'p-1', title: 'pool', body: '', by: 'human', bySessionId: 'human', autoAssign: false },
  })
  // A started requirement whose follower then dies: a promoting pump would revive it.
  await api.emit({
    source: 'workbench', type: 'issue.created', partition: 'issue:p-2', subject: { kind: 'issue', id: 'p-2' },
    payload: { issueId: 'p-2', title: 'running', body: '', by: 'human', bySessionId: 'human' },
  })
  await api.emit({
    source: 'workbench', type: 'issue.assigned', partition: 'issue:p-2', subject: { kind: 'issue', id: 'p-2' },
    payload: { issueId: 'p-2', assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()
  const lead = api.getIssue('p-2').leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '')
  agents.delete(lead)
  api.runtime.ownedAgents.delete(lead)
  resumable.add(lead)
  // Make the pool requirement claimable only now, so only a later pump could claim it.
  const stored = api.runtime.store.get('issues', 'p-1')
  api.runtime.store.put('issues', 'p-1', { ...stored, issue: { ...stored.issue, autoAssign: true } })
  const relive = api.runtime.status.lastRelive

  await callTool(tools, 'baton_progress_update', { issueId: 'p-2', tried: 'x' }, main)
  await callTool(tools, 'baton_progress_update', { issueId: 'p-1', next: 'y' }, main)

  assert.equal(api.runtime.status.lastRelive, relive, 'no revive attempt ran')
  assert.equal(api.getIssue('p-2').leadSessionId, lead, 'the dead session is not replaced')
  assert.ok(api.agents().every(agent => agent.sessionId === MAIN), 'no session was opened or resumed')
  assert.equal(api.getIssue('p-1').state, 'pool', 'nothing was claimed')
})

test('a rejection keeps its note and the resumed follower hears the last progress', async () => {
  const { api, tools, issue, lead, agents } = await started()
  await callTool(tools, 'baton_progress_update', { issueId: issue.id, tried: 'patched the parser', next: 'add a test' }, lead)
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, lead)
  await api.reviewIssue({ issueId: issue.id, verdict: 'reject', by: 'human', note: 'the edge case still fails' })

  const progress = api.getIssue(issue.id).progress
  assert.equal(progress.rejection.note, 'the edge case still fails')
  assert.equal(progress.tried, 'patched the parser')
  // Submission retired the follower; the rejection resumes it as a new handle.
  const wakes = agents.get(lead.id).received.map(message => message.content[0].text)
  const rejection = wakes.find(text => text.includes('issue.reviewed'))
  assert.ok(rejection !== undefined, 'the rejection wakes the follower')
  assert.match(rejection, /上次进度/)
  assert.match(rejection, /试过：patched the parser/)
  assert.match(rejection, /最近一次打回批注：the edge case still fails/)
  assert.match(rejection, /baton_progress_update/)
  const intent = api.runtime.store.entries('meta').find(([, row]) => row?.value?.delivered === true && /最近一次打回批注/.test(row.value.progressNote ?? ''))
  assert.ok(intent, 'the section is frozen with the wake record for a byte-identical replay')
})

test('a review note rides on the verdict instead of posting a waking comment', async () => {
  const { api, tools, issue, lead } = await started()
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, lead)
  const reviewer = fakeAgent('session-reviewer')
  await callTool(tools, 'baton_issue_review', { issueId: issue.id, verdict: 'reject', body: 'needs docs' }, reviewer)
  const after = api.getIssue(issue.id)
  assert.equal(after.progress.rejection.note, 'needs docs')
  assert.equal(after.comments.length, 0, 'the note is not duplicated into a second event')
  assert.equal(api.runtime.bus.since(0, 1000).filter(event => event.type === 'issue.commented').length, 0)
  assert.equal(after.acceptedNote, null)
})

test('unblocking wakes with the last progress only when there is a record', async () => {
  const { api, tools, issue, lead } = await started()
  await callTool(tools, 'baton_issue_block', { issueId: issue.id, reason: 'need a key' }, lead)
  let before = lead.received.length
  await api.unblockIssue(issue.id, 'key added', 'human')
  const plain = lead.received.slice(before).map(message => message.content[0].text).find(text => text.includes('issue.unblocked'))
  assert.ok(plain !== undefined)
  assert.doesNotMatch(plain, /上次进度/, 'no record, no section')

  await callTool(tools, 'baton_progress_update', { issueId: issue.id, blocker: 'need a second key' }, lead)
  await callTool(tools, 'baton_issue_block', { issueId: issue.id, reason: 'need another key' }, lead)
  before = lead.received.length
  await api.unblockIssue(issue.id, 'second key added', 'human')
  const withRecord = lead.received.slice(before).map(message => message.content[0].text).find(text => text.includes('issue.unblocked'))
  assert.match(withRecord, /上次进度[^\n]*：\n- 卡在：need a second key/)
})
