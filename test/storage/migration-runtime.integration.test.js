import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { apply, normalizeConfig } from '../../src/index.js'
import { normalizeEvent } from '../../src/domain/bus.js'
import { emptyIssue, foldTask } from '../../src/domain/issue.js'
import { applyMigration, planMigration } from '../../src/storage/migration.js'
import { ProjectFiles } from '../../src/storage/project-files.js'

// Offline migration is a POSIX-only, unpublished path (strict storage refuses Windows).
const test = process.platform === 'win32'
  ? (name, fn) => nodeTest(name, { skip: 'offline migration is POSIX-only' }, fn)
  : nodeTest

function put(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}
function row(source, table, key, record) {
  put(join(source, table, `${key}.json`), { version: 1, record })
}
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-migration-runtime-')))
  const source = join(root, 'source'), project = join(root, 'project'), domainLock = join(root, 'domain.lock')
  mkdirSync(source); mkdirSync(project)
  const first = normalizeEvent({ source: 'panel', partition: 'project', type: 'task.dispatched', subject: { kind: 'task', id: 't1' }, payload: { taskId: 't1', issueId: 'i1', mode: 'reuse', prompt: 'original', initiator: { sessionId: 'session-main' } }, correlationId: 'outside' }, { seq: 1, now: 100 }).event
  const done = normalizeEvent({ source: 'panel', partition: 'project', type: 'task.completed', subject: { kind: 'task', id: 't1' }, payload: { taskId: 't1', issueId: 'i1', summary: 'completed' }, causationId: first.id }, { seq: 2, now: 200 }).event
  const issue = { ...emptyIssue('i1', { title: 'Complete snapshot', body: 'Original body', workspacePath: project, mainSessionId: 'session-main', ts: 1 }), state: 'accepted', acceptedBy: 'human', acceptedAt: 150, comments: [{ id: 'comment1', actor: 'human', body: 'verified', ts: 140, seq: 1 }], tasks: ['t1'] }
  const task = foldTask(foldTask(undefined, first), done)
  row(source, 'issues', 'i1', { issue }); row(source, 'tasks', 't1', { task })
  row(source, 'log', '1', { event: first }); row(source, 'log', '2', { event: done })
  row(source, 'meta', 'seq', { value: 2 }); row(source, 'meta', 'settingsGlobal', { value: { maxDepth: 5 } })
  row(source, 'cursors', 'projection', { seq: 2 }); row(source, 'cursors', 'dispatch', { seq: 2 })
  put(join(project, '.agents', 'baton-loop.json'), { version: 1, settings: { agentLoadDefault: 4 } })
  const hosts = []
  t.after(async () => {
    for (const host of hosts.reverse()) await host.dispose()
    // The only recursively removed path is this test's freshly created mkdtemp root.
    rmSync(root, { recursive: true, force: true })
  })
  return { root, source, project, domainLock, issue, task, first, done, hosts }
}

// File-backed mock of the host per-record tables; migration and every boot use
// the same temporary source, including the same version-1 envelopes.
function fileStorage(source) {
  return { async open(spec) {
    const tables = new Map()
    for (const name of Object.keys(spec.tables)) {
      const dir = join(source, name)
      mkdirSync(dir, { recursive: true })
      const rows = new Map(readdirSync(dir).filter(file => file.endsWith('.json')).map(file => {
        const envelope = JSON.parse(readFileSync(join(dir, file), 'utf8'))
        assert.equal(envelope.version, 1)
        return [file.slice(0, -5), envelope.record]
      }))
      tables.set(name, {
        get: key => rows.get(key), entries: () => rows.entries(),
        async put(key, value) { row(source, name, key, value); rows.set(key, value) },
        async delete(key) {
          const had = rows.delete(key)
          if (existsSync(join(dir, `${key}.json`))) unlinkSync(join(dir, `${key}.json`))
          return had
        },
      })
    }
    return { table: name => tables.get(name), async close() {} }
  } }
}

const RETRY_DELAY_MS = 200

