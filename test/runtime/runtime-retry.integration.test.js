import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { apply, normalizeConfig } from '../../src/index.js'
import { emptyIssue, emptyTask } from '../../src/domain/issue.js'

function fixture(t, config = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-runtime-retry-')))
  const project = join(root, 'project')
  mkdirSync(project)
  const issueDir = join(project, '.baton', 'issues')
  const taskDir = join(project, '.baton', 'tasks')
  mkdirSync(issueDir, { recursive: true })
  mkdirSync(taskDir, { recursive: true })
  const tables = new Map()
  const storageDomain = { async open(spec) {
    for (const name of Object.keys(spec.tables)) {
      const rows = new Map()
      tables.set(name, {
        get: key => rows.get(key), entries: () => rows.entries(),
        async put(key, value) { await onPut?.(name, key, value); rows.set(key, value) },
        async delete(key) { return rows.delete(key) },
      })
    }
    return { table: name => tables.get(name), async close() {} }
  } }
  const agents = new Map()
  const created = []
  const disposers = []
  let onGet, onPut
  function agent(id, followup) {
    const value = {
      id, status: 'running', received: [], session: { id, header: { cwd: project }, messages: [] },
      ctx: { tools: { restrict: () => () => {} } },
      followup(message) { if (followup) followup(message); this.received.push(message) },
      async whenIdle() {},
    }
    agents.set(id, value)
    return value
  }
  const ctx = {
    storageDomain,
    agents: {
      get(id) { onGet?.(id); return agents.get(id) },
      list: () => [...agents.values()],
      async create({ sessionId }) { created.push(sessionId); return { agent: agent(sessionId) } },
      async resume() { throw new Error('unexpected resume') },
    },
    sessions: { async flush() { return true } },
    tools: { register() {}, restrict: () => () => {} },
    effect: fn => { disposers.push(fn()) }, provide() {}, set() {}, async plugin() {}, on() {}, inject() {},
    logger: { error() {}, info() {}, warn() {} },
    get(name) {
      if (name === 'agentPresets') return { async list() { return [] }, async select() {}, async mount() {} }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test' }) }
      return undefined
    },
  }
  const instance = apply(ctx, normalizeConfig({
    cwd: project, domainLockPath: join(root, 'domain.lock'), autoAssignRole: null,
    reliveSweepMs: 0, workspaceReconcileDelayMs: 60000, ...config,
  }), { storageDomain: ctx.storageDomain })
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose?.()
    // Only remove the fresh, test-owned mkdtemp root.
    rmSync(root, { recursive: true, force: true })
  })
  const file = id => join(issueDir, `${id}.json`)
  function writeIssue(issue) { writeFileSync(file(issue.id), JSON.stringify({ version: 1, record: issue })) }
  function editIssue(id, change) {
    const doc = JSON.parse(readFileSync(file(id), 'utf8'))
    Object.assign(doc.record, change)
    writeFileSync(file(id), JSON.stringify(doc))
  }
  function writeTask(task) { writeFileSync(join(taskDir, `${task.id}.json`), JSON.stringify({ version: 1, record: task })) }
  function removeTask(id) { unlinkSync(join(taskDir, `${id}.json`)) }
  return { instance, agent, created, writeIssue, editIssue, writeTask, removeTask, setOnGet(fn) { onGet = fn }, setOnPut(fn) { onPut = fn } }
}

async function boot(f) {
  for (let i = 0; i < 500 && !f.instance.runtime.status.ready && !f.instance.runtime.status.bootError; i++) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal(f.instance.runtime.status.ready, true, f.instance.runtime.status.bootError)
  await f.instance.api.pumpNow({ promote: false })
}

function issue(id, fields = {}) {
  return { ...emptyIssue(id, { title: id, ts: 1 }), ...fields }
}

// Inject a local queue entry as if it was persisted before the process stopped.
// The project snapshot remains authoritative and can be edited independently.
function queue(f, type, subject, payload) {
  const result = f.instance.runtime.bus.append({ source: 'workbench', partition: 'test', type, subject, payload })
  assert.deepEqual(result.errors, [])
  return result.event
}

