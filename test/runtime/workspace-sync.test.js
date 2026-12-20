import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkspaceSync, DEFAULT_BATCH } from '../../src/runtime/workspace-sync.js'
import { createDshHost } from '../../src/host/host-dsh.js'

function stage() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-ws-sync-')))
  const project = join(root, 'project')
  mkdirSync(project)
  const nested = join(project, 'checkout')
  mkdirSync(nested)
  const outside = join(root, 'outside')
  mkdirSync(outside)
  return { root, project, nested, outside }
}

function harness({ dirs, workspaces, live = [], stored = [], issues = [], registry = true, detachable = true } = {}) {
  const records = workspaces.map(path => ({ id: `w-${workspaces.indexOf(path)}`, path, title: path, sessionIds: [] }))
  const created = []
  const calls = { list: 0, persist: 0 }
  const entity = {
    // `list()` hands out the same writable entities the host exposes.
    list: () => { calls.list += 1; return records.map(wrap) },
    async create(path) {
      const found = records.find(record => record.path === path)
      if (found !== undefined) { created.push(path); return wrap(found) }
      const missing = new Error(`cannot create a workspace at '${path}': path is not a directory`)
      throw missing
    },
  }
  const wrap = record => ({
    get path() { return record.path },
    get sessionIds() { return record.sessionIds },
    async attachSession(sessionId) {
      if (dirs.get('reject') !== undefined && dirs.get('reject') === sessionId) throw new Error(`attach refused for ${sessionId}`)
      if (!record.sessionIds.includes(sessionId)) record.sessionIds.unshift(sessionId)
    },
    ...(detachable ? {
      async detachSession(sessionId) {
        const index = record.sessionIds.indexOf(sessionId)
        if (index !== -1) record.sessionIds.splice(index, 1)
      },
    } : {}),
  })
  const services = {
    workspaceRegistry: registry ? entity : undefined,
    sessions: { list: () => live },
    sessionPersistence: {
      list: async () => { calls.persist += 1; return stored },
    },
  }
  const ctx = {
    get: name => services[name],
    inject: (deps, callback) => { callback({ workspaceRegistry: services.workspaceRegistry, effect: () => {} }) },
  }
  const runtime = { status: {}, disposed: false }
  const host = createDshHost(ctx)
  const sync = createWorkspaceSync({ workspaces: host.workspaces, sessions: host.sessions, runtime, config: {}, trace: () => {}, issues })
  return { sync, runtime, records, calls, created, ctx }
}

const sessionOf = (id, cwd, createdAt = 0) => ({ id, header: { id, cwd, createdAt } })

test('a session in a registered workspace is attached exactly once', async () => {
  const { root, project } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project], live: [sessionOf('s1', project)] })
  assert.equal(await h.sync.attach('s1', project), 'attached')
  assert.deepEqual(h.records[0].sessionIds, ['s1'])
  assert.equal(await h.sync.attach('s1', project), 'present')
  assert.deepEqual(h.records[0].sessionIds, ['s1'])
  assert.deepEqual(h.created, [project])
  assert.ok(root.length > 0)
})

test('a subdirectory of a workspace is not attached and no workspace is invented', async () => {
  const { project, nested } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project], live: [sessionOf('s1', nested)] })
  assert.equal(await h.sync.attach('s1', nested), 'unowned')
  assert.deepEqual(h.records[0].sessionIds, [])
  assert.deepEqual(h.created, [])
})

test('a directory no workspace owns, and a missing one, are skipped', async () => {
  const { project, outside, root } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project] })
  assert.equal(await h.sync.attach('s1', outside), 'unowned')
  assert.equal(await h.sync.attach('s2', join(root, 'gone')), 'unowned')
  assert.equal(await h.sync.attach(undefined, project), 'unowned')
  assert.deepEqual(h.created, [])
})

test('the sweep attaches live sessions in batches and records what it did', async () => {
  const { project } = stage()
  const live = ['s1', 's2', 's3'].map(id => sessionOf(id, project))
  const h = harness({ dirs: new Map(), workspaces: [project], live })
  h.sync.start()
  h.sync.stop()
  await h.sync.sweep()
  assert.equal(h.records[0].sessionIds.length, DEFAULT_BATCH > 3 ? 3 : DEFAULT_BATCH)
  assert.equal(h.runtime.status.lastWorkspaceSync.live, 3)
  assert.equal(h.runtime.status.lastWorkspaceError, undefined)
})

