import assert from 'node:assert/strict'
import test from 'node:test'
import { client, memoryStorage } from '../helpers/wire-fixture.js'

test('refresh rejects stale project results and failure preserves selection', async () => {
  const { panel, refresh, reopenSelection } = client.core
  const storage = memoryStorage()
  globalThis.window.localStorage = storage
  const pending = []
  const roles = ['steward', 'developer', 'reviewer', 'tester'].map(id => ({ id }))
  const remote = {
    listIssues: (_limit, project) => new Promise((resolve, reject) => pending.push({ project, resolve, reject })),
    workspaces: async () => ({ items: [] }), workspaceOptions: async () => ({ items: [] }),
    agents: async () => ({ items: [] }), status: async () => ({}), roles: async () => ({ items: roles }),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    roleSave: async () => ({}), getIssue: async id => ({ issue: { id }, comments: [], decisions: [] }),
  }
  const t = value => value
  panel.set({ project: 'a', issueId: 'saved' })
  const first = refresh(remote, t)
  panel.set({ project: 'b' })
  const second = refresh(remote, t)
  pending[1].resolve({ items: [{ id: 'b' }] })
  assert.equal(await second, true)
  pending[0].resolve({ items: [{ id: 'a' }] })
  assert.equal(await first, false)
  assert.equal(panel.get().project, 'b')
  assert.deepEqual(panel.get().issues, [{ id: 'b' }])
  const failed = reopenSelection(remote, t)
  pending[2].reject(new Error('offline'))
  await failed
  assert.equal(panel.get().issueId, 'saved')
  assert.equal(client.core.readSelection(storage).issueId, 'saved')
  assert.match(panel.get().error, /offline/)
  const reopened = reopenSelection(remote, t)
  pending[3].resolve({ items: [] })
  await reopened
  assert.equal(panel.get().issueId, 'saved', 'a filtered or truncated list does not erase the selection')
  assert.equal(panel.get().issue.id, 'saved', 'detail loads independently of the visible list')
  const oldFailure = refresh(remote, t)
  const newer = refresh(remote, t)
  pending[5].resolve({ items: [{ id: 'new' }] })
  assert.equal(await newer, true)
  pending[4].reject(new Error('stale failure'))
  assert.equal(await oldFailure, false)
  assert.equal(panel.get().error, undefined, 'a stale failure cannot replace current state')
  panel.set({ issueId: 'old', project: 'b' })
  const update = client.core.refreshSelectedIssue(remote, t, 'old')
  panel.set({ issueId: 'new', project: 'c' })
  const switched = refresh(remote, t)
  pending[7].resolve({ items: [{ id: 'new' }] })
  await switched
  pending[6].resolve({ items: [{ id: 'old' }] })
  await update
  assert.equal(panel.get().issueId, 'new', 'an older operation cannot reclaim selection')
  assert.equal(panel.get().project, 'c', 'the newer project stays selected')
  assert.deepEqual(panel.get().issues, [{ id: 'new' }])
  delete globalThis.window.localStorage
})

