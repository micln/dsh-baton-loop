import assert from 'node:assert/strict'
import { test, boot, callTool, MAIN, memoryStorageDomain, fakeWorkspaceRegistry, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

test('a requirement whose follower session died is re-woken instead of sitting in progress', async () => {
  // Regression the user hit: the panel said 进行中 while no session was running.
  // A requirement keeps its concurrency slot until something notices the session
  // is gone; without an incoming event nothing ever looks, so the slot leaks.
  const main = fakeAgent(MAIN)
  const agents = new Map([[MAIN, main]])
  const resumable = new Set()
  const storage = memoryStorageDomain()
  const mounted = []
  const resumes = []
  const first = await boot({ agents, resumable, storage, hideCreated: true, config: { reliveCooldownMs: 0 } })
  const { api } = first

  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:relive-1',
    subject: { kind: 'issue', id: 'relive-1' },
    payload: { issueId: 'relive-1', title: 'resume me', body: '', by: 'human', bySessionId: 'human' },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: 'issue:relive-1',
    subject: { kind: 'issue', id: 'relive-1' },
    payload: { issueId: 'relive-1', assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()
  const started = api.getIssue('relive-1')
  assert.equal(started.state, 'in_progress')
  const lead = started.leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '')

  // The follower session ends: the host no longer lists it, the plugin no longer
  // owns its handle, but the conversation is still on disk and can be resumed.
  agents.delete(lead)
  resumable.add(lead)
  await first.dispose()
  const second = await boot({
    agents, resumable, storage, hideCreated: true, config: { reliveCooldownMs: 0 },
    readSession: async id => ({ session: { id, agentPreset: 'old' }, events: [{ type: 'agent-preset/selected', data: { agentPreset: 'reviewer' } }] }),
    mountPreset: async (_ctx, preset) => mounted.push(preset),
    resumeHook: options => resumes.push(options),
  })
  await second.api.pumpNow()

  assert.deepEqual(second.api.runtime.status.lastRelive, { issueId: 'relive-1', action: 'rewake', attempt: 1 })
  const relived = second.api.getIssue('relive-1')
  assert.equal(relived.leadSessionId, lead, 'the original session remains bound')
  assert.deepEqual(mounted, ['reviewer'])
  assert.equal(resumes[0].resumeSessionId, lead)
  assert.equal(resumes[0].agentOptions.model, 'test-1')
  assert.ok(second.api.agents().some(agent => agent.sessionId === lead), 'the original session is live')
  assert.equal(relived.state, 'in_progress')
})

test('a requirement whose follower session cannot be revived stops for human attention', async t => {
  const main = fakeAgent(MAIN)
  const agents = new Map([[MAIN, main]])
  // The first session opens fine; every later one fails (no provider/model), which is
  // what a dead follower plus a broken model selection looks like in production.
  let created = 0
  const { api } = await boot({
    agents,
    hideCreated: true,
    config: { reliveCooldownMs: 0, reliveLimit: 1 },
    createHook: () => {
      created += 1
      if (created > 1) throw new Error('no provider/model')
    },
  })

  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:relive-2',
    subject: { kind: 'issue', id: 'relive-2' },
    payload: { issueId: 'relive-2', title: 'cannot resume', body: '', by: 'human', bySessionId: 'human' },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: 'issue:relive-2',
    subject: { kind: 'issue', id: 'relive-2' },
    payload: { issueId: 'relive-2', assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()
  const current = api.getIssue('relive-2')
  const lead = current.leadSessionId
  agents.delete(lead)
  api.runtime.ownedAgents.delete(lead)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  // The production sweep deliberately ignores updates younger than 1 ms even
  // with a zero cooldown; fix the clock and age the issue deterministically.
  api.runtime.store.put('issues', 'relive-2', { issue: { ...current, updatedAt: now - 1000 } })
  await api.runtime.store.flush()

  await api.pumpNow()
  await api.pumpNow()

  const issue = api.getIssue('relive-2')
  // Giving up quietly left the requirement "in progress" forever: the panel showed
  // 进行中, the slot stayed taken, and the only clue was a status field nobody looks
  // at. The stop must be a real one state, with its reason on the requirement.
  assert.equal(issue.state, 'blocked')
  assert.equal(issue.leadSessionId, lead)
  assert.equal(issue.resumeState, 'in_progress')
  assert.match(issue.blockedReason, /自动续跑已达 1 次，需人工处理/)
  assert.equal(api.runtime.status.lastRelive.action, 'stopped')
})

test('unblocking a requirement clears the reason and reopens the work', async () => {
  // The panel shows a blocked requirement with its reason; without a way back the
  // only exit was "end this requirement", which loses the work.
  const main = fakeAgent(MAIN)
  const { api } = await boot({ agents: new Map([[MAIN, main]]) })

  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:unblock-1',
    subject: { kind: 'issue', id: 'unblock-1' },
    payload: { issueId: 'unblock-1', title: 'blocked then freed', body: '', by: 'human', bySessionId: 'human' },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.blocked',
    partition: 'issue:unblock-1',
    subject: { kind: 'issue', id: 'unblock-1' },
    payload: { issueId: 'unblock-1', reason: 'waiting for a human decision', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()
  assert.equal(api.getIssue('unblock-1').state, 'blocked')

  await api.unblockIssue('unblock-1', 'decided', 'human')
  const issue = api.getIssue('unblock-1')
  assert.equal(issue.state, issue.resumeState === 'in_progress' ? 'in_progress' : 'ready')
  assert.equal(issue.blockedReason, null)
  assert.equal(issue.resumeState, null)

  // A honest no-op: unblocking something that is not blocked must not emit.
  const before = api.runtime.store.entries('log').length
  await api.unblockIssue('unblock-1', '', 'human')
  assert.equal(api.runtime.store.entries('log').length, before)
})

test('blocking the same requirement twice still lets the second unblock through', async () => {
  // Regression: commands were deduped by payload hash, so the second unblock of a
  // requirement (same issueId, same empty note) hashed to the first and was dropped
  // as a duplicate: the panel showed "已解除受阻" while the store stayed blocked.
  const main = fakeAgent(MAIN)
  const { api } = await boot({ agents: new Map([[MAIN, main]]) })
  const seed = async (type, extra) => api.emit({
    source: 'workbench',
    type,
    partition: 'issue:reblock-1',
    subject: { kind: 'issue', id: 'reblock-1' },
    payload: { issueId: 'reblock-1', by: 'human', bySessionId: 'human', ...extra },
  })

  await seed('issue.created', { title: 'blocked twice', body: '' })
  await seed('issue.assigned', { assignee: 'steward' })
  await api.pumpNow()
  const started = api.getIssue('reblock-1')
  assert.equal(started.state, 'in_progress')

  await seed('issue.blocked', { reason: 'first stop' })
  await api.pumpNow()
  assert.equal(api.getIssue('reblock-1').state, 'blocked')
  await api.unblockIssue('reblock-1', '', 'human')
  assert.equal(api.getIssue('reblock-1').state, 'in_progress')

  await seed('issue.blocked', { reason: 'second stop' })
  await api.pumpNow()
  const reblocked = api.getIssue('reblock-1')
  assert.equal(reblocked.state, 'blocked')
  // The first resume point survives the second block, so the requirement still
  // knows it was interrupted mid-work.
  assert.equal(reblocked.resumeState, 'in_progress')

  const before = api.runtime.store.entries('log').length
  await api.unblockIssue('reblock-1', '', 'human')
  assert.equal(api.runtime.store.entries('log').length, before + 1)
  assert.equal(api.getIssue('reblock-1').state, 'in_progress')
  assert.equal(api.getIssue('reblock-1').blockedReason, null)
})

test('a wake session joins the workspace of the requirement it works on', async () => {
  // Regression: the Workspace registry only bootstraps stored sessions once, at
  // first use. A session this plugin creates later stayed unknown to it, so the
  // sidebar filed every requirement session under "未分组" instead of the project.
  const workspaceStub = fakeWorkspaceRegistry()
  const main = fakeAgent(MAIN)
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main]]),
    hideCreated: true,
    workspaceRegistry: workspaceStub.registry,
  })
  const created = await callTool(tools, 'baton_issue_create', { title: 'attach me', body: '' }, main)

  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: `issue:${created.issueId}`,
    subject: { kind: 'issue', id: created.issueId },
    payload: { issueId: created.issueId, assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  for (let attempt = 0; attempt < 100 && api.getIssue(created.issueId).state !== 'in_progress'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }

  const lead = api.getIssue(created.issueId).leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '', 'the requirement owns a session')
  assert.deepEqual(workspaceStub.attached, [lead], 'the created session is attached to the workspace')
})

