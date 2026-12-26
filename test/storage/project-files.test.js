import { test, mock } from 'node:test'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync, readdirSync, mkdirSync, symlinkSync, utimesSync } from 'node:fs'
import { hostname } from 'node:os'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectFiles } from '../../src/storage/project-files.js'

const issue = (id, extra = {}) => ({ id, state: 'pool', title: 'ok', body: '', labels: [], comments: [], tasks: [], wakeCount: 0, assignee: null, ...extra })
const event = (id, extra = {}) => ({ id, ts: 123, type: 'unknown.future', source: 'test', partition: 'test', depth: 0, payload: {}, ...extra })

test('events validate envelope and retain last good without forbidding future types', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('events')
    const good = event('e1', { subject: { kind: 'issue', id: 'a' } })
    files.write('events', 'e1', good)
    const file = join(files.root, '.baton/events/e1.json')
    for (const patch of [{ type: '' }, { source: 3 }, { partition: ' ' }, { ts: 'bad' },
      { subject: { kind: 'issue', id: '' } }, { subject: 'bad' }, { payload: 'bad' }, { depth: -1 }]) {
      writeFileSync(file, JSON.stringify({ version: 1, record: { ...good, ...patch } }))
      const scan = files.scan('events')
      assert.deepEqual(scan.records.get('e1'), good)
      assert.equal(scan.errors[0].code, 'INVALID_RECORD')
    }
    writeFileSync(file, JSON.stringify({ version: 1, record: good }))
    files.scan('events')
    assert.throws(() => files.write('events', 'e1', { id: 'e1' }), { code: 'INVALID_RECORD' })
    const legacy = event('legacy1', { payload: null, subject: null, legacy: { scope: 'source-local', id: 'e1', seq: 1, causationId: null, correlationId: null, references: {} }, eventId: 'e1', stableId: 'legacy1', seq: 1 })
    files.write('events', 'legacy1', legacy)
    assert.deepEqual(files.read('events', 'legacy1'), legacy)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('project ownership is exclusive until the correct owner releases it', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root), b = new ProjectFiles(root)
    a.acquireProjectOwner()
    assert.equal(a.verifyProjectOwner(), true)
    assert.throws(() => b.verifyProjectOwner(), { code: 'OWNER_CONFLICT' })
    assert.throws(() => b.acquireProjectOwner(), { code: 'OWNER_EXISTS' })
    assert.throws(() => b.releaseProjectOwner(), { code: 'OWNER_CONFLICT' })
    a.releaseProjectOwner()
    b.acquireProjectOwner()
    b.releaseProjectOwner()
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a dead owner left by a crash is reclaimed; live and foreign owners are not', () => {
  // The panel's restart exits the host without disposing, so the marker outlives
  // its process. Refusing it forever makes the whole project unreadable after one
  // restart (the panel then reports "no such issue" for every requirement).
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root)
    a.acquireProjectOwner()
    const lock = join(a.root, '.baton/owner.lock')
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid
    writeFileSync(lock, JSON.stringify({ version: 1, token: 'dead-token', pid: dead, host: hostname() }, null, 2))
    const b = new ProjectFiles(root)
    b.acquireProjectOwner()
    assert.equal(b.verifyProjectOwner(), true)
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, process.pid, 'the new owner rewrote the marker')
    b.releaseProjectOwner()

    // A live pid on this host is never reclaimed.
    writeFileSync(lock, JSON.stringify({ version: 1, token: 'live-token', pid: process.pid, host: hostname() }, null, 2))
    assert.throws(() => new ProjectFiles(root).acquireProjectOwner(), { code: 'OWNER_EXISTS' })
    assert.equal(existsSync(lock), true, 'a live owner lock is never deleted')

    // Neither is another host's marker, even when its pid is gone.
    writeFileSync(lock, JSON.stringify({ version: 1, token: 'foreign-token', pid: dead, host: 'some-other-host' }, null, 2))
    assert.throws(() => new ProjectFiles(root).acquireProjectOwner(), { code: 'OWNER_EXISTS' })
    assert.equal(existsSync(lock), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('owner creation and release failures preserve uncertainty and never steal', () => {
  // Windows skips only the post-unlink directory fsync; there is no release fsync to inject.
  for (const point of process.platform === 'win32' ? ['creation'] : ['creation', 'release']) {
    const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
    try {
      const a = new ProjectFiles(root), b = new ProjectFiles(root)
      if (point === 'release') a.acquireProjectOwner()
      const write = fs.writeFileSync, sync = fs.fsyncSync
      mock.method(fs, 'writeFileSync', (...args) => {
        if (point === 'creation' && typeof args[0] === 'number') throw Object.assign(new Error('write failed'), { code: 'EIO' })
        return write(...args)
      })
      mock.method(fs, 'fsyncSync', fd => {
        if (point === 'release') throw Object.assign(new Error('sync failed'), { code: 'EIO' })
        return sync(fd)
      })
      syncBuiltinESMExports()
      const lock = join(a.root, '.baton/owner.lock')
      assert.throws(() => point === 'creation' ? a.acquireProjectOwner() : a.releaseProjectOwner(), error => error.commitUncertain === true && error.path === lock)
      mock.restoreAll(); syncBuiltinESMExports()
      if (point === 'creation') assert.throws(() => b.acquireProjectOwner(), { code: 'OWNER_EXISTS' })
      else assert.throws(() => a.releaseProjectOwner(), { code: 'OWNER_CONFLICT' })
    } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
  }
})

test('owner lock replacement or damage cannot be deleted by the original owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root)
    a.acquireProjectOwner()
    const lock = join(a.root, '.baton/owner.lock')
    fs.renameSync(lock, `${lock}.saved`)
    writeFileSync(lock, '{')
    assert.throws(() => a.verifyProjectOwner(), { code: 'OWNER_CONFLICT' })
    assert.throws(() => a.releaseProjectOwner(), { code: 'OWNER_CONFLICT' })
    assert.equal(readFileSync(lock, 'utf8'), '{')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('project intent is exclusive, visible across instances, and only its owner can end it', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root), b = new ProjectFiles(root)
    const info = { eventId: 'uuid-1', localEventId: 'e000000000001', type: 'issue.created', subject: { kind: 'issue', id: 'a' }, createdAt: 123 }
    assert.equal(a.readIntent(), undefined)
    const token = a.beginIntent(info)
    assert.equal(typeof token, 'string')
    assert.deepEqual(b.readIntent(), { version: 1, token, ...info })
    assert.throws(() => b.beginIntent(info), { code: 'INTENT_EXISTS' })
    assert.throws(() => b.endIntent('wrong'), { code: 'INTENT_CONFLICT' })
    assert.deepEqual(a.readIntent(), { version: 1, token, ...info })
    b.endIntent(token)
    assert.equal(a.readIntent(), undefined)
    assert.throws(() => b.endIntent(token), { code: 'INTENT_CONFLICT' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('an orphaned intent guard blocks reads even when the marker is absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root), b = new ProjectFiles(root)
    mkdirSync(join(a.root, '.baton'))
    const guard = join(a.root, '.baton/intent.json.lock')
    writeFileSync(guard, 'crashed')
    assert.throws(() => a.readIntent(), { code: 'LOCKED' })
    assert.throws(() => b.beginIntent({ eventId: 'uuid', localEventId: 'e1', type: 'issue.created', subject: null, createdAt: 1 }), { code: 'LOCKED' })
    assert.equal(readFileSync(guard, 'utf8'), 'crashed')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('intent guard blocks a concurrent end and begin without deleting the marker', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root), b = new ProjectFiles(root)
    const info = { eventId: 'uuid-1', localEventId: 'e1', type: 'issue.created', subject: null, createdAt: 123 }
    const token = a.beginIntent(info)
    const path = join(a.root, '.baton/intent.json')
    const original = fs.unlinkSync
    mock.method(fs, 'unlinkSync', file => {
      if (file === path) {
        assert.throws(() => b.endIntent(token), { code: 'LOCKED' })
        assert.throws(() => b.beginIntent(info), { code: 'LOCKED' })
      }
      return original(file)
    })
    syncBuiltinESMExports()
    a.endIntent(token)
    assert.equal(a.readIntent(), undefined)
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('intent install, removal, and guard cleanup errors report uncertain state', () => {
  // install/remove sync are directory barriers; Windows has none to inject.
  for (const point of process.platform === 'win32' ? ['guard-cleanup'] : ['install-sync', 'remove-sync', 'guard-cleanup']) {
    const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
    try {
      const files = new ProjectFiles(root)
      const info = { eventId: 'uuid-1', localEventId: 'e1', type: 'issue.created', subject: null, createdAt: 123 }
      const path = join(files.root, '.baton/intent.json')
      const token = point === 'remove-sync' ? files.beginIntent(info) : undefined
      const fsync = fs.fsyncSync, unlink = fs.unlinkSync, link = fs.linkSync
      let changed = point === 'remove-sync'
      mock.method(fs, 'linkSync', (...args) => { link(...args); changed = true })
      mock.method(fs, 'fsyncSync', fd => {
        if (changed && point !== 'guard-cleanup') throw Object.assign(new Error('sync failure'), { code: 'EIO' })
        return fsync(fd)
      })
      mock.method(fs, 'unlinkSync', file => {
        if (changed && point === 'guard-cleanup' && file === `${path}.lock`) throw Object.assign(new Error('unlock failure'), { code: 'EIO' })
        return unlink(file)
      })
      syncBuiltinESMExports()
      assert.throws(() => point === 'remove-sync' ? files.endIntent(token) : files.beginIntent(info), error => error.commitUncertain === true && error.path === path)
      mock.restoreAll(); syncBuiltinESMExports()
      if (point === 'guard-cleanup') {
        assert.throws(() => files.readIntent(), { code: 'LOCKED' })
        assert.equal(JSON.parse(readFileSync(path, 'utf8')).eventId, info.eventId)
      } else assert.equal(files.readIntent() !== undefined, point !== 'remove-sync')
    } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
  }
})

test('malformed or unsafe intent is never silently cleared', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    const info = { eventId: 'uuid-1', localEventId: 'e1', type: 'issue.created', subject: { kind: 'issue', id: 'a' }, createdAt: 123 }
    const token = files.beginIntent(info)
    const path = join(files.root, '.baton/intent.json')
    writeFileSync(path, '{')
    assert.throws(() => files.readIntent())
    assert.throws(() => files.endIntent(token))
    assert.throws(() => files.beginIntent(info), { code: 'INTENT_EXISTS' })
    assert.equal(readFileSync(path, 'utf8'), '{')
    unlinkSync(path)
    if (process.platform !== 'win32') {
      symlinkSync(join(root, 'elsewhere'), path)
      assert.throws(() => files.readIntent(), { code: 'UNSAFE_PATH' })
      assert.throws(() => files.endIntent(token), { code: 'UNSAFE_PATH' })
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('rejects invalid scheduling and nested fields, retaining last good', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const valid = issue('a', { autoAssign: false })
    files.write('issues', 'a', valid)
    const path = join(root, '.baton/issues/a.json')
    for (const patch of [{ autoAssign: 'false' }, { comments: null }, { tasks: null }, { labels: null }, { wakeCount: '1' }, { comments: [null] }, { tasks: ['../bad'] }, { assignee: 3 }, { leadSessionId: {} }]) {
      writeFileSync(path, JSON.stringify({ version: 1, record: { ...valid, ...patch } }))
      const scan = files.scan('issues')
      assert.equal(scan.errors[0].code, 'INVALID_RECORD')
      assert.deepEqual(scan.records.get('a'), valid)
    }
    files.scan('tasks')
    assert.throws(() => files.write('tasks', 't', { id: 't', state: 'queued' }), { code: 'INVALID_RECORD' })
    assert.throws(() => files.write('tasks', 't', { id: 't', state: 'queued', issueId: '../x' }), { code: 'INVALID_RECORD' })
    assert.throws(() => files.write('tasks', 't', { id: 't', state: 'queued', issueId: 'a', sessionOrigin: {} }), { code: 'INVALID_RECORD' })
    assert.throws(() => files.write('tasks', 't', { id: 't', state: 'queued', issueId: 'a' }), { code: 'INVALID_RECORD' })
    files.write('tasks', 't', { id: 't', state: 'queued', issueId: 'a', mode: 'fresh', prompt: 'do work', sessionOrigin: 'user@host#bot' })
    const missing = issue('missing')
    delete missing.assignee
    assert.throws(() => files.write('issues', 'missing', missing), { code: 'INVALID_RECORD' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('directory disappearance preserves last good and blocks recreation until restored', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    assert.deepEqual(files.scan('issues'), { records: new Map(), errors: [] })
    files.write('issues', 'a', issue('a'))
    const directory = join(root, '.baton/issues')
    const saved = join(root, '.baton/issues-saved')
    fs.renameSync(directory, saved)
    const result = files.scan('issues')
    assert.deepEqual(result.records.get('a'), issue('a'))
    assert.equal(result.errors[0].code, 'MISSING_DIRECTORY')
    assert.throws(() => files.read('issues', 'a'), { code: 'MISSING_DIRECTORY' })
    assert.throws(() => files.write('issues', 'a', issue('a')), { code: 'MISSING_DIRECTORY' })
    fs.renameSync(saved, directory)
    assert.deepEqual(files.scan('issues').records.get('a'), issue('a'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('replacing an observed directory fails closed without dropping its snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    files.write('issues', 'a', issue('a'))
    const dir = join(files.root, '.baton/issues')
    fs.renameSync(dir, `${dir}-saved`)
    mkdirSync(dir)
    const result = files.scan('issues')
    assert.equal(result.errors[0].code, 'CHANGED_DIRECTORY')
    assert.deepEqual(result.records.get('a'), issue('a'))
    assert.throws(() => files.write('issues', 'a', issue('a')), { code: 'CHANGED_DIRECTORY' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('directory disappearing during scan preserves its previous snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    files.write('issues', 'a', issue('a'))
    const dir = join(files.root, '.baton/issues')
    const original = fs.readdirSync
    mock.method(fs, 'readdirSync', (path, ...args) => {
      if (path === dir) fs.renameSync(dir, `${dir}-saved`)
      return original(path, ...args)
    })
    syncBuiltinESMExports()
    const result = files.scan('issues')
    assert.deepEqual(result.records.get('a'), issue('a'))
    assert.equal(result.errors[0].code, 'MISSING_DIRECTORY')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('record fsync failures before and after install are reported truthfully', () => {
  // On Windows only file fsyncs exist; after-install fsync is the directory barrier.
  for (const point of process.platform === 'win32' ? ['before'] : ['before', 'after']) {
    const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
    try {
      const files = new ProjectFiles(root)
      files.scan('issues')
      files.write('issues', 'a', issue('a'))
      const file = join(files.root, '.baton/issues/a.json')
      const rename = fs.renameSync, fsync = fs.fsyncSync
      let installed = false
      mock.method(fs, 'renameSync', (...args) => { rename(...args); installed = true })
      mock.method(fs, 'fsyncSync', fd => {
        if ((point === 'before' && !installed) || (point === 'after' && installed)) throw Object.assign(new Error('fsync failed'), { code: 'EIO' })
        return fsync(fd)
      })
      syncBuiltinESMExports()
      assert.throws(() => files.write('issues', 'a', issue('a', { title: 'new' })), error => error.code === 'EIO' && (point === 'before' ? !error.commitUncertain : error.commitUncertain && error.path === file))
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.title, point === 'before' ? 'ok' : 'new')
    } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
  }
})

test('installed-but-unverified failures carry an uncertain commit path', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const file = join(files.root, '.baton/issues/a.json')
    const unlink = fs.unlinkSync
    mock.method(fs, 'unlinkSync', path => {
      if (path.includes('.tmp-')) throw Object.assign(new Error('cleanup failed'), { code: 'EIO' })
      return unlink(path)
    })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a')), error => error.commitUncertain === true && error.path === file)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).record.id, 'a')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('root and parent disappearance do not become an empty project', () => {
  const parent = mkdtempSync(join(tmpdir(), 'baton-parent-'))
  const root = join(parent, 'project')
  mkdirSync(root)
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    files.write('issues', 'a', issue('a'))
    const baton = join(files.root, '.baton')
    fs.renameSync(baton, `${baton}-saved`)
    assert.equal(files.scan('issues').errors[0].code, 'MISSING_DIRECTORY')
    assert.deepEqual(files.scan('issues').records.get('a'), issue('a'))
    assert.throws(() => files.write('issues', 'a', issue('a')), { code: 'MISSING_DIRECTORY' })
    fs.renameSync(`${baton}-saved`, baton)
    fs.renameSync(root, `${root}-saved`)
    assert.equal(files.scan('issues').errors[0].code, 'MISSING_DIRECTORY')
    assert.deepEqual(files.scan('issues').records.get('a'), issue('a'))
  } finally { rmSync(parent, { recursive: true, force: true }) }
})

test('replace verification and lock cleanup failures identify possible commit', () => {
  for (const point of ['verify', 'unlock']) {
    const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
    try {
      const files = new ProjectFiles(root)
      files.scan('issues')
      files.write('issues', 'a', issue('a'))
      const file = join(files.root, '.baton/issues/a.json')
      const rename = fs.renameSync, read = fs.readFileSync, unlink = fs.unlinkSync
      let installed = false
      mock.method(fs, 'renameSync', (...args) => { rename(...args); installed = true })
      mock.method(fs, 'readFileSync', (path, ...args) => {
        if (installed && point === 'verify' && path === file) throw Object.assign(new Error('verify failure'), { code: 'EIO' })
        return read(path, ...args)
      })
      mock.method(fs, 'unlinkSync', path => {
        if (installed && point === 'unlock' && path === `${file}.lock`) throw Object.assign(new Error('unlock failure'), { code: 'EIO' })
        return unlink(path)
      })
      syncBuiltinESMExports()
      assert.throws(() => files.write('issues', 'a', issue('a', { title: 'new' })), error => error.commitUncertain === true && error.path === file && error.message.includes('commit status uncertain'))
      assert.equal(JSON.parse(read(file, 'utf8')).record.title, 'new')
    } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
  }
})

test('lock close failure still attempts descriptor and lock cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const close = fs.closeSync
    let fail = true
    mock.method(fs, 'closeSync', fd => { if (fail) { fail = false; throw Object.assign(new Error('close failed'), { code: 'EIO' }) }; return close(fd) })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a')), { code: 'EIO' })
    mock.restoreAll(); syncBuiltinESMExports()
    files.write('issues', 'a', issue('a'))
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('fstat failure after lock acquisition closes fd and cleans owned lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const fstat = fs.fstatSync
    let fail = true
    mock.method(fs, 'fstatSync', fd => { if (fail) { fail = false; throw Object.assign(new Error('fstat failed'), { code: 'EIO' }) }; return fstat(fd) })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a')), { code: 'EIO' })
    mock.restoreAll(); syncBuiltinESMExports()
    files.write('issues', 'a', issue('a'))
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('rejects structurally invalid records without losing the last valid state', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const valid = issue('a', { labels: ['one'] })
    files.write('issues', 'a', valid)
    const path = join(root, '.baton/issues/a.json')
    for (const bad of [
      { state: 'pool', title: 'missing id' },
      { id: 'a', state: 'bogus', title: 'bad state' },
      { id: 'a', state: 'pool', title: 1 },
      { id: 'a', state: 'pool', title: 'x', labels: [1] },
    ]) {
      writeFileSync(path, JSON.stringify({ version: 1, record: bad }))
      const result = files.scan('issues')
      assert.deepEqual(result.records.get('a'), valid)
      assert.equal(result.errors[0].code, 'INVALID_RECORD')
    }
    files.scan('tasks')
    assert.throws(() => files.write('tasks', 't', { id: 't', state: 'bogus' }), { code: 'INVALID_RECORD' })
    files.scan('events')
    assert.throws(() => files.write('events', 'e', {}), { code: 'INVALID_RECORD' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('writes one versioned readable file and reads it back', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    assert.equal(files.read('issues', 'issue-1'), undefined)
    files.write('issues', 'issue-1', issue('issue-1', { title: '你好' }))
    assert.deepEqual(files.scan('issues').records.get('issue-1'), issue('issue-1', { title: '你好' }))
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.baton/issues/issue-1.json'), 'utf8')), {
      version: 1, record: issue('issue-1', { title: '你好' }),
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('refresh observes edits, invalid files and deletions without losing last valid state', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    files.write('issues', 'a', issue('a', { title: 'original' }))
    const file = join(root, '.baton/issues/a.json')
    writeFileSync(file, JSON.stringify({ version: 1, record: issue('a', { title: 'manual' }) }))
    assert.equal(files.scan('issues').records.get('a').title, 'manual')
    writeFileSync(file, '<<<<<<< HEAD\ninvalid')
    const invalid = files.scan('issues')
    assert.equal(invalid.records.get('a').title, 'manual')
    assert.equal(invalid.errors.length, 1)
    assert.throws(() => files.read('issues', 'a'), error => error.record.title === 'manual')
    assert.throws(() => files.write('issues', 'a', issue('a', { title: 'x' })), { code: 'CONFLICT' })
    unlinkSync(file)
    assert.equal(files.scan('issues').records.has('a'), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('rejects changes after last read and keeps a non-overwriting backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const a = new ProjectFiles(root)
    const b = new ProjectFiles(root)
    a.scan('tasks')
    b.scan('tasks')
    a.write('tasks', 'one', { id: 'one', issueId: 'a', mode: 'fresh', prompt: 'task', state: 'queued', text: 'initial' })
    assert.throws(() => b.write('tasks', 'one', { id: 'one', issueId: 'a', mode: 'fresh', prompt: 'task', state: 'queued' }), { code: 'CONFLICT' })
    b.read('tasks', 'one')
    b.write('tasks', 'one', { id: 'one', issueId: 'a', mode: 'fresh', prompt: 'task', state: 'queued', text: 'updated' })
    const dir = join(root, '.baton/tasks')
    const backup = readdirSync(dir).filter(name => name.startsWith('one.json.backup-'))
    assert.equal(backup.length, 1)
    assert.equal(JSON.parse(readFileSync(join(dir, backup[0]), 'utf8')).record.text, 'initial')
    assert.throws(() => a.write('tasks', 'one', { id: 'one', issueId: 'a', mode: 'fresh', prompt: 'task', state: 'queued' }), { code: 'CONFLICT' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('new record creation refuses a file created just before installation', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const file = join(root, '.baton/issues/a.json')
    const link = fs.linkSync
    mock.method(fs, 'linkSync', (source, target) => {
      writeFileSync(target, 'external')
      return link(source, target)
    })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a', { title: 'x' })), { code: 'CONFLICT' })
    assert.equal(readFileSync(file, 'utf8'), 'external')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('does not remove a pre-existing file when temporary creation collides', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const open = fs.openSync
    let collision
    mock.method(fs, 'openSync', (path, ...args) => {
      if (typeof path === 'string' && path.includes('.tmp-')) {
        collision = path
        writeFileSync(path, 'user file')
      }
      return open(path, ...args)
    })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a', { title: 'x' })), { code: 'EEXIST' })
    assert.equal(readFileSync(collision, 'utf8'), 'user file')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('refuses unsafe IDs and symlink targets', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  const outside = mkdtempSync(join(tmpdir(), 'baton-outside-'))
  try {
    const files = new ProjectFiles(root)
    for (const id of ['../escape', '.', '', 'a/b', 'a\\b']) assert.throws(() => files.read('issues', id), { code: 'INVALID_ID' })
    assert.throws(() => files.scan('../issues'), { code: 'INVALID_KIND' })
    mkdirSync(join(root, '.baton'))
    if (process.platform !== 'win32') {
      symlinkSync(outside, join(root, '.baton/issues'))
      assert.equal(files.scan('issues').errors[0].code, 'UNSAFE_PATH')
    }
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) }
})

test('lock initialization failure does not leave a permanent lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    const write = fs.writeFileSync
    mock.method(fs, 'writeFileSync', (target, ...args) => {
      if (typeof target === 'number') throw Object.assign(new Error('lock write failed'), { code: 'EIO' })
      return write(target, ...args)
    })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a', { title: 'x' })), { code: 'EIO' })
    mock.restoreAll(); syncBuiltinESMExports()
    files.write('issues', 'a', issue('a', { title: 'x' }))
    assert.equal(files.read('issues', 'a').id, 'a')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('a failed atomic replace leaves original intact and releases its lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('issues')
    files.write('issues', 'a', issue('a', { title: 'before' }))
    mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('injected failure'), { code: 'EIO' }) })
    syncBuiltinESMExports()
    assert.throws(() => files.write('issues', 'a', issue('a', { title: 'after' })), { code: 'EIO' })
    mock.restoreAll()
    syncBuiltinESMExports()
    assert.equal(files.read('issues', 'a').title, 'before')
    files.write('issues', 'a', issue('a', { title: 'retry' }))
    assert.equal(files.read('issues', 'a').title, 'retry')
  } finally { mock.restoreAll(); syncBuiltinESMExports(); rmSync(root, { recursive: true, force: true }) }
})

test('an active or foreign lock is never reclaimed and a dead local lock can recover', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-files-'))
  try {
    const files = new ProjectFiles(root)
    files.scan('events')
    files.write('events', 'e1', event('e1'))
    const lock = join(root, '.baton/events/e1.json.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname(), token: 'live' }))
    utimesSync(lock, 1, 1)
    assert.throws(() => files.write('events', 'e1', event('e1')), { code: 'LOCKED' })
    writeFileSync(lock, JSON.stringify({ pid: 2147483647, host: 'different-host', token: 'foreign' }))
    assert.throws(() => files.write('events', 'e1', event('e1')), { code: 'LOCKED' })
    writeFileSync(lock, JSON.stringify({ pid: 2147483647, host: hostname(), token: 'dead' }))
    files.write('events', 'e1', event('e1', { ok: true }))
    assert.equal(files.read('events', 'e1').ok, true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