test('failed dispatch waits for retryDelayMs without skipping events or starting queued work', async t => {
  const retryDelayMs = 1000
  const f = fixture(t, { retryDelayMs })
  const failing = f.agent('failing', () => { throw new Error('injected followup failure') })
  const later = f.agent('later')
  await boot(f)
  f.writeIssue(issue('ready', { state: 'ready', assignee: 'steward' }))
  const first = queue(f, 'external.received', { kind: 'external', id: 'first' }, { wake: { mode: 'reuse', sessionId: failing.id } })
  queue(f, 'external.received', { kind: 'external', id: 'later' }, { wake: { mode: 'reuse', sessionId: later.id } })
  const { api, runtime } = f.instance
  assert.equal(await runtime.store.flush(), true)

  await api.pumpNow()
  for (let i = 0; i < 3; i++) await api.pumpNow()
  assert.equal(runtime.store.get('dead', `dispatch-${first.seq}`)?.attempts, 1, 'immediate pumpNow must not retry')
  assert.equal(runtime.bus.cursorOf('dispatch'), 0, 'dispatch must not advance past the failure')
  assert.equal(later.received.length, 0, 'later events must not cross the blocked event')
  assert.equal(f.created.length, 0, 'blocked dispatch must not start new work')
  assert.equal(api.getIssue('ready')?.state, 'ready')

  await new Promise(resolve => setTimeout(resolve, retryDelayMs + 250))
  assert.equal(runtime.store.get('dead', `dispatch-${first.seq}`)?.attempts, 2, 'timer must retry after the delay')
  assert.equal(runtime.bus.cursorOf('dispatch'), 0)
  assert.equal(later.received.length, 0)
  assert.equal(f.created.length, 0)
})

test('queued issue.started wakes only its still-current lead', async t => {
  for (const scenario of ['unchanged', 'closed', 'changed lead', 'closed during wake', 'changed lead during wake', 'other origin', 'missing origin', 'other origin during wake', 'missing origin during wake']) {
    await t.test(scenario, async t => {
      const f = fixture(t)
      const old = f.agent('old-lead')
      const replacement = f.agent('new-lead')
      await boot(f)
      f.writeIssue(issue('i1', {
        state: 'in_progress', assignee: 'steward', leadSessionId: old.id,
        sessionOrigin: `${userInfo().username}@${hostname()}#DSH`,
      }))
      assert.equal(f.instance.api.getIssue('i1')?.leadSessionId, old.id)
      const event = queue(f, 'issue.started', { kind: 'issue', id: 'i1' }, {
        issueId: 'i1', sessionId: old.id, wake: { mode: 'reuse', sessionId: old.id },
      })
      assert.equal(await f.instance.runtime.store.flush(), true)
      const change = scenario.startsWith('closed') ? { state: 'closed' }
        : scenario.startsWith('other origin') ? { sessionOrigin: ['another-user', 'another-host#DSH'].join('@') }
          : scenario.startsWith('missing origin') ? { sessionOrigin: null }
            : { leadSessionId: replacement.id }
      if (scenario.endsWith('during wake')) {
        f.setOnGet(id => { if (id === old.id) { f.setOnGet(undefined); f.editIssue('i1', change) } })
      } else if (scenario !== 'unchanged') f.editIssue('i1', change)
      await f.instance.api.pumpNow({ promote: false })
      assert.equal(old.received.length, scenario === 'unchanged' ? 1 : 0, 'must not wake an obsolete target')
      assert.equal(replacement.received.length, 0, 'must not redirect an old explicit wake')
      if (scenario === 'unchanged') {
        assert.equal(f.instance.runtime.status.lastWake?.eventId, event.id)
        await f.instance.api.pumpNow({ promote: false })
        assert.equal(old.received.length, 1, 'valid event must not wake twice')
      }
    })
  }
})

