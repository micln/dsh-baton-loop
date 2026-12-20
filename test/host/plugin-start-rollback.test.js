import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, MAIN, fakeAgent, fakeWorkspaceRegistry, fixture } from '../helpers/plugin-fixture.js'
import { projectWriteAmbiguous } from '../../src/runtime/queue.js'

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

function events(api) {
  return api.runtime.store.entries('log')
    .flatMap(([, entry]) => (entry?.event ? [entry.event] : []))
}

test('a role policy failure rolls back the created session before each retry and only keeps the successful one', async t => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const project = join(fixture().root, 'rollback-role')
  const workspaces = fakeWorkspaceRegistry(project)
  const created = []
  let failRestrict = true
  const { api, agents } = await boot({
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    workspaces: [{ id: 'rollback-role', path: project, title: 'rollback-role' }],
    workspaceRegistry: workspaces.registry,
    config: {
      autoAssignRole: null,
      reliveSweepMs: 0,
      agentLoadDefault: 1,
      startCooldownMs: 30_000,
      startCooldownMaxMs: 300_000,
      startRetryLimit: 3,
    },
    createHook: options => created.push(options.sessionId),
    restrictHook: () => {
      if (failRestrict) throw new Error('simulated tool restriction failure')
    },
  })
  await api.saveRole({ id: 'dev', name: 'Dev', prompt: '你是开发机器人', allow: ['bash'], load: 1 })
  const issueId = 'issue-start-role-rollback'
  const emit = (type, payload) => api.emit({
    source: 'workbench',
    type,
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, by: 'human', bySessionId: 'human', cwd: project, ...payload },
  })
  await emit('issue.created', { title: 'role fails after create', body: '' })
  await emit('issue.assigned', { assignee: 'dev' })
  clock += 1_000
  await api.pumpNow()

  assert.equal(created.length, 1, 'one create per pump')
  assert.equal(api.getIssue(issueId).state, 'ready', 'a failed start leaves the requirement queued')
  assert.equal(api.getIssue(issueId).leadSessionId, null)
  assert.equal(agents.has(created[0]), false, 'the created session is disposed')
  assert.deepEqual([...agents.keys()], [MAIN])
  assert.equal(api.runtime.ownedAgents.size, 0, 'no owned handle is left behind')
  assert.equal(api.runtime.roleApplies.size, 0, 'the role policy entry is removed')
  assert.equal(api.roleOf(created[0]), null, 'the role binding is removed')
  assert.deepEqual(workspaces.workspace.sessionIds, [], 'the workspace membership is detached')
  assert.deepEqual(workspaces.detached, workspaces.attached, 'every attach was rolled back')
  assert.match(api.runtime.store.get('meta', `start:${issueId}`)?.value.error, /role bound but policy application failed/)
  assert.match(api.runtime.status.lastStartError.error, /role bound but policy application failed/)
  const listed = api.listIssues({ limit: 10 }).find(issue => issue.id === issueId)
  assert.equal(listed.start?.error, api.runtime.status.lastStartError.error)

  // The retry budget still backs off and eventually blocks.
  clock += 31_000
  await api.pumpNow()
  assert.equal(created.length, 2)
  assert.equal(agents.has(created[1]), false)
  assert.equal(api.runtime.store.get('meta', `start:${issueId}`)?.value.attempts, 2)
  assert.equal(api.runtime.store.get('meta', `start:${issueId}`)?.value.nextStartAt - clock, 60_000)

  clock += 61_000
  await api.pumpNow()
  assert.equal(created.length, 3)
  const stopped = api.getIssue(issueId)
  assert.equal(stopped.state, 'blocked')
  assert.match(stopped.blockedReason, /启动会话连续失败 3 次/)
  assert.match(stopped.blockedReason, /role bound but policy application failed/)
  assert.deepEqual([...agents.keys()], [MAIN], 'no failed attempt leaves a live session')
  assert.equal(api.runtime.ownedAgents.size, 0)
  assert.deepEqual(workspaces.workspace.sessionIds, [])

  // Time passing while blocked does not create more sessions.
  clock += 600_000
  await api.pumpNow()
  assert.equal(created.length, 3)

  // Fix the policy, unblock, and start normally: only the successful session stays.
  failRestrict = false
  await api.unblockIssue(issueId, 'policy fixed', 'human')
  clock += 1_000
  await api.pumpNow()
  const started = api.getIssue(issueId)
  const lead = started.leadSessionId
  assert.equal(started.state, 'in_progress')
  assert.equal(created.length, 4)
  assert.equal(lead, created[3], 'the successful attempt owns the requirement')
  assert.equal(agents.has(lead), true)
  assert.equal(api.runtime.ownedAgents.size, 1)
  assert.equal(api.roleOf(lead), 'dev')
  assert.deepEqual(workspaces.workspace.sessionIds, [lead], 'only the successful session stays attached')
  const text = agents.get(lead).received.map(message => message.content[0].text).join('\n')
  assert.match(text, /你是开发机器人/, 'the role prompt is still injected into the wake')
  assert.match(text, /需求已分配给你/)
  assert.equal(api.runtime.store.get('meta', `start:${issueId}`), undefined, 'success clears the retry marker')

  // The successful session is tracked by retirement like any other start.
  await api.closeIssue(issueId, 'done elsewhere', 'human')
  await waitFor(() => api.status().lastRetire?.sessionId === lead, 'retirement')
  assert.equal(agents.has(lead), false)
})

