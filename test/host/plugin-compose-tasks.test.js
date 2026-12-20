import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join } from 'node:path'
import { WORKBENCH_DOMAIN } from '../../src/storage/store.js'
import { test, boot, MAIN, memoryStorageDomain, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

test('a requirement created from the panel is a normal pool requirement', async () => {
  const plugin = await boot({ config: { cwd: fixture().root } })
  const issue = await plugin.api.createIssue({ title: 'panel made', body: 'body text' })
  assert.equal(issue.state, 'pool')
  assert.equal(issue.title, 'panel made')
  assert.equal(issue.body, 'body text')
  const listed = plugin.api.listIssues({ limit: 10 }).map(row => row.id)
  assert.ok(listed.includes(issue.id))
  await assert.rejects(() => plugin.api.createIssue({ title: '   ' }), /title is required/)
})

test('a requirement created from the panel can name its agent up front', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'panel picked an agent', body: '', assignee: 'steward' })
  assert.equal(issue.assignee, 'steward')
  // The assignment is emitted in the same pump, so the queue moves it out of the
  // pool immediately (ready, or in_progress once a slot was free).
  assert.notEqual(issue.state, 'pool')
  // The panel pick must not exist as a half-created issue when the role is bad.
  const before = plugin.api.listIssues({ limit: 100 }).length
  await assert.rejects(
    () => plugin.api.createIssue({ title: 'typo', assignee: 'ghost' }),
    /no such agent role: ghost/,
  )
  assert.equal(plugin.api.listIssues({ limit: 100 }).length, before)
})

test('a requirement the panel parks in the pool is never auto-assigned', async () => {
  // `autoAssignRole` is the board's default claimer; "no agent" must opt one
  // requirement out of it without turning the board's default off.
  const plugin = await boot({ config: { cwd: fixture().root, autoAssignRole: 'steward', agentLoadDefault: 1 } })
  const parked = await plugin.api.createIssue({ title: 'parked', autoAssign: false })
  assert.equal(parked.state, 'pool')
  assert.equal(parked.assignee, null)
  assert.equal(parked.autoAssign, false)

  // A normal create is still claimed, which proves the opt-out is what kept the
  // first one parked rather than auto-assignment being off for the whole board.
  const claimed = await plugin.api.createIssue({ title: 'claimed' })
  assert.notEqual(claimed.state, 'pool')
  assert.equal(plugin.api.getIssue(parked.id).assignee, null, 'the parked requirement stays unclaimed')

  // Picking an agent by hand is still the way to start a parked requirement.
  const assigned = await plugin.api.assignIssue({ issueId: parked.id, assignee: 'steward', by: 'human' })
  assert.notEqual(assigned.state, 'pool')
})

test('a requirement created from the panel lands in the workspace it picked', async () => {
  // A real directory, because the wake session only accepts an existing cwd.
  const dir = join(fixture().root, 'picked')
  mkdirSync(dir)
  try {
    const workspaces = [
      { id: 'ws-plugin', path: fixture().root, title: 'plugin' },
      { id: 'ws-picked', path: dir, title: 'picked' },
    ]
    const created = []
    const { api } = await boot({
      config: { cwd: fixture().root, agentLoadDefault: 1 },
      workspaces,
      createHook: options => created.push(options),
    })

    const issue = await api.createIssue({ title: 'into picked', workspace: 'ws-picked', assignee: 'steward' })
    assert.equal(issue.workspaceId, 'ws-picked')
    assert.equal(issue.workspaceTitle, 'picked')
    assert.equal(issue.workspacePath, dir)
    // The picked workspace becomes the requirement's cwd, so the session that
    // starts on it lives in that project rather than the plugin's own directory.
    assert.equal(created.length, 1)
    assert.equal(created[0].meta.cwd, dir)

    // The picker sends a path for buckets without an id; both keys are accepted.
    const byPath = await api.createIssue({ title: 'by path', workspace: dir })
    assert.equal(byPath.workspaceId, 'ws-picked')
    assert.deepEqual(
      api.listIssues({ workspace: 'ws-picked' }).map(row => row.title).sort(),
      ['by path', 'into picked'],
    )

    // An unknown key is a typo, not a silent fallback to the configured directory.
    const before = api.listIssues({ limit: 100 }).length
    await assert.rejects(() => api.createIssue({ title: 'nowhere', workspace: '/no/such/project' }), /no such workspace/)
    assert.equal(api.listIssues({ limit: 100 }).length, before)
  } finally {
    // The fixture owns this directory until all plugin instances are disposed.
  }
})

