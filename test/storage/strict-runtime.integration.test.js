import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import os, { hostname, tmpdir, userInfo } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { emptyIssue } from '../../src/domain/issue.js'
import { join } from 'node:path'
import { apply } from '../../src/index.js'
import { openStore, TABLES } from '../../src/storage/store.js'
import { createStrictStorageDomain } from '../../src/storage/strict-storage.js'

// Strict runtime explicitly requires POSIX directory fsync.
const test = process.platform === 'win32'
  ? (name, fn) => nodeTest(name, { skip: 'strict runtime is POSIX-only' }, fn)
  : nodeTest

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-strict-runtime-')))
  const storage = join(root, 'storage')
  const project = join(root, 'project')
  mkdirSync(storage); mkdirSync(project)
  writeFileSync(join(storage, 'ready.json'), JSON.stringify({ version: 1, domain: 'baton', layout: 'per-record' }))
  writeFileSync(join(storage, 'manifest.json'), JSON.stringify({ version: 1, domain: 'baton', tables: Object.fromEntries(Object.values(TABLES).map(name => [name, {}])) }))
  const disposers = []
  let mockOpens = 0, onGet
  const agents = new Map()
  const created = []
  const ctx = {
    storageDomain: { async open() { mockOpens++; throw new Error('unsafe fallback') } },
    agents: { list: () => [...agents.values()], get(id) { onGet?.(id); return agents.get(id) }, async create({ sessionId }) { created.push(sessionId); throw new Error('unexpected create') }, async resume() { throw new Error('unexpected resume') } }, sessions: { async flush() { return true } }, tools: { register() {}, restrict: () => () => {} },
    effect(fn) { disposers.push(fn()) }, provide() {}, set() {}, inject() {}, on() {},
    get() {}, logger: { error() {} },
  }
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.(); rmSync(root, { recursive: true, force: true }) })
  const start = config => {
    const app = apply(ctx, { cwd: project, autoAssignRole: null, reliveSweepMs: 0, workspaceReconcileDelayMs: 60000, domainLockPath: join(root, 'domain.lock'), ...config })
    app.dispose = disposers.at(-1)
    return app
  }
  const issueDir = join(project, '.baton', 'issues')
  function writeIssue(record) {
    mkdirSync(issueDir, { recursive: true })
    writeFileSync(join(issueDir, `${record.id}.json`), JSON.stringify({ version: 1, record }))
  }
  function agent(id) {
    const value = { id, status: 'running', received: [], session: { id, header: { cwd: project } }, ctx: { tools: { restrict: () => () => {} } }, followup(message) { this.received.push(message) }, async whenIdle() {} }
    agents.set(id, value)
    return value
  }
  return { root, project, storage, start, writeIssue, agent, created, setOnGet(fn) { onGet = fn }, get mockOpens() { return mockOpens } }
}
async function settled(app) {
  for (let i = 0; i < 500 && !app.runtime.status.ready && !app.runtime.status.bootError; i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert.ok(app.runtime.status.ready || app.runtime.status.bootError, 'boot must settle')
}

test('strict runtime requires explicit initialized path; never falls back', async t => {
  const f = fixture(t)
  const missing = f.start({}); await settled(missing)
  assert.match(missing.runtime.status.bootError, /unsafe fallback/)
  assert.equal(f.mockOpens, 1, 'no strictStoragePath uses the host storageDomain')
  const bad = join(f.storage, 'ready.json')
  writeFileSync(bad, '{broken')
  const corrupt = f.start({ strictStoragePath: f.storage }); await settled(corrupt)
  assert.ok(corrupt.runtime.status.bootError)
  assert.equal(readFileSync(bad, 'utf8'), '{broken')
  assert.equal(f.mockOpens, 1)
  assert.equal(existsSync(join(f.storage, 'owner.lock')), false)
})

test('strict runtime locks, closes, reopens and preserves data', async t => {
  const f = fixture(t)
  const one = f.start({ strictStoragePath: f.storage }); await settled(one)
  assert.equal(one.runtime.status.ready, true, one.runtime.status.bootError)
  assert.equal(existsSync(join(f.storage, 'owner.lock')), true)
  const two = f.start({ strictStoragePath: f.storage }); await settled(two)
  assert.match(two.runtime.status.bootError, /owner|lock/i)
  assert.equal(f.mockOpens, 0)
  assert.equal(one.runtime.store.get('meta', 'projectStorageV1').value.version, 1)
  // Exercise the registered lifecycle, including in-flight writes.
  const dispose = one.dispose
  assert.equal(typeof dispose, 'function')
  await dispose()
  assert.equal(existsSync(join(f.storage, 'owner.lock')), false)
  const three = f.start({ strictStoragePath: f.storage }); await settled(three)
  assert.equal(three.runtime.status.ready, true, three.runtime.status.bootError)
  assert.equal(three.runtime.store.get('meta', 'projectStorageV1').value.version, 1)
})


test('issue lead wake validates local origin and rechecks after session lookup', async t => {
  for (const scenario of ['local', 'foreign', 'changed during lookup', 'explicit foreign']) {
    await t.test(scenario, async t => {
      const f = fixture(t)
      const lead = f.agent('shared-id')
      const app = f.start({ strictStoragePath: f.storage }); await settled(app)
      assert.equal(app.runtime.status.ready, true, app.runtime.status.bootError)
      await app.api.pumpNow({ promote: false })
      const issue = { ...emptyIssue('i1', { title: 'issue', ts: Date.now() }), state: 'in_progress', leadSessionId: lead.id, sessionOrigin: scenario.includes('foreign') ? 'foreign@host#DSH' : `${userInfo().username}@${hostname()}#DSH` }
      f.writeIssue(issue)
      assert.equal(app.api.getIssue('i1').leadSessionId, lead.id)
      const payload = { issueId: 'i1', ...(scenario.startsWith('explicit') ? { wake: { mode: 'reuse', sessionId: lead.id } } : {}) }
      const result = app.runtime.bus.append({ source: 'human', partition: 'issue:i1', type: 'issue.commented', subject: { kind: 'issue', id: 'i1' }, payload })
      assert.deepEqual(result.errors, [])
      assert.equal(await app.runtime.store.flush(), true, String(app.runtime.store.lastWriteError))
      if (scenario === 'changed during lookup') f.setOnGet(id => { if (id === lead.id) { f.setOnGet(undefined); f.writeIssue({ ...issue, leadSessionId: 'replacement' }) } })
      await app.api.pumpNow({ promote: false })
      assert.equal(lead.received.length, scenario === 'local' ? 1 : 0)
    })
  }
})

test('migrated dead issue.started before cutoff remains recorded and is never replayed', async t => {
  const f = fixture(t)
  const lead = f.agent('old-lead')
  const store = await openStore(createStrictStorageDomain(f.storage))
  store.put('meta', 'projectStorageV1', { value: { version: 1, legacyCutover: true, cutoffSeq: 1 } })
  store.put('meta', 'seq', { value: 1 })
  store.put('cursors', 'projection', { seq: 1 })
  store.put('cursors', 'dispatch', { seq: 1 })
  store.put('log', 'e000000000001', { event: { id: 'e000000000001', seq: 1, ts: 1, source: 'workbench', type: 'issue.started', dedupeKey: 'old', partition: 'issue:i1', subject: { kind: 'issue', id: 'i1' }, depth: 0, payload: { issueId: 'i1', sessionId: lead.id, wake: { mode: 'reuse', sessionId: lead.id } } } })
  store.put('dead', 'dispatch-1', { attempts: 3, lastError: 'delivery uncertain', at: 1 })
  assert.equal(await store.flush(), true, String(store.lastWriteError))
  await store.close()
  f.writeIssue({ ...emptyIssue('i1', { title: 'issue', ts: Date.now() }), state: 'in_progress', leadSessionId: lead.id, sessionOrigin: `${userInfo().username}@${hostname()}#DSH` })
  const app = f.start({ strictStoragePath: f.storage }); await settled(app)
  assert.equal(app.runtime.status.ready, true, app.runtime.status.bootError)
  await app.api.pumpNow({ promote: false })
  assert.equal(lead.received.length, 0)
  assert.equal(app.runtime.bus.cursorOf('dispatch'), 1)
  assert.equal(app.runtime.store.get('dead', 'dispatch-1').lastError, 'delivery uncertain')
})


test('runtime rejects unfinished import guards including dangling symlink', async t => {
  const f = fixture(t)
  const guard = `${f.storage}.strict-import-intent.json`
  for (const kind of ['malformed', 'symlink', 'internal']) {
    if (kind === 'malformed') writeFileSync(guard, '{broken')
    if (kind === 'symlink') symlinkSync(join(f.root, 'missing'), guard)
    if (kind === 'internal') writeFileSync(join(f.storage, 'intent.json'), '{}')
    const app = f.start({ strictStoragePath: f.storage }); await settled(app)
    assert.ok(app.runtime.status.bootError, kind)
    assert.equal(existsSync(join(f.storage, 'owner.lock')), false)
    unlinkSync(kind === 'internal' ? join(f.storage, 'intent.json') : guard)
  }
})

test('cannot create issue session if local origin cannot be established', async t => {
  const f = fixture(t)
  const app = f.start({ strictStoragePath: f.storage }); await settled(app)
  assert.equal(app.runtime.status.ready, true, app.runtime.status.bootError)
  await app.api.pumpNow({ promote: false })
  f.writeIssue({ ...emptyIssue('i1', { title: 'issue', ts: Date.now() }), state: 'ready', assignee: 'steward' })
  assert.equal(app.api.getIssue('i1').state, 'ready')
  const original = os.userInfo
  os.userInfo = () => { throw new Error('no user identity') }
  syncBuiltinESMExports()
  try { await app.api.pumpNow() } finally { os.userInfo = original; syncBuiltinESMExports() }
  assert.deepEqual(f.created, [])
})