test('creating an issue never reclaims a changed selection or project and respects refresh failures', async () => {
  const { panel, submitCompose, openIssue } = client.core
  const pendingCreates = []
  const pendingLists = []
  const opened = []
  const roles = ['steward', 'developer', 'reviewer', 'tester'].map(id => ({ id }))
  const remote = {
    createIssue: () => new Promise(resolve => pendingCreates.push(resolve)),
    listIssues: () => new Promise((resolve, reject) => pendingLists.push({ resolve, reject })),
    workspaces: async () => ({ items: [] }), workspaceOptions: async () => ({ items: [] }),
    agents: async () => ({ items: [] }), status: async () => ({}), roles: async () => ({ items: roles }),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }), roleSave: async () => ({}),
    getIssue: async id => { opened.push(id); return { issue: { id }, comments: [], decisions: [] } },
  }
  const t = value => value
  const form = { newTitle: 'new', newBody: '', newWorkspace: '', newAssignee: '', roles: [] }
  const create = () => submitCompose(remote, t, form, false)
  const created = () => ({ issue: { id: 'created' } })
  const startRefresh = async () => { await Promise.resolve(); await Promise.resolve() }

  panel.set({ project: 'p', issueId: 'a' })
  const duringCreate = create()
  await openIssue(remote, t, 'b')
  pendingCreates.shift()(created())
  await startRefresh()
  pendingLists.shift().resolve({ items: [] })
  await duringCreate
  assert.equal(panel.get().issueId, 'b')

  const duringRefresh = create()
  pendingCreates.shift()(created())
  await startRefresh()
  await openIssue(remote, t, 'a')
  await openIssue(remote, t, 'b')
  pendingLists.shift().resolve({ items: [] })
  await duringRefresh
  assert.equal(panel.get().issueId, 'b', 'A → B → A selection cannot reclaim the created issue')

  const switchedProject = create()
  pendingCreates.shift()(created())
  await startRefresh()
  panel.set({ project: 'other', issueId: null })
  panel.set({ project: 'p', issueId: 'b' })
  pendingLists.shift().resolve({ items: [] })
  await switchedProject
  assert.equal(panel.get().issueId, 'b', 'project changes cannot reclaim selection even after returning')

  const failed = create()
  pendingCreates.shift()(created())
  await startRefresh()
  pendingLists.shift().reject(new Error('offline'))
  await failed
  assert.equal(panel.get().issueId, 'b')
  assert.match(panel.get().error, /offline/)
  assert.equal(opened.includes('created'), false)

  const normal = create()
  pendingCreates.shift()(created())
  await startRefresh()
  pendingLists.shift().resolve({ items: [] })
  await normal
  assert.equal(panel.get().issueId, 'created', 'unchanged selection opens the newly created issue')
})

test('the compose picker maps its three choices onto assignee plus autoAssign', async () => {
  const { composeAssignment, NO_ASSIGNEE } = client.core
  assert.deepEqual(composeAssignment(''), { assignee: '', autoAssign: true })
  assert.deepEqual(composeAssignment(undefined), { assignee: '', autoAssign: true })
  assert.deepEqual(composeAssignment(NO_ASSIGNEE), { assignee: '', autoAssign: false })
  assert.deepEqual(composeAssignment('steward'), { assignee: 'steward', autoAssign: true })

  // The sentinel must reach the host as a concrete argument, not as an "assign
  // this role" string: the create call is what decides the requirement's fate.
  const calls = []
  const remote = {
    createIssue: async (...args) => { calls.push(args); return { ok: true, value: { issue: { id: 'created' } } } },
    listIssues: async () => ({ items: [] }), workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: [] }), agents: async () => ({ items: [] }),
    status: async () => ({}), roles: async () => ({ items: [] }), roleSave: async () => ({}),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    getIssue: async () => ({ issue: { id: 'created' }, comments: [], decisions: [] }),
  }
  const t = value => value
  client.core.panel.set({ project: '', issueId: null })
  await client.core.submitCompose(remote, t, { newTitle: 'parked', newBody: 'b', newWorkspace: '', newAssignee: NO_ASSIGNEE, roles: [] }, false)
  assert.deepEqual(calls[0], ['parked', 'b', '', '', false, ''])
  assert.equal(client.core.panel.get().notice, 'createdHeld')

  // A named role still travels as the assignee and never turns auto-assignment off.
  await client.core.submitCompose(remote, t, { newTitle: 'named', newBody: '', newWorkspace: '', newAssignee: 'steward', roles: [{ id: 'steward', name: 'Steward' }] }, false)
  assert.deepEqual(calls[1], ['named', '', '', 'steward', true, ''])
  assert.equal(client.core.panel.get().notice.replace('{role}', 'Steward'), 'createdAssigned')
})

