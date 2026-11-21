import assert from 'node:assert/strict'
import { test, boot, callTool, MAIN, memoryStorageDomain, fakeWorkspaceRegistry, fixture, fakeAgent } from './plugin-fixture.js'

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
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.leadSessionId, lead)
  assert.match(api.runtime.status.lastRelive.error, /人工处理/)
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
  const created = await callTool(tools, 'wb_issue_create', { title: 'attach me', body: '' }, main)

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
  const created = await callTool(first.tools, 'wb_issue_create', { title: 'heal me', body: '' }, main)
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