test('pending task dispatch does not start or wake after external task deletion', async t => {
  for (const mode of ['fresh', 'reuse']) {
    for (const deleted of [false, true]) {
      await t.test(`${mode}: ${deleted ? 'deleted' : 'unchanged'}`, async t => {
        const f = fixture(t)
        const target = f.agent('task-target')
        await boot(f)
        f.writeIssue(issue('i1', { state: 'in_progress', tasks: ['t1'] }))
        f.writeTask(emptyTask('t1', { issueId: 'i1', mode, sessionId: target.id, prompt: 'work', ts: 1 }))
        assert.equal(f.instance.api.getIssue('i1')?.tasks[0], 't1')
        assert.equal(f.instance.api.getTask('t1')?.state, 'queued')
        queue(f, 'task.dispatched', { kind: 'task', id: 't1' }, {
          issueId: 'i1', taskId: 't1', mode, prompt: 'work', sessionId: target.id,
          wake: mode === 'fresh' ? { mode: 'fresh', preset: 'standard' } : { mode: 'reuse', sessionId: target.id },
        })
        assert.equal(await f.instance.runtime.store.flush(), true)
        if (deleted) { f.removeTask('t1'); f.editIssue('i1', { tasks: [] }) }
        await f.instance.api.pumpNow({ promote: false })
        assert.equal(f.created.length, !deleted && mode === 'fresh' ? 1 : 0, 'removed task must not create a session')
        assert.equal(target.received.length, !deleted && mode === 'reuse' ? 1 : 0, 'removed task must not wake its old target')
        if (deleted) assert.equal(f.instance.api.getTask('t1'), undefined)
      })
    }
  }
})

test('an issue returned to the pool can be automatically assigned to the same role again', async t => {
  const f = fixture(t, { autoAssignRole: 'steward' })
  await boot(f)
  // Occupy the default role's full capacity to test assignment without creating sessions.
  for (let i = 0; i < 3; i++) f.writeIssue(issue(`busy-${i}`, { state: 'in_progress', assignee: 'steward' }))
  f.writeIssue(issue('i1'))
  await f.instance.api.pumpNow()
  assert.equal(f.instance.api.getIssue('i1')?.state, 'ready')
  assert.equal(f.instance.api.getIssue('i1')?.assignee, 'steward')
  assert.equal(f.created.length, 0)

  // Simulate external synchronization returning the same issue to the pool.
  f.editIssue('i1', { state: 'pool', assignee: null })
  await f.instance.api.pumpNow()
  assert.equal(f.instance.api.getIssue('i1')?.state, 'ready', 'second assignment must not be deduplicated')
  assert.equal(f.instance.api.getIssue('i1')?.assignee, 'steward')
  assert.equal(f.created.length, 0)
  const assignments = f.instance.runtime.bus.since(0, 100).filter(event => event.type === 'issue.assigned' && event.subject?.id === 'i1')
  assert.equal(assignments.length, 2)
  assert.notEqual(assignments[0].dedupeKey, assignments[1].dedupeKey)
})

test('automatic assignment does not overwrite external changes made after queue enumeration', async t => {
  for (const scenario of ['unchanged', 'autoAssign disabled', 'new assignee']) {
    await t.test(scenario, async t => {
      const f = fixture(t, { autoAssignRole: 'steward' })
      await boot(f)
      f.writeIssue(issue('a-first'))
      f.writeIssue(issue('b-second'))
      let reached
      const blocked = new Promise(resolve => { reached = resolve })
      let release
      const resume = new Promise(resolve => { release = resolve })
      f.setOnPut(async (table, key, value) => {
        if (table === 'meta' && value?.value?.kind === 'projectWrite' && value.value.subject?.id === 'a-first') {
          f.setOnPut(undefined)
          reached()
          await resume
        }
      })
      const pumping = f.instance.api.pumpNow()
      let timeout
      try {
        await Promise.race([blocked, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('assignment did not start')), 2000) })])
        if (scenario === 'autoAssign disabled') f.editIssue('b-second', { autoAssign: false })
        if (scenario === 'new assignee') f.editIssue('b-second', { assignee: 'external' })
      } finally { clearTimeout(timeout); release() }
      await pumping
      const second = f.instance.api.getIssue('b-second')
      if (scenario === 'unchanged') assert.equal(second?.assignee, 'steward', 'eligible issue should still be assigned')
      if (scenario === 'autoAssign disabled') {
        assert.equal(second?.autoAssign, false)
        assert.equal(second?.assignee, null, 'external opt-out must not be overridden')
      }
      if (scenario === 'new assignee') assert.equal(second?.assignee, 'external', 'external assignee must not be replaced')
    })
  }
})