test('the compose worktree checkbox follows the selected workspace and honours an explicit toggle', () => {
  const { composeWorktreeDefault, composeWorktreeChoice } = client.core
  const workspaceOptions = [
    { id: 'w1', path: '/a', worktreeMode: 'per-issue' },
    { id: 'w2', path: '/b', worktreeMode: 'off' },
    { id: 'w3', path: '/c' },
  ]
  assert.equal(composeWorktreeDefault({ workspaceOptions, newWorkspace: 'w1' }), true)
  assert.equal(composeWorktreeDefault({ workspaceOptions, newWorkspace: 'w2' }), false)
  assert.equal(composeWorktreeDefault({ workspaceOptions, newWorkspace: 'w3' }), undefined)
  assert.equal(composeWorktreeDefault({ workspaceOptions, newWorkspace: '' }), undefined)
  assert.equal(composeWorktreeChoice({ workspaceOptions, newWorkspace: 'w1' }), true)
  assert.equal(composeWorktreeChoice({ workspaceOptions, newWorkspace: 'w1', newWorktree: false }), false)
  assert.equal(composeWorktreeChoice({ workspaceOptions, newWorkspace: 'w2', newWorktree: true }), true)
  // An old host (no worktreeMode reported) has no choice to send: its setting decides.
  assert.equal(composeWorktreeChoice({ workspaceOptions: [], newWorkspace: '', newWorktree: true }), undefined)
  assert.equal(composeWorktreeChoice({ workspaceOptions: [workspaceOptions[2]], newWorkspace: 'w3', newWorktree: true }), undefined)
})

test('an explicit worktree choice travels as the seventh createIssue argument', async () => {
  const { panel, submitCompose } = client.core
  const calls = []
  const workspaceOptions = [
    { id: 'w1', path: '/a', worktreeMode: 'per-issue' },
    { id: 'w2', path: '/b', worktreeMode: 'off' },
  ]
  const remote = {
    createIssue: async (...args) => { calls.push(args); return { ok: true, value: { issue: { id: 'created' } } } },
    listIssues: async () => ({ items: [] }), workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: workspaceOptions }), agents: async () => ({ items: [] }),
    status: async () => ({}), roles: async () => ({ items: [] }), roleSave: async () => ({}),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    getIssue: async () => ({ issue: { id: 'created' }, comments: [], decisions: [] }),
  }
  const t = value => value
  const form = (overrides = {}) => ({
    newTitle: 'x', newBody: '', newWorkspace: 'w1', newAssignee: '', roles: [], workspaceOptions, ...overrides,
  })
  panel.set({ project: '', issueId: null, error: undefined, notice: undefined })
  await submitCompose(remote, t, form(), false)
  assert.deepEqual(calls[0], ['x', '', 'w1', '', true, '', true])
  await submitCompose(remote, t, form({ newWorktree: false }), false)
  assert.deepEqual(calls[1], ['x', '', 'w1', '', true, '', false], 'the explicit toggle beats the workspace default')
  await submitCompose(remote, t, form({ newWorkspace: 'w2' }), false)
  assert.deepEqual(calls[2], ['x', '', 'w2', '', true, '', false], 'following the default still sends the resolved boolean')
})