test('an issue that changes while the session is opening rolls that session back', async t => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const project = join(fixture().root, 'rollback-conflict')
  const workspaces = fakeWorkspaceRegistry(project)
  const created = []
  const issueId = 'issue-start-conflict'
  let conflict = true
  const { api, agents } = await boot({
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    workspaces: [{ id: 'rollback-conflict', path: project, title: 'rollback-conflict' }],
    workspaceRegistry: workspaces.registry,
    config: {
      autoAssignRole: null,
      reliveSweepMs: 0,
      agentLoadDefault: 1,
      startCooldownMs: 30_000,
      startCooldownMaxMs: 300_000,
      startRetryLimit: 3,
    },
    createHook: options => {
      created.push(options.sessionId)
      if (!conflict) return
      conflict = false
      // Another writer changes the requirement while the session is being created.
      const file = join(project, '.baton', 'issues', `${issueId}.json`)
      const doc = JSON.parse(readFileSync(file, 'utf8'))
      doc.record.state = 'blocked'
      writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`)
    },
  })
  const emit = (type, payload) => api.emit({
    source: 'workbench',
    type,
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, by: 'human', bySessionId: 'human', cwd: project, ...payload },
  })
  await emit('issue.created', { title: 'changed while starting', body: '' })
  await emit('issue.assigned', { assignee: 'dev' })
  clock += 1_000
  await api.pumpNow()

  assert.equal(created.length, 1)
  assert.equal(agents.has(created[0]), false, 'the session for the stale start is disposed')
  assert.deepEqual([...agents.keys()], [MAIN])
  assert.equal(api.runtime.ownedAgents.size, 0)
  assert.deepEqual(workspaces.workspace.sessionIds, [])
  assert.deepEqual(workspaces.detached, workspaces.attached)
  assert.equal(events(api).some(event => event.type === 'issue.started'), false, 'no stale start event is written')
  assert.equal(api.getIssue(issueId).state, 'blocked', 'the concurrent writer changed the requirement')
  assert.equal(api.getIssue(issueId).leadSessionId, null)
  assert.equal(api.runtime.store.get('meta', `start:${issueId}`)?.value.attempts, 1)
  assert.match(api.runtime.status.lastStartError.error, /issue changed before starting/)
  assert.equal(api.runtime.store.get('meta', `start:${issueId}`)?.value.nextStartAt - clock, 30_000)
})

test('a quarantined project write keeps the created session and stops automatic retries', async t => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const projectDir = join(fixture().root, 'rollback-quarantine')
  const workspaces = fakeWorkspaceRegistry(projectDir)
  const created = []
  const issueId = 'issue-start-quarantine'
  const { api, agents } = await boot({
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    workspaces: [{ id: 'rollback-quarantine', path: projectDir, title: 'rollback-quarantine' }],
    workspaceRegistry: workspaces.registry,
    config: {
      autoAssignRole: null,
      reliveSweepMs: 0,
      agentLoadDefault: 1,
      startCooldownMs: 30_000,
      startCooldownMaxMs: 300_000,
      startRetryLimit: 3,
    },
    createHook: options => created.push(options.sessionId),
  })
  const emit = (type, payload) => api.emit({
    source: 'workbench',
    type,
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, by: 'human', bySessionId: 'human', cwd: projectDir, ...payload },
  })
  await emit('issue.created', { title: 'partial project write', body: '' })
  await emit('issue.assigned', { assignee: 'dev' })
  clock += 1_000
  const project = api.runtime.projects.get(projectDir)
  assert.ok(project && !project.error)
  const write = project.files.write.bind(project.files)
  let failWrite = true
  project.files.write = (kind, id, value) => {
    if (failWrite) {
      failWrite = false
      throw new Error('simulated disk failure')
    }
    return write(kind, id, value)
  }
  await api.pumpNow()

  assert.equal(created.length, 1)
  const worker = created[0]
  assert.equal(agents.has(worker), true, 'the session is kept while the project needs inspection')
  assert.equal(api.runtime.ownedAgents.size, 1)
  assert.ok(workspaces.workspace.sessionIds.includes(worker), 'the kept session stays in its workspace')
  assert.equal(api.runtime.status.lastProjectError !== undefined, true)
  assert.match(project.error, /project write failed at event; earlier files may have committed/)
  assert.match(api.runtime.status.lastStartError.error, /project write failed at event/)
  assert.equal(api.runtime.status.lastStartError.gaveUp, true, 'ambiguous writes are not retried on a timer')
  const meta = api.runtime.store.get('meta', `start:${issueId}`)?.value
  assert.equal(meta.gaveUp, true)
  assert.equal(meta.nextStartAt, 0)
  assert.match(meta.reason, /状态不明确，需人工检查/)
  assert.equal(api.getIssue(issueId).state, 'ready')

  // While the project is quarantined no second session is created.
  clock += 600_000
  await api.pumpNow()
  assert.equal(created.length, 1)

  // Repair the project (remove the intent the failed write left behind). The
  // next refresh clears the quarantine by itself; the requirement stops for a
  // human instead of creating a second session.
  rmSync(join(projectDir, '.baton', 'intent.json'), { force: true })
  project.files.write = write
  await api.pumpNow()

  assert.equal(project.error, undefined, 'a clean project no longer stays quarantined')
  assert.equal(api.runtime.store.get('meta', `projectWrite-${createHash('sha256').update(project.workspace.path).digest('hex')}`), undefined,
    'the local write intent was cleared after the operator repair')
  const stopped = api.getIssue(issueId)
  assert.equal(stopped.state, 'blocked')
  assert.match(stopped.blockedReason, /状态不明确，需人工检查/)
  assert.equal(created.length, 1, 'no replacement session was created')
  assert.equal(agents.has(worker), true, 'the uncertain session is not deleted')
  assert.equal(api.runtime.ownedAgents.size, 1)
  assert.equal(events(api).some(event => event.type === 'issue.started'), false)
})

test('ambiguous project write detection trusts the stable code and falls back to the legacy message', () => {
  assert.equal(projectWriteAmbiguous(Object.assign(new Error('changed wording'), { code: 'project_write_ambiguous' })), true)
  assert.equal(
    projectWriteAmbiguous(new Error('project write failed at event; earlier files may have committed; inspect and repair before resuming: boom')),
    true,
    'older errors without a code still count',
  )
  assert.equal(projectWriteAmbiguous(new Error('project write failed at event')), false)
  assert.equal(projectWriteAmbiguous(new Error('other')), false)
  assert.equal(projectWriteAmbiguous(undefined), false)
})

test('emit marks a project write failure with a stable code and keeps its cause', async () => {
  const projectDir = join(fixture().root, 'emit-code')
  const { api } = await boot({
    workspaces: [{ id: 'emit-code', path: projectDir, title: 'emit-code' }],
    workspaceRegistry: fakeWorkspaceRegistry(projectDir).registry,
  })
  const issueId = 'issue-emit-code'
  const emit = (type, payload) => api.emit({
    source: 'workbench',
    type,
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, by: 'human', bySessionId: 'human', cwd: projectDir, ...payload },
  })
  await emit('issue.created', { title: 'emit code', body: '' })
  const project = api.runtime.projects.get(projectDir)
  assert.ok(project && !project.error)
  const write = project.files.write.bind(project.files)
  project.files.write = () => { throw new Error('simulated disk failure') }
  await assert.rejects(
    () => emit('issue.assigned', { assignee: 'steward' }),
    error => {
      assert.equal(error.code, 'project_write_ambiguous')
      assert.match(error.message, /^project write failed at event; earlier files may have committed/)
      assert.equal(error.cause?.message, 'simulated disk failure')
      return true
    },
  )
  assert.match(project.error, /project write failed at event/)
  project.files.write = write
  rmSync(join(projectDir, '.baton', 'intent.json'), { force: true })
})
