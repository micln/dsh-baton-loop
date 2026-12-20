import assert from 'node:assert/strict'
import { join } from 'node:path'
import { apply } from '../../src/index.js'
import { openStore } from '../../src/storage/store.js'
import { test, boot, MAIN, deferred, exclusiveStorage, fixture, fakeAgent, fakeContext } from '../helpers/plugin-fixture.js'

test('dispose flushes pending writes and allows the same domain to reopen', async () => {
  const gate = deferred()
  const storage = exclusiveStorage({ writeGate: gate })
  const first = await boot({ storage })
  storage.pauseWrites()
  first.api.runtime.store.put('meta', 'pending', { value: 'pending' })
  let done = false
  const disposing = first.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  assert.equal(storage.active, true)
  gate.resolve()
  await disposing
  assert.equal(storage.active, false)
  const second = await boot({ storage })
  assert.equal(second.api.listRoles().length > 0, true)
  await second.dispose()
  assert.equal(storage.closed, 2)
})

test('immediate dispose prevents opening the domain', async () => {
  const storage = exclusiveStorage()
  const harness = fakeContext({ storage })
  const instance = apply(harness.ctx, { reliveSweepMs: 0, cwd: fixture().root, domainLockPath: join(fixture().root, 'direct.lock') }, { storageDomain: harness.ctx.storageDomain })
  await harness.dispose()
  assert.equal(storage.active, false)
  assert.equal(storage.closed, 0)
  assert.equal(instance.runtime.status.ready, false)
  assert.equal(harness.tools.size, 0)
})

test('dispose during delayed open waits for it and never registers tools', async () => {
  const gate = deferred()
  const storage = exclusiveStorage({ openGate: gate })
  const harness = fakeContext({ storage })
  const instance = apply(harness.ctx, { reliveSweepMs: 0, cwd: fixture().root, domainLockPath: join(fixture().root, 'direct.lock') }, { storageDomain: harness.ctx.storageDomain })
  await Promise.resolve()
  assert.equal(storage.active, true)
  let done = false
  const disposing = harness.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  gate.resolve()
  await disposing
  assert.equal(storage.active, false)
  assert.equal(harness.tools.size, 0)
  assert.notEqual(instance.runtime.status.ready, true)
  const second = await boot({ storage })
  await second.dispose()
})

test('failed table setup and boot failures release the domain', async () => {
  const bad = exclusiveStorage({ badTable: true })
  const one = fakeContext({ storage: bad })
  const first = apply(one.ctx, { reliveSweepMs: 0, cwd: fixture().root, domainLockPath: join(fixture().root, 'direct.lock') }, { storageDomain: one.ctx.storageDomain })
  for (let attempt = 0; attempt < 1000 && !first.runtime.status.bootError; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1))
  assert.ok(first.runtime.status.bootError, 'failed table setup should report a boot error')
  await one.dispose()
  assert.equal(bad.closed, 1)
  const storage = exclusiveStorage()
  const two = fakeContext({ storage })
  two.ctx.on = () => { throw new Error('registration failed') }
  const second = apply(two.ctx, { reliveSweepMs: 0, cwd: fixture().root, domainLockPath: join(fixture().root, 'direct.lock') }, { storageDomain: two.ctx.storageDomain })
  for (let attempt = 0; attempt < 1000 && !second.runtime.status.bootError; attempt += 1) await new Promise(resolve => setTimeout(resolve, 1))
  assert.ok(second.runtime.status.bootError, 'failed registration should report a boot error')
  await two.dispose()
  assert.equal(storage.active, false)
  const third = await boot({ storage })
  await third.dispose()
})

test('dispose waits for an active workspace reconciliation and skips its late continuation', async () => {
  const storage = exclusiveStorage()
  const first = await boot({ storage })
  const created = await first.api.createIssue({ title: 'saved', assignee: 'steward' })
  assert.ok(created.leadSessionId)
  await first.dispose()
  const gate = deferred()
  const started = deferred()
  let attaches = 0
  const workspaceRegistry = { list: () => [{ id: 'fixture', path: fixture().root }], async create() {
    started.resolve()
    await gate.promise
    return { sessionIds: [], async attachSession() { attaches += 1 } }
  } }
  const second = await boot({ storage, workspaceRegistry, config: { workspaceReconcileDelayMs: 0 } })
  await started.promise
  let done = false
  const closing = second.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  assert.equal(storage.active, true)
  gate.resolve()
  await closing
  assert.equal(attaches, 0)
  assert.equal(storage.active, false)
})

test('dispose waits for an active pump before closing its domain', async () => {
  const gate = deferred()
  const started = deferred()
  const main = fakeAgent(MAIN)
  main.followup = async () => { started.resolve(); await gate.promise }
  const storage = exclusiveStorage()
  const first = await boot({ storage, agents: new Map([[MAIN, main]]) })
  await first.api.emit({ source: 'external', type: 'probe.received', partition: 'probe:1',
    subject: { kind: 'session', id: MAIN }, payload: { wake: { mode: 'reuse', sessionId: MAIN } } })
  await started.promise
  let done = false
  const closing = first.dispose().then(() => { done = true })
  await Promise.resolve()
  assert.equal(done, false)
  assert.equal(storage.active, true)
  gate.resolve()
  await closing
  assert.equal(storage.active, false)
})

test('store rejects writes after close starts without changing the shadow', async () => {
  const gate = deferred()
  const storage = exclusiveStorage({ writeGate: gate })
  const store = await openStore(storage)
  store.put('meta', 'first', { value: 1 })
  const closing = store.close()
  assert.throws(() => store.put('meta', 'late', { value: 2 }), /closing/)
  assert.throws(() => store.del('meta', 'first'), /closing/)
  assert.deepEqual(store.get('meta', 'first'), { value: 1 })
  assert.equal(store.get('meta', 'late'), undefined)
  gate.resolve()
  await closing
  assert.equal(storage.active, false)
})

test('an accepted comment completes when dispose begins after its append', async () => {
  const storage = exclusiveStorage()
  const first = await boot({ storage })
  const issue = await first.api.createIssue({ title: 'comment race', body: '', autoAssign: false })
  const call = first.api.addComment({ issueId: issue.id, body: 'once', actor: 'human' })
  const closing = first.dispose()
  const result = await call
  assert.ok(result.commentId)
  await closing
  const second = await boot({ storage })
  await second.api.pumpNow({ promote: false })
  assert.equal(second.api.getIssue(issue.id).comments.filter(item => item.body === 'once').length, 1)
  await second.dispose()
})

test('dispose rejects new operations and waits for an in-flight API call', async () => {
  const gate = deferred()
  const storage = exclusiveStorage()
  const harness = fakeContext({ storage })
  const originalGet = harness.ctx.get
  harness.ctx.get = name => name === 'llm'
    ? { listProviders: () => [{ id: 'one' }], listModels: async () => { await gate.promise; return [] } }
    : originalGet(name)
  const instance = apply(harness.ctx, { reliveSweepMs: 0, cwd: fixture().root, domainLockPath: join(fixture().root, 'direct.lock') }, { storageDomain: harness.ctx.storageDomain })
  while (!instance.runtime.status.ready) await new Promise(resolve => setTimeout(resolve, 1))
  const call = instance.api.models()
  let done = false
  const disposing = harness.dispose().then(() => { done = true })
  assert.throws(() => instance.api.models(), /disposed/)
  await Promise.resolve()
  assert.equal(done, false)
  gate.resolve()
  await call
  await disposing
  assert.equal(storage.active, false)
})