test('an old host without useWorktree degrades on the default and holds an explicit deviation', async () => {
  const { panel, submitCompose, staleWorktreeSignature } = client.core
  const refusal = new Error('gateway/arguments-invalid: typert gateway: workbench/createIssue: args fields do not match the descriptor: unexpected "useWorktree"')
  assert.equal(staleWorktreeSignature(refusal), true)
  assert.equal(staleWorktreeSignature(new Error('gateway/arguments-invalid: unexpected "criteria"')), false)
  assert.equal(staleWorktreeSignature(new Error('oops')), false)

  const workspaceOptions = [{ id: 'w1', path: '/a', worktreeMode: 'per-issue' }]
  const calls = []
  const old = {
    createIssue: async (...args) => {
      calls.push(args)
      if (args.length > 6) throw refusal
      return { ok: true, value: { issue: { id: 'created' } } }
    },
    listIssues: async () => ({ items: [] }), workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: workspaceOptions }), agents: async () => ({ items: [] }),
    status: async () => ({}), roles: async () => ({ items: [] }), roleSave: async () => ({}),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    getIssue: async () => ({ issue: { id: 'created' }, comments: [], decisions: [] }),
  }
  const t = value => value
  const form = (overrides = {}) => ({
    newTitle: 'x', newBody: '', newWorkspace: 'w1', newAssignee: '', roles: [], workspaceOptions, ...overrides,
  })
  panel.set({ project: '', issueId: null, error: undefined, notice: undefined })

  // Staying on the workspace default means the old host applies the same
  // project setting anyway, so retrying with six arguments is faithful.
  await submitCompose(old, t, form(), false)
  assert.deepEqual(calls[0], ['x', '', 'w1', '', true, '', true])
  assert.deepEqual(calls[1], ['x', '', 'w1', '', true, ''])
  assert.equal(panel.get().error, undefined)

  // Turning worktrees off against a per-issue default has no old spelling:
  // hold the drawer instead of silently creating a requirement on a new branch.
  calls.length = 0
  panel.set({ composing: true, error: undefined })
  await submitCompose(old, t, form({ newWorktree: false }), false)
  assert.equal(calls.length, 1, 'only the refused seven-argument call ran')
  assert.deepEqual(calls[0], ['x', '', 'w1', '', true, '', false])
  assert.equal(panel.get().error, 'composeHeldNeedsRestart')
  assert.equal(panel.get().busy, false)
  assert.equal(panel.get().composing, true, 'the held drawer stays open')
})

test('a client newer than the host still creates requirements', async () => {
  const { staleCreateSignature, NO_ASSIGNEE, panel } = client.core
  // The gateway's own wording, as the browser sees it: `callRpc` rethrows
  // `${code}: ${message}`.
  const refusal = new Error('gateway/arguments-invalid: typert gateway: workbench/createIssue: args fields do not match the descriptor: unexpected "autoAssign"')
  assert.equal(staleCreateSignature(refusal), true)
  assert.equal(staleCreateSignature(new Error('gateway/arguments-invalid: args must be a plain object')), false)
  assert.equal(staleCreateSignature(new Error('oops')), false)
  assert.equal(staleCreateSignature('autoAssign'), false)

  const calls = []
  // A host that started before `wire.js` grew the fifth argument refuses it.
  const old = {
    createIssue: async (...args) => {
      calls.push(args)
      if (args.length > 4) throw refusal
      return { ok: true, value: { issue: { id: 'created' } } }
    },
    listIssues: async () => ({ items: [] }), workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: [] }), agents: async () => ({ items: [] }),
    status: async () => ({}), roles: async () => ({ items: [] }), roleSave: async () => ({}),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    getIssue: async () => ({ issue: { id: 'created' }, comments: [], decisions: [] }),
  }
  const t = value => value
  panel.set({ project: '', issueId: null, error: undefined, notice: undefined })

  // Automatic assignment means the same thing on both builds, so the refused call
  // is repeated with the four-argument signature the old host declares.
  await client.core.submitCompose(old, t, { newTitle: 'automatic', newBody: '', newWorkspace: '', newAssignee: '', roles: [] }, false)
  assert.deepEqual(calls[0], ['automatic', '', '', '', true, ''])
  assert.deepEqual(calls[1], ['automatic', '', '', ''])
  assert.equal(panel.get().notice, 'createdNotice')
  assert.equal(panel.get().error, undefined)

  // A named role was never expressed through `autoAssign` either.
  await client.core.submitCompose(old, t, { newTitle: 'named', newBody: '', newWorkspace: '', newAssignee: 'steward', roles: [] }, false)
  assert.deepEqual(calls[3], ['named', '', '', 'steward'])
  assert.equal(panel.get().notice, 'createdAssigned')

  // "Keep it in the pool" has no four-argument spelling: refuse loudly instead of
  // quietly turning the human's choice into automatic assignment.
  assert.equal(client.core.composeAssignment(NO_ASSIGNEE).autoAssign, false)
  panel.set({ error: undefined })
  const before = calls.length
  await client.core.submitCompose(old, t, { newTitle: 'parked', newBody: '', newWorkspace: '', newAssignee: NO_ASSIGNEE, roles: [] }, false)
  assert.equal(calls.length, before + 1, 'only the refused five-argument call ran')
  assert.deepEqual(calls[before], ['parked', '', '', '', false, ''])
  assert.equal(panel.get().error, 'composeHeldNeedsRestart')
  assert.equal(panel.get().busy, false)
})