test('a bucket only issues have seen stays selectable from the compose picker', async () => {
  // No workspace registry: every issue is bucketed by its cwd path alone.
  const loose = join(fixture().root, 'loose')
  mkdirSync(loose)
  const { api } = await boot({ config: { cwd: loose } })
  const first = await api.createIssue({ title: 'loose work' })
  assert.equal(first.workspaceId, null)
  assert.equal(first.workspacePath, loose)
  assert.deepEqual(api.workspaceOptions().items.map(option => [option.title, option.path]), [['loose', loose]])

  // Picking that bucket must land there instead of failing with "no such workspace".
  const picked = await api.createIssue({ title: 'same loose bucket', workspace: loose })
  assert.equal(picked.workspaceId, null)
  assert.equal(picked.workspacePath, loose)
  assert.equal(api.listIssues({ workspace: loose }).length, 2)
})

test('a comment never starts or revives a session as a side effect', async () => {
  // User report: sending a comment from the detail pane "created a new session".
  // The comment itself only records an event, but the pump that follows used to
  // run promotions (auto-claim, queue starts, stalled-requirement revives). A
  // human discussion must never open work elsewhere.
  const main = fakeAgent(MAIN)
  const agents = new Map([[MAIN, main]])
  const resumable = new Set()
  const { api } = await boot({ agents, resumable, hideCreated: true, config: { reliveCooldownMs: 0 } })

  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:comment-1',
    subject: { kind: 'issue', id: 'comment-1' },
    payload: { issueId: 'comment-1', title: 'discuss only', body: '', by: 'human', bySessionId: 'human' },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: 'issue:comment-1',
    subject: { kind: 'issue', id: 'comment-1' },
    payload: { issueId: 'comment-1', assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()
  const lead = api.getIssue('comment-1').leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '')

  // The follower's session ends. Without the comment guard the next pump would
  // revive it on a brand-new session (`reconcileStalledIssues`).
  agents.delete(lead)
  api.runtime.ownedAgents.delete(lead)
  resumable.add(lead)

  await api.addComment({ issueId: 'comment-1', body: 'just a note', actor: 'human', bySessionId: 'human' })

  const issue = api.getIssue('comment-1')
  assert.equal(issue.comments.length, 1, 'the comment is recorded')
  assert.equal(issue.leadSessionId, lead, 'the dead session is not replaced')
  assert.ok(
    api.agents().every(agent => agent.sessionId === MAIN || agent.sessionId === lead),
    'commenting may resume the existing follower, never open another session',
  )
  assert.equal(issue.state, 'in_progress', 'the workflow state is untouched')
})

test('an idle task with pending inbox is kicked once without a duplicate dispatch', async () => {
  const main = fakeAgent(MAIN)
  const { api, agents } = await boot({ agents: new Map([[MAIN, main]]), config: { reliveCooldownMs: 0 } })
  const result = await api.dispatchTask({ prompt: 'pending work', mode: 'fresh', bySessionId: MAIN })
  const agent = agents.get(result.sessionId)
  const original = agent.received[0]
  const kicks = []
  agent.inbox = { nextTurn: [original], nextStep: [] }
  agent.steer = message => kicks.push(message)
  const task = api.getTask(result.taskId)
  // Exercise recovery of an already-verified local binding, not the ownership
  // verification/creation path (which is tested separately).
  api.runtime.store.put('tasks', result.taskId, { task: { ...task, sessionOrigin: `${userInfo().username}@${hostname()}#DSH`, updatedAt: Date.now() - 120000 }, localOnly: true })
  await api.runtime.store.flush()
  await api.pumpNow()
  assert.equal(kicks.length, 1)
  assert.equal(agent.received.length, 1)
  const mark = api.runtime.store.get('meta', `relive-task:${result.taskId}`).value
  api.runtime.store.put('meta', `relive-task:${result.taskId}`, { value: { ...mark, at: 0 } })
  await api.runtime.store.flush()
  await api.pumpNow()
  assert.equal(kicks.length, 1, 'uncertain pending kick is not repeated')
  assert.match(api.runtime.status.lastTaskRecovery.error, /人工处理/)
})

test('quiet hours do not consume task recovery attempts', async () => {
  const hour = new Date().getHours()
  const pad = n => String(n).padStart(2, '0')
  const main = fakeAgent(MAIN)
  const { api } = await boot({ agents: new Map([[MAIN, main]]), config: { reliveCooldownMs: 0, quietHours: [`${pad(hour)}:00-${pad((hour + 1) % 24)}:00`] } })
  const result = await api.dispatchTask({ prompt: 'quiet work', mode: 'reuse', sessionId: MAIN, bySessionId: 'other' })
  const task = api.getTask(result.taskId)
  // Exercise recovery of an already-verified local binding, not the ownership
  // verification/creation path (which is tested separately).
  api.runtime.store.put('tasks', result.taskId, { task: { ...task, sessionOrigin: `${userInfo().username}@${hostname()}#DSH`, updatedAt: Date.now() - 120000 }, localOnly: true })
  await api.runtime.store.flush()
  await api.pumpNow()
  const mark = api.runtime.store.get('meta', `relive-task:${result.taskId}`).value
  assert.equal(mark.attempts, 0)
  assert.equal(main.received.length, 0)
  assert.ok(api.listDecisions({ includeSuppressed: true }).some(row => row.type === 'task.recovery' && row.suppressed === 'quiet_hours'))
})