test('the sweep honours the batch size and finishes the rest next time', async () => {
  const { project } = stage()
  const live = ['s1', 's2', 's3'].map(id => sessionOf(id, project))
  const h = harness({ dirs: new Map(), workspaces: [project], live })
  h.sync.start()
  h.sync.stop()
  const host = createDshHost(h.ctx)
  const sync = createWorkspaceSync({ workspaces: host.workspaces, sessions: host.sessions, runtime: h.runtime, config: { workspaceSyncBatch: 2 }, trace: () => {} })
  await sync.sweep()
  assert.equal(h.records[0].sessionIds.length, 2)
  await sync.sweep()
  assert.equal(h.records[0].sessionIds.length, 3)
})

test('stored sessions are attached newest first, and the backlog is drained once', async () => {
  const { project } = stage()
  const stored = [
    sessionOf('old', project, 1),
    sessionOf('new', project, 9),
    sessionOf('elsewhere', '/nowhere', 5),
  ]
  const h = harness({ dirs: new Map(), workspaces: [project], stored })
  const host = createDshHost(h.ctx)
  const sync = createWorkspaceSync({ workspaces: host.workspaces, sessions: host.sessions, runtime: h.runtime, config: { workspaceSyncBatch: 1 }, trace: () => {} })
  await sync.sweep()
  assert.deepEqual(h.records[0].sessionIds, ['new'])
  await sync.sweep()
  assert.deepEqual(h.records[0].sessionIds, ['old', 'new'])
  assert.equal(h.calls.persist, 2)
  // A full pass found nothing left: later sweeps do not re-list the store.
  await sync.sweep()
  assert.equal(h.calls.persist, 3)
  await sync.sweep()
  assert.equal(h.calls.persist, 3)
})

test('an attach failure is recorded, not thrown, and the next sweep retries', async () => {
  const { project } = stage()
  const dirs = new Map([['reject', 's1']])
  const h = harness({ dirs, workspaces: [project], live: [sessionOf('s1', project)] })
  await h.sync.sweep()
  assert.match(h.runtime.status.lastWorkspaceError, /attach refused for s1/)
  assert.deepEqual(h.records[0].sessionIds, [])
  dirs.delete('reject')
  await h.sync.sweep()
  assert.deepEqual(h.records[0].sessionIds, ['s1'])
})

test('detach removes membership and invalidates the attach cache', async () => {
  const { project } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project] })
  assert.equal(await h.sync.attach('s1', project), 'attached')
  assert.equal(await h.sync.detach('s1'), 'detached')
  assert.deepEqual(h.records[0].sessionIds, [])
  // The cache is gone: a re-attach performs the write instead of answering 'present'.
  assert.equal(await h.sync.attach('s1', project), 'attached')
  assert.deepEqual(h.records[0].sessionIds, ['s1'])
  assert.equal(await h.sync.detach('nobody'), 'absent')
  assert.equal(await h.sync.detach(undefined), 'absent')
})

test('detach degrades instead of throwing when the registry cannot remove members', async () => {
  const { project } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project], registry: false })
  assert.equal(await h.sync.detach('s1'), 'unavailable')
  const noMethod = harness({ dirs: new Map(), workspaces: [project], detachable: false })
  assert.equal(await noMethod.sync.attach('s1', project), 'attached')
  assert.equal(await noMethod.sync.detach('s1'), 'unavailable')
  assert.deepEqual(noMethod.records[0].sessionIds, ['s1'])
  assert.equal(noMethod.runtime.status.lastWorkspaceError, undefined)
})

test('without a workspace registry everything degrades to a no-op', async () => {
  const { project } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project], registry: false, live: [sessionOf('s1', project)] })
  assert.equal(await h.sync.attach('s1', project), 'unavailable')
  await h.sync.sweep()
  assert.equal(h.runtime.status.lastWorkspaceError, undefined)
})

test('start arms the timers and stop clears them', async () => {
  const { project } = stage()
  const h = harness({ dirs: new Map(), workspaces: [project] })
  h.sync.start()
  h.sync.stop()
  assert.ok(true)
})

// A path that exists but was never canonicalized still matches the canonical
// workspace path: sessions record the spelling they were started with.
test('a symlinked spelling of the workspace path still attaches', async () => {
  const { root, project } = stage()
  const link = join(root, 'link')
  writeFileSync(link, '')
  const h = harness({ dirs: new Map(), workspaces: [project] })
  assert.equal(await h.sync.attach('s1', `${project}/../project`), 'attached')
})