test('boot attaches the sessions of requirements started before the workspace hook', async () => {
  // Same regression from the other side: requirements that already carry a
  // `leadSessionId` must be reconciled once per boot, or their sessions stay
  // ungrouped forever.
  const storage = memoryStorageDomain()
  const main = fakeAgent(MAIN)
  main.cwd = fixture().root
  main.session.header.cwd = fixture().root
  const first = await boot({ storage, agents: new Map([[MAIN, main]]), hideCreated: true })
  const created = await callTool(first.tools, 'baton_issue_create', { title: 'heal me', body: '' }, main)
  await first.api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: `issue:${created.issueId}`,
    subject: { kind: 'issue', id: created.issueId },
    payload: { issueId: created.issueId, assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  for (let attempt = 0; attempt < 100 && first.api.getIssue(created.issueId).state !== 'in_progress'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const lead = first.api.getIssue(created.issueId).leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '')

  // Restart with a registry that has never seen this session.
  await first.dispose()
  const workspaceStub = fakeWorkspaceRegistry(fixture().root)
  // The sweep is deliberately delayed in production so the registry can settle;
  // the test asks for it immediately.
  await boot({
    storage,
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    workspaceRegistry: workspaceStub.registry,
    config: { workspaceReconcileDelayMs: 0 },
  })
  for (let attempt = 0; attempt < 100 && !workspaceStub.attached.includes(lead); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.ok(workspaceStub.attached.includes(lead), 'the stored requirement session is attached on boot')
})

/** Every event the bus keeps, oldest first. */
const busEvents = api => api.runtime.store.entries('log').flatMap(([, row]) => (row?.event ? [row.event] : []))

/**
 * Boot one requirement in progress whose follower session is alive and idle: the
 * shape a sweep sees once the follower's turn ended but the session still exists.
 */
async function idleRequirement(t, { reliveLimit, quietHours, startClock }) {
  const agents = new Map([[MAIN, fakeAgent(MAIN)]])
  const { api } = await boot({
    agents,
    hideCreated: true,
    config: { reliveCooldownMs: 0, reliveLimit, ...(quietHours ? { quietHours } : {}) },
  })
  const seed = (type, extra) => api.emit({
    source: 'workbench',
    type,
    partition: 'issue:budget-1',
    subject: { kind: 'issue', id: 'budget-1' },
    payload: { issueId: 'budget-1', by: 'human', bySessionId: 'human', ...extra },
  })
  await seed('issue.created', { title: 'idle follower', body: '' })
  await seed('issue.assigned', { assignee: 'steward' })
  await api.pumpNow()
  assert.equal(api.getIssue('budget-1').state, 'in_progress')
  // The sweep ignores requirements touched in the last minute, so drive time with a
  // fixed clock instead of sleeping 61 s per round.
  let clock = startClock ?? Date.now()
  t.mock.method(Date, 'now', () => clock)
  return {
    api,
    lead: api.getIssue('budget-1').leadSessionId,
    recoveries: () => busEvents(api).filter(event => event.type === 'issue.recovery'),
    reliveMeta: () => api.runtime.store.get('meta', 'relive:budget-1')?.value,
    setClock(value) {
      clock = value
    },
    async minute() {
      clock += 61_000
      await api.pumpNow()
    },
  }
}

test('the relive budget bounds how often a stuck requirement is woken', async t => {
  // The reported loop: a requirement stayed "in progress" while its follower went
  // idle, so every sweep woke it again — for ever. The budget exists to stop that,
  // and when it runs out the requirement must stop instead of holding a slot.
  const { api, recoveries, reliveMeta, minute } = await idleRequirement(t, { reliveLimit: 2 })

  for (let sweep = 0; sweep < 6; sweep += 1) await minute()

  assert.equal(recoveries().length, 2, 'the budget bounds the number of automatic re-wakes')
  // Counted once per wake: the sweep writes the authoritative attempt and the bus
  // must not add a second one for the same recovery event.
  assert.equal(reliveMeta().attempts, 2, 'each re-wake is counted exactly once')

  const stopped = api.getIssue('budget-1')
  assert.equal(stopped.state, 'blocked', 'an exhausted budget stops the requirement')
  assert.equal(stopped.resumeState, 'in_progress')
  assert.match(stopped.blockedReason, /自动续跑已达 2 次，需人工处理/)
  assert.equal(api.runtime.status.lastRelive.action, 'stopped')

  const stopEvent = busEvents(api).find(event => event.type === 'issue.blocked')
  assert.ok(stopEvent, 'the stop is an event, so the panel log shows why it stopped')
  assert.equal(stopEvent.payload?.automated, true)
  assert.notEqual(api.status().lastWake?.eventId, stopEvent.id, 'an automatic stop wakes nobody')
})

test('unblocking a requirement that spent its relive budget gives it a fresh budget', async t => {
  // The stop is advice, not a trap: a human who fixed the follower session gets the
  // automatic recovery back.
  const { api, recoveries, minute } = await idleRequirement(t, { reliveLimit: 1 })

  await minute()
  assert.equal(api.getIssue('budget-1').state, 'blocked')
  assert.equal(recoveries().length, 1)

  await api.unblockIssue('budget-1', 'follower fixed', 'human')
  assert.equal(api.getIssue('budget-1').state, 'in_progress')
  await minute()

  assert.equal(recoveries().length, 2, 'a human unblock re-opens the budget')
})

test('quiet hours suspend automatic recovery instead of spending the budget', async t => {
  // A wake dropped by the dispatch gate (quiet hours) used to be counted as an
  // attempt anyway, so a requirement whose follower was idle over a quiet evening
  // was blocked with "自动续跑已达 3 次" although nothing had ever been woken.
  // A future date keeps the driven clock ahead of the timestamps the requirement
  // was created with, so only the quiet window decides whether the sweep runs.
  const at = (hour, minute, second) => new Date(2027, 0, 2, hour, minute, second).getTime()
  const { api, recoveries, reliveMeta, minute, setClock } = await idleRequirement(t, {
    reliveLimit: 2,
    quietHours: ['03:00-03:05'],
    startClock: at(3, 0, 30),
  })

  for (let sweep = 0; sweep < 3; sweep += 1) await minute()

  assert.equal(recoveries().length, 0, 'the sweep does not even ask for a wake')
  assert.equal(reliveMeta(), undefined, 'and spend no budget')
  assert.equal(api.getIssue('budget-1').state, 'in_progress')
  assert.equal(api.runtime.status.lastRelive.action, 'quiet-hours')

  setClock(at(3, 6, 0))
  // Two pumps: a single pass already drains several sweeps, and a second one must
  // not add anything beyond the budget.
  await api.pumpNow()
  await api.pumpNow()

  assert.equal(recoveries().length, 2, 'the whole budget is still there once the window closes')
  assert.equal(reliveMeta().attempts, 2)
  assert.equal(api.getIssue('budget-1').state, 'blocked')
})

test('a recorded stop that never reached the bus is sent again instead of stalling', async t => {
  // `emit` can fail after the budget was already marked as given up (the project
  // write failed, or the process died). Waiting for a human then means waiting for
  // a stop nobody can see: the requirement stays "in progress" for ever.
  const { api, recoveries, reliveMeta, setClock } = await idleRequirement(t, { reliveLimit: 2 })
  // Coherent history without touching the project file: last touched when it was
  // created, gave up a minute later, silent for another minute since. The clock is
  // the only thing that moves, so the sweep cannot lose a race against
  // `refreshProjects()` re-reading the snapshot from disk.
  const gaveUpAt = Date.now() + 60_000
  api.runtime.store.put('meta', 'relive:budget-1', { value: { attempts: 2, at: gaveUpAt, gaveUp: true } })
  await api.runtime.store.flush()
  setClock(gaveUpAt + 60_000)

  await api.pumpNow()

  const issue = api.getIssue('budget-1')
  assert.equal(issue.state, 'blocked', 'the pending stop actually lands')
  assert.match(issue.blockedReason, /自动续跑已达 2 次，需人工处理/)
  assert.equal(recoveries().length, 0, 'the retry only sends the stop, not a wake')
  assert.equal(reliveMeta().attempts, 2, 'the retry spends no extra budget')

  await api.pumpNow()
  assert.equal(busEvents(api).filter(event => event.type === 'issue.blocked').length, 1, 'the stop is sent once')
})