function host(f) {
  const disposers = []
  const agent = {
    id: 'session-main', status: 'idle', received: [], session: { id: 'session-main', header: { cwd: f.project }, messages: [] },
    ctx: { tools: { restrict: () => () => {} } },
    followup(message) { this.received.push(message); this.session.messages.push(message) },
    whenIdle: async () => {},
  }
  const ctx = {
    storageDomain: fileStorage(f.source),
    agents: { get: id => id === agent.id ? agent : undefined, list: () => [agent], async create() { throw new Error('unexpected agent creation') }, async resume() { throw new Error('unexpected agent resume') } },
    sessions: { async flush() { return true } },
    tools: { register() {}, restrict: () => () => {} },
    effect: fn => { disposers.push(fn()) }, provide() {}, set() {}, async plugin() {}, on() {},
    inject() {}, logger: { error() {}, info() {}, warn() {} },
    get(name) {
      if (name === 'agentPresets') return { async list() { return [] }, async select() {}, async mount() {} }
      return undefined
    },
  }
  const instance = apply(ctx, normalizeConfig({ cwd: f.project, domainLockPath: f.domainLock, autoAssignRole: null, reliveSweepMs: 0, retryDelayMs: RETRY_DELAY_MS, workspaceReconcileDelayMs: 60000 }), { storageDomain: ctx.storageDomain })
  const harness = { instance, agent, async dispose() { for (const dispose of disposers.splice(0).reverse()) await dispose?.() } }
  f.hosts.push(harness)
  return harness
}
async function waitBoot(instance) {
  for (let i = 0; i < 500 && instance.runtime.status.ready !== true && !instance.runtime.status.bootError; i++) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.ok(instance.runtime.status.ready || instance.runtime.status.bootError, 'runtime did not finish boot')
}
function plan(f) { return planMigration({ source: f.source, domainLock: f.domainLock, offline: true }) }
function migrate(p) { return applyMigration(p, { offline: true, inventoryComplete: true, approval: p.approval }) }

// Model a crash after a local event was persisted, before either subscription
// acknowledged it. This injects only into this fixture's temporary source.
async function pendingEvent(f, subject = { kind: 'issue', id: 'i1' }, runtime) {
  const { event, errors } = normalizeEvent({
    source: 'panel', partition: 'project',
    type: subject.kind === 'issue' ? 'issue.commented' : 'task.completed',
    subject,
    payload: { issueId: 'i1', ...(subject.kind === 'task' ? { taskId: 't1', notify: false } : {}), wake: { mode: 'reuse', sessionId: 'session-main' } },
  }, { seq: 3, now: 300 })
  assert.deepEqual(errors, [])
  if (runtime) {
    runtime.instance.runtime.store.put('log', event.id, { event })
    runtime.instance.runtime.store.put('meta', 'seq', { value: 3 })
    assert.equal(await runtime.instance.runtime.store.flush(), true)
  } else {
    row(f.source, 'log', event.id, { event })
    row(f.source, 'meta', 'seq', { value: 3 })
  }
  return event
}

async function assertQuarantined(runtime) {
  await runtime.instance.api.pumpNow({ promote: false })
  const { status, bus } = runtime.instance.runtime
  assert.ok(status.lastProjectError, 'must report project validation failure')
  assert.equal(runtime.agent.received.length, 0, 'invalid project must not wake')
  assert.equal(bus.cursorOf('dispatch'), 2, 'pending event must not be acknowledged')
  assert.deepEqual(runtime.instance.api.deadLetters(), [], 'unavailable state must not create a dead letter')
  assert.deepEqual(runtime.instance.api.listDecisions({ includeSuppressed: true }), [], 'must not dispatch an unverified event')
  await assert.rejects(runtime.instance.api.addComment({ issueId: 'i1', body: 'must not write', actor: 'human' }))
}