test('a failed durable task binding never creates a fresh session', async () => {
  const storage = memoryStorageDomain()
  const created = []
  const { api, dispose } = await boot({ storage, createHook: options => created.push(options) })
  const log = storage.backing.get(WORKBENCH_DOMAIN.name).get('log')
  log.put = async () => { throw new Error('disk full') }
  await assert.rejects(() => api.dispatchTask({ prompt: 'must not run', mode: 'fresh' }), /cannot persist local event: Error: disk full/)
  await api.pumpNow()
  assert.equal(created.length, 0)
  await assert.rejects(dispose(), /cannot flush before project owner release: Error: disk full/)
})

test('a running task is not interrupted or charged a recovery attempt', async () => {
  const main = fakeAgent(MAIN)
  const { api, agents } = await boot({ agents: new Map([[MAIN, main]]), config: { reliveCooldownMs: 0 } })
  const result = await api.dispatchTask({ prompt: 'still working', mode: 'fresh', bySessionId: MAIN })
  const agent = agents.get(result.sessionId)
  agent.status = 'running'
  const task = api.getTask(result.taskId)
  // Exercise recovery of an already-verified local binding, not the ownership
  // verification/creation path (which is tested separately).
  api.runtime.store.put('tasks', result.taskId, { task: { ...task, sessionOrigin: `${userInfo().username}@${hostname()}#DSH`, updatedAt: Date.now() - 120000 }, localOnly: true })
  await api.runtime.store.flush()
  await api.pumpNow()
  assert.equal(agent.received.length, 1)
  assert.equal(api.runtime.store.get('meta', `relive-task:${result.taskId}`), undefined)
})

test('a task recovery counts each delivered attempt once and keeps the original session', async () => {
  const main = fakeAgent(MAIN)
  const { api, agents } = await boot({ agents: new Map([[MAIN, main]]), config: { reliveCooldownMs: 0 } })
  const result = await api.dispatchTask({ prompt: 'unfinished', mode: 'fresh', bySessionId: MAIN })
  const task = api.getTask(result.taskId)
  // Exercise recovery of an already-verified local binding, not the ownership
  // verification/creation path (which is tested separately).
  api.runtime.store.put('tasks', result.taskId, { task: { ...task, sessionOrigin: `${userInfo().username}@${hostname()}#DSH`, updatedAt: Date.now() - 120000 }, localOnly: true })
  await api.runtime.store.flush()
  await api.pumpNow()
  const mark = api.runtime.store.get('meta', `relive-task:${result.taskId}`).value
  assert.equal(mark.attempts, 1)
  assert.equal(api.getTask(result.taskId).sessionId, result.sessionId)
  assert.equal(agents.get(result.sessionId).received.length, 2)
  await api.pumpNow()
  assert.equal(api.runtime.store.get('meta', `relive-task:${result.taskId}`).value.attempts, 1)
})

test('editing the text from the panel is a metadata write, not a wake', async () => {
  const plugin = await boot({ config: { cwd: fixture().root } })
  const issue = await plugin.api.createIssue({ title: 'before', body: 'first draft' })
  const agentsBefore = plugin.api.agents().map(agent => agent.sessionId)

  const updated = await plugin.api.updateIssue({ issueId: issue.id, title: '', body: 'second draft' })
  assert.equal(updated.body, 'second draft')
  assert.equal(updated.title, 'before', 'an empty title keeps the current one')
  assert.equal(updated.state, plugin.api.getIssue(issue.id).state)
  assert.deepEqual(plugin.api.agents().map(agent => agent.sessionId), agentsBefore, 'an edit never opens a session')

  // The edit is on the record as an event, and its wake decision says "nobody".
  const decision = plugin.api.listDecisions({ includeSuppressed: true }).find(row => row.type === 'issue.updated')
  assert.ok(decision !== undefined, 'the edit is auditable')
  assert.equal(decision.mode, 'none')

  await assert.rejects(() => plugin.api.updateIssue({ issueId: 'ghost', title: '', body: 'x' }), /no such issue/)
})