test('out-of-order issue details never replace the latest selection', async () => {
  const { panel, openIssue } = client.core
  const pending = []
  const remote = { getIssue: id => new Promise(resolve => pending.push({ id, resolve })) }
  const a = openIssue(remote, x => x, 'a')
  const b = openIssue(remote, x => x, 'b')
  pending[1].resolve({ issue: { id: 'b' }, comments: [], decisions: [] })
  await b
  pending[0].resolve({ issue: { id: 'a' }, comments: [], decisions: [] })
  await a
  assert.equal(panel.get().issueId, 'b')
  assert.equal(panel.get().issue.id, 'b')
})

test('row density is remembered across reloads', () => {
  const storage = memoryStorage()
  assert.equal(client.core.readDensity(storage), 'comfortable')
  client.core.persistDensity(storage, 'compact')
  assert.equal(client.core.readDensity(storage), 'compact')
  client.core.persistDensity(storage, 'comfortable')
  assert.equal(storage.getItem(client.core.DENSITY_KEY), null, 'the default is stored as nothing')
  assert.equal(client.core.readDensity(undefined), 'comfortable')
  assert.equal(client.core.readDensity(memoryStorage({ [client.core.DENSITY_KEY]: 'wide' })), 'comfortable')
})

test('routine wake decisions fold into one expandable timeline row, exceptions stay visible', () => {
  const decision = (seq, level, suppressed) => ({ kind: 'decision', key: 'd:' + seq + ':' + level, decision: { seq, level, suppressed } })
  const comment = { kind: 'comment', key: 'c:1', comment: { id: '1' } }
  const grouped = client.core.groupActivity([
    decision(1, 'L2'), decision(2, 'L2'), comment,
    decision(3, 'L1'), decision(4, 'L2', true), decision(5, 'L2'), decision(6, 'L3'), decision(7, 'L2', 'budget'),
  ])
  assert.deepEqual(grouped.map(item => item.kind), ['group', 'comment', 'group', 'decision', 'group', 'decision'])
  assert.deepEqual(grouped[0].items.map(item => item.decision.seq), [1, 2], 'consecutive routine wakes become one row')
  assert.equal(grouped[2].items.length, 1, 'a single routine wake folds too')
  assert.deepEqual(grouped[4].items.map(item => item.decision.seq), [5, 6], 'adjacent routine wakes share one fold regardless of tier')
  assert.equal(grouped[3].decision.suppressed, true, 'a blocked gate result stays visible')
  assert.equal(grouped[5].decision.suppressed, 'budget', 'string gate results are exceptions too')
  assert.deepEqual(client.core.groupActivity([]), [])
  assert.deepEqual(client.core.groupActivity(undefined), [])
})

test('an old host without updateIssue is reported as "restart", not as a generic failure', () => {
  const { staleUpdateSignature } = client.core
  assert.equal(staleUpdateSignature(new Error('gateway/unknown-method: workbench: no method updateIssue')), true)
  assert.equal(staleUpdateSignature(new Error('remote.updateIssue is not a function')), true)
  assert.equal(staleUpdateSignature(new Error('gateway/arguments-invalid: updateIssue: args fields do not match the descriptor')), true)
  assert.equal(staleUpdateSignature(new Error('cannot persist project write')), false)
  assert.equal(staleUpdateSignature(new Error('no such issue: x')), false)
  assert.equal(staleUpdateSignature('updateIssue'), false)
})