async function assertRecovered(runtime, pending) {
  // The quarantine installs a retry timer; do not force the pump past it.
  // Wait for automatic processing, with a bounded timeout for a missing retry.
  const deadline = Date.now() + 3000
  while (runtime.instance.runtime.bus.cursorOf('dispatch') !== 3 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(runtime.instance.runtime.bus.cursorOf('dispatch'), 3, 'automatic retry did not complete after repair')
  await runtime.instance.api.pumpNow({ promote: false })
  assert.equal(runtime.instance.runtime.bus.cursorOf('projection'), 3)
  assert.equal(runtime.agent.received.length, 1, runtime.instance.runtime.status.lastError)
  assert.equal(runtime.instance.runtime.status.lastWake?.eventId, pending.id)
  assert.equal(runtime.instance.api.getIssue('i1')?.state, 'accepted')
  await runtime.instance.api.pumpNow({ promote: false })
  assert.equal(runtime.agent.received.length, 1, 'repeated pump must not duplicate wake')
}

test('complete legacy snapshot migrates and restart loads it without replay; next local event works', async t => {
  const f = fixture(t)
  const p = plan(f)
  assert.deepEqual(p.errors, [])
  const result = migrate(p)
  assert.equal(result.error, null, result.error)
  assert.ok(existsSync(result.backup))
  assert.equal(existsSync(p.intent), false)
  assert.deepEqual(JSON.parse(readFileSync(p.marker, 'utf8')).record.value, { version: 1, legacyCutover: true, cutoffSeq: 2 })
  const files = new ProjectFiles(f.project)
  const { workspacePath, workspaceId, workspaceTitle, cwd, ...expected } = f.issue
  assert.deepEqual(files.read('issues', 'i1'), expected)
  assert.deepEqual(files.read('tasks', 't1'), f.task)
  const events = files.scan('events')
  assert.deepEqual(events.errors, [])
  assert.equal(events.records.size, 2)
  for (const original of [f.first, f.done]) {
    const migrated = [...events.records.values()].find(event => event.eventId === original.id)
    assert.ok(migrated, `missing legacy event ${original.id}`)
    for (const [key, value] of Object.entries(JSON.parse(JSON.stringify(original)))) {
      if (key !== 'id') assert.deepEqual(migrated[key], value, `legacy event ${original.id} ${key}`)
    }
  }
  assert.deepEqual(JSON.parse(readFileSync(join(f.source, 'issues', 'i1.json'), 'utf8')).record.issue, f.issue)
  assert.deepEqual(JSON.parse(readFileSync(join(f.source, 'tasks', 't1.json'), 'utf8')).record.task, f.task)
  assert.deepEqual(JSON.parse(readFileSync(join(f.project, '.baton', 'settings.json'), 'utf8')).settings, { agentLoadDefault: 4 })
  assert.ok(existsSync(join(f.project, '.agents', 'baton-loop.json')))

  const first = host(f)
  await waitBoot(first.instance)
  assert.equal(first.instance.runtime.status.ready, true, first.instance.runtime.status.bootError)
  await first.instance.api.pumpNow()
  const loaded = first.instance.api.getIssue('i1')
  assert.equal(loaded?.state, 'accepted', first.instance.runtime.status.lastProjectError)
  assert.deepEqual(loaded.comments, f.issue.comments)
  assert.deepEqual(loaded.tasks, ['t1'])
  assert.equal(first.instance.api.getTask('t1')?.state, 'done')
  const settings = await first.instance.api.settings({ workspace: f.project })
  assert.equal(settings.global.maxDepth, 5)
  assert.equal(settings.project.values.agentLoadDefault, 4)
  assert.equal(first.agent.received.length, 0, 'old history must not wake')
  assert.equal(first.instance.runtime.bus.cursorOf('projection'), 2)
  assert.equal(first.instance.runtime.bus.cursorOf('dispatch'), 2)
  await first.dispose()

  const second = host(f)
  await waitBoot(second.instance)
  assert.equal(second.instance.runtime.status.ready, true, second.instance.runtime.status.bootError)
  await second.instance.api.pumpNow()
  assert.equal(second.instance.api.getIssue('i1')?.state, 'accepted', second.instance.runtime.status.lastProjectError)
  assert.equal(second.agent.received.length, 0, 'restart must not wake old history')
  const added = await second.instance.api.addComment({ issueId: 'i1', body: 'new local comment', actor: 'human' })
  assert.ok(added.eventId)
  assert.equal(second.instance.runtime.store.get('meta', 'seq').value, 3)
  assert.equal(second.instance.runtime.bus.cursorOf('projection'), 3)
  assert.equal(second.instance.runtime.bus.cursorOf('dispatch'), 3)
  assert.equal(second.agent.received.length, 1, second.instance.runtime.status.lastError)
  assert.equal(second.instance.api.getIssue('i1').comments.at(-1).body, 'new local comment')
  assert.equal(files.scan('events').records.size, 3)
  await second.dispose()
  const third = host(f)
  await waitBoot(third.instance)
  assert.equal(third.instance.runtime.status.ready, true, third.instance.runtime.status.bootError)
  await third.instance.api.pumpNow()
  assert.equal(third.instance.api.getIssue('i1').comments.at(-1).body, 'new local comment')
  assert.equal(third.agent.received.length, 0, 'already delivered local event must not wake again')
})

test('cutover ignores old local events even if cursors are rewound after migration', async t => {
  const f = fixture(t)
  const p = plan(f)
  assert.deepEqual(p.errors, [])
  assert.equal(migrate(p).error, null)
  // Explicitly simulate a stale cursor after successful cutover; the plan itself
  // correctly requires fully processed cursors before migration.
  row(f.source, 'cursors', 'projection', { seq: 0 })
  row(f.source, 'cursors', 'dispatch', { seq: 0 })
  const runtime = host(f)
  await waitBoot(runtime.instance)
  assert.equal(runtime.instance.runtime.status.ready, true, runtime.instance.runtime.status.bootError)
  await runtime.instance.api.pumpNow()
  assert.equal(runtime.instance.runtime.bus.cursorOf('projection'), 2)
  assert.equal(runtime.instance.runtime.bus.cursorOf('dispatch'), 2)
  assert.equal(runtime.instance.api.getIssue('i1')?.state, 'accepted', runtime.instance.runtime.status.lastProjectError)
  assert.equal(runtime.instance.api.getTask('t1')?.state, 'done')
  assert.equal(runtime.agent.received.length, 0)
  assert.deepEqual(runtime.instance.api.listDecisions({ includeSuppressed: true }), [])
})

for (const damage of ['invalid JSON', 'unsafe symlink']) {
  for (const cached of [false, true]) {
    test(`pending event is quarantined for ${damage} issue${cached ? ' after a valid read' : ' on cold boot'} and resumes after repair`, async t => {
      const f = fixture(t)
      const p = plan(f)
      assert.deepEqual(p.errors, [])
      assert.equal(migrate(p).error, null)
      const file = join(f.project, '.baton', 'issues', 'i1.json')
      const original = readFileSync(file, 'utf8')
      const breakFile = () => {
        if (damage === 'invalid JSON') writeFileSync(file, '{')
        else { unlinkSync(file); symlinkSync(join(f.root, 'missing-target'), file) }
      }
      let pending
      if (!cached) { pending = await pendingEvent(f); breakFile() }
      const runtime = host(f)
      await waitBoot(runtime.instance)
      assert.equal(runtime.instance.runtime.status.ready, true, runtime.instance.runtime.status.bootError)
      if (cached) {
        await runtime.instance.api.pumpNow({ promote: false })
        assert.equal(runtime.instance.api.getIssue('i1')?.state, 'accepted')
        breakFile()
        pending = await pendingEvent(f, undefined, runtime)
      }
      await assertQuarantined(runtime)
      if (cached) assert.equal(runtime.instance.api.getIssue('i1')?.state, 'accepted', 'retain last valid snapshot')
      if (damage === 'unsafe symlink') unlinkSync(file)
      writeFileSync(file, original)
      await assertRecovered(runtime, pending)
    })
  }
}

for (const direction of ['issue lists task owned by another issue', 'task names a nonexistent issue']) {
  test(`pending task event is quarantined when ${direction} and resumes after repair`, async t => {
    const f = fixture(t)
    const p = plan(f)
    assert.deepEqual(p.errors, [])
    assert.equal(migrate(p).error, null)
    const file = join(f.project, '.baton', direction.startsWith('issue') ? 'issues' : 'tasks', direction.startsWith('issue') ? 'i1.json' : 't1.json')
    const original = readFileSync(file, 'utf8')
    const doc = JSON.parse(original)
    if (direction.startsWith('issue')) {
      // Both additional files are individually valid: t2 really belongs to i2.
      const other = emptyIssue('i2', { title: 'Other issue', workspacePath: f.project, ts: 1 })
      const { workspacePath, workspaceId, workspaceTitle, ...portable } = other
      put(join(f.project, '.baton', 'issues', 'i2.json'), { version: 1, record: { ...portable, tasks: ['t2'] } })
      put(join(f.project, '.baton', 'tasks', 't2.json'), { version: 1, record: { ...f.task, id: 't2', issueId: 'i2' } })
      doc.record.tasks = ['t2']
    } else doc.record.issueId = 'missing'
    put(file, doc)
    const pending = await pendingEvent(f, { kind: 'task', id: 't1' })
    const runtime = host(f)
    await waitBoot(runtime.instance)
    assert.equal(runtime.instance.runtime.status.ready, true, runtime.instance.runtime.status.bootError)
    await assertQuarantined(runtime)
    writeFileSync(file, original)
    await assertRecovered(runtime, pending)
  })
}

test('interrupted migration intent prevents runtime startup', async t => {
  const f = fixture(t)
  const p = plan(f)
  assert.deepEqual(p.errors, [])
  const blocked = p.operations[1].file
  mkdirSync(dirname(blocked), { recursive: true })
  writeFileSync(`${blocked}.lock`, 'busy')
  const result = migrate(p)
  assert.match(result.error, /EEXIST/)
  assert.ok(existsSync(p.intent))
  assert.equal(existsSync(p.marker), false)
  const runtime = host(f)
  await waitBoot(runtime.instance)
  assert.notEqual(runtime.instance.runtime.status.ready, true)
  assert.match(runtime.instance.runtime.status.bootError, /offline project migration is incomplete/)
  assert.equal(runtime.agent.received.length, 0)
})
