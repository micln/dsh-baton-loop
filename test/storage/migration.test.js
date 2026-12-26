import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, unlinkSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { emptyIssue, emptyTask, foldTask } from '../../src/domain/issue.js'
import { normalizeEvent } from '../../src/domain/bus.js'
import { planMigration, applyMigration } from '../../src/storage/migration.js'
import { ProjectFiles } from '../../src/storage/project-files.js'
import { acquireDomainOwner } from '../../src/storage/domain-owner.js'

// Offline migration is a POSIX-only, unpublished path (strict storage refuses Windows).
const test = process.platform === 'win32'
  ? (name, fn) => nodeTest(name, { skip: 'offline migration is POSIX-only' }, fn)
  : nodeTest

function planMigrationForTest({ source, workspaces = [], domainLock = join(dirname(source), 'domain.lock'), quarantine = false }) {
  return planMigration({ source, workspaces, domainLock, offline: true, quarantine })
}

function put(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}
function row(root, table, key, value) { put(join(root, table, `${key}.json`), { version: 1, record: value }) }
function approved(plan) { return applyMigration(plan, { offline: true, inventoryComplete: true, approval: plan.approval }) }
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-migration-')))
  const source = join(root, 'baton'), project = join(root, 'project'), other = join(root, 'settings-only')
  for (const dir of ['issues', 'tasks', 'log', 'meta', 'cursors']) mkdirSync(join(source, dir), { recursive: true })
  mkdirSync(project); mkdirSync(other)
  const issue = emptyIssue('i1', { title: 'Test', workspacePath: project, ts: 1 })
  const task = emptyTask('t1', { issueId: 'i1', mode: 'fresh', prompt: 'hello', ts: 2 })
  const event = { id: 'e1', seq: 1, ts: 2, type: 'task.created', source: 'test', partition: 'test', subject: { kind: 'task', id: 't1' }, correlationId: 'cor', causationId: 'cause', payload: { taskId: 't1', issueId: 'i1', cwd: project }, payloadRef: 'blob' }
  row(source, 'issues', 'i1', { issue }); row(source, 'tasks', 't1', { task }); row(source, 'log', '1', { event })
  row(source, 'meta', 'seq', { value: 1 }); row(source, 'meta', 'settingsGlobal', { value: { maxDepth: 5 } })
  row(source, 'cursors', 'projection', { seq: 1 }); row(source, 'cursors', 'dispatch', { seq: 1 })
  put(join(project, '.agents', 'baton-loop.json'), { version: 1, settings: { agentLoadDefault: 4 } })
  put(join(other, '.agents', 'baton-loop.json'), { version: 1, settings: { wakePreset: 'standard' } })
  return { root, source, project, other, issue, task, event }
}

test('dry-run is read-only; apply preserves data, settings, backup, marker and safely repeats', () => {
  const f = fixture()
  const plan = planMigrationForTest({ source: f.source, workspaces: [f.other] })
  assert.deepEqual(plan.errors, [])
  assert.equal(plan.operations.length, 5)
  assert.equal(existsSync(join(f.project, '.baton')), false)
  assert.throws(() => applyMigration(plan), /offline/)
  assert.throws(() => applyMigration(plan, { offline: true, inventoryComplete: true }), /approval/)
  assert.equal(existsSync(join(f.project, '.baton')), false)
  const result = approved(plan)
  assert.equal(result.error, null, result.error)
  assert.ok(existsSync(join(result.backup, 'issues', 'i1.json')))
  assert.equal(result.completed.at(-2).file, join(f.source, 'meta', 'projectStorageV1.json'))
  assert.equal(result.completed.at(-1).status, 'cleared')
  const files = new ProjectFiles(f.project)
  const issue = files.read('issues', 'i1')
  assert.equal(issue.workspacePath, undefined)
  assert.equal(files.read('tasks', 't1').issueId, 'i1')
  const eventOp = plan.operations.find(op => op.kind === 'events')
  const event = files.read('events', eventOp.id)
  assert.equal(event.eventId, f.event.id); assert.equal(event.seq, f.event.seq)
  assert.equal(event.correlationId, 'cor'); assert.equal(event.causationId, 'cause'); assert.equal(event.payloadRef, 'blob')
  assert.deepEqual(event.payload, f.event.payload)
  assert.deepEqual(JSON.parse(readFileSync(join(f.other, '.baton', 'settings.json'))).settings, { wakePreset: 'standard' })
  assert.ok(existsSync(join(f.other, '.agents', 'baton-loop.json')))
  assert.equal(JSON.parse(readFileSync(join(f.source, 'meta', 'projectStorageV1.json'))).record.value.cutoffSeq, 1)
  const next = planMigrationForTest({ source: f.source, workspaces: [f.other] })
  assert.deepEqual(next.errors, [])
  assert.ok(next.operations.every(op => op.status === 'identical'))
  assert.equal(approved(next).error, null)
})

test('bad and ambiguous inputs, pending runtime, and conflicts block all writes', () => {
  for (const mutate of [
    f => row(f.source, 'issues', 'i1', { issue: { ...f.issue, workspacePath: null } }),
    f => row(f.source, 'tasks', 't1', { task: { ...f.task, issueId: 'missing' } }),
    f => row(f.source, 'log', '1', { event: { ...f.event, subject: null, payload: {} } }),
    f => { const { partition, ...event } = f.event; row(f.source, 'log', '1', { event }) },
    f => writeFileSync(join(f.source, 'issues', 'i1.json'), '{'),
    f => row(f.source, 'cursors', 'dispatch', { seq: 0 }),
    f => row(f.source, 'dead', 'dispatch-1', { attempts: 3 }),
    f => put(join(f.project, '.baton', 'issues', 'i1.json'), { different: true }),
    f => put(join(f.project, '.agents', 'baton-loop.json'), { version: 1, settings: { unsupported: true } }),
  ]) {
    const f = fixture(); mutate(f)
    const plan = planMigrationForTest({ source: f.source })
    assert.ok(plan.errors.length, 'must report the offending input')
    assert.throws(() => approved(plan), /plan has errors/)
    assert.equal(existsSync(join(f.source, 'meta', 'projectStorageV1.json')), false)
  }
})

test('whole-unit sibling blocks planning and cannot create intent, even for malformed files or symlinks', () => {
  for (const variant of ['empty-source', 'partial-source', 'full-source', 'dangling-symlink', 'directory']) {
    const f = fixture()
    if (variant === 'full-source') for (const table of ['claims', 'dead', 'decisions', 'rules', 'dedupe']) mkdirSync(join(f.source, table))
    if (variant === 'empty-source') {
      const empty = join(f.root, 'empty')
      mkdirSync(empty)
      f.source = empty
    }
    const legacy = `${f.source}.json`
    if (variant === 'dangling-symlink') symlinkSync(join(f.root, 'missing'), legacy)
    else if (variant === 'directory') mkdirSync(legacy)
    else writeFileSync(legacy, variant === 'full-source' ? '{' : JSON.stringify({ issues: { i: {} } }))
    const plan = planMigrationForTest({ source: f.source })
    assert.ok(plan.errors.some(error => error.includes(legacy) && error.includes('legacy whole-unit file exists')), variant)
    assert.throws(() => approved(plan), /plan has errors/)
    assert.equal(existsSync(join(f.source, 'meta', 'projectStorageMigration.json')), false)
    assert.equal(existsSync(join(f.source, 'meta', 'projectStorageV1.json')), false)
    assert.equal(existsSync(join(f.project, '.baton')), false)
  }
})

test('whole-unit sibling appearing after dry-run prevents intent and target writes', () => {
  const f = fixture(), plan = planMigrationForTest({ source: f.source })
  assert.deepEqual(plan.errors, [])
  writeFileSync(`${f.source}.json`, '{')
  const result = approved(plan)
  assert.match(result.error, /legacy whole-unit file exists/)
  assert.match(result.error, /baton\.json/)
  assert.equal(existsSync(plan.intent), false)
  assert.equal(existsSync(plan.marker), false)
  assert.equal(existsSync(join(f.project, '.baton')), false)
})

test('cursor and log require a valid counter at or above every high-water mark', () => {
  for (const subscription of ['projection', 'dispatch']) {
    const f = fixture()
    unlinkSync(join(f.source, 'log', '1.json'))
    row(f.source, 'cursors', subscription, { seq: 1000 })
    const plan = planMigrationForTest({ source: f.source })
    assert.ok(plan.errors.some(error => error.includes(`${subscription} cursor exceeds`)))
    assert.throws(() => approved(plan), /plan has errors/)
    assert.equal(existsSync(join(f.source, 'meta', 'projectStorageV1.json')), false)
  }
  {
    const f = fixture()
    unlinkSync(join(f.source, 'meta', 'seq.json'))
    const plan = planMigrationForTest({ source: f.source })
    assert.ok(plan.errors.some(error => error.includes('counter is missing while log contains events')))
    assert.ok(plan.errors.some(error => error.includes('projection cursor exceeds')))
    assert.throws(() => approved(plan), /plan has errors/)
  }
  {
    const f = fixture()
    unlinkSync(join(f.source, 'log', '1.json'))
    row(f.source, 'meta', 'seq', { value: 1000 })
    row(f.source, 'cursors', 'projection', { seq: 1000 })
    row(f.source, 'cursors', 'dispatch', { seq: 1000 })
    const plan = planMigrationForTest({ source: f.source })
    assert.deepEqual(plan.errors, [])
    assert.equal(plan.cutoffSeq, 1000)
  }
  {
    const f = fixture()
    unlinkSync(join(f.source, 'log', '1.json'))
    unlinkSync(join(f.source, 'meta', 'seq.json'))
    row(f.source, 'cursors', 'projection', { seq: 0 })
    row(f.source, 'cursors', 'dispatch', { seq: 0 })
    assert.deepEqual(planMigrationForTest({ source: f.source }).errors, [])
    row(f.source, 'cursors', 'dispatch', { seq: 1 })
    const plan = planMigrationForTest({ source: f.source })
    assert.ok(plan.errors.some(error => error.includes('dispatch cursor exceeds')))
    assert.throws(() => approved(plan), /plan has errors/)
  }
})

test('changed source or plan fails closed before writing', () => {
  const f = fixture(), plan = planMigrationForTest({ source: f.source })
  row(f.source, 'meta', 'seq', { value: 2 })
  const result = approved(plan)
  assert.match(result.error, /source changed/)
  assert.equal(existsSync(join(f.project, '.baton')), false)
})

test('both phases require offline and a free, matching domain owner lock', () => {
  const f = fixture(), domainLock = join(f.root, 'domain.lock')
  assert.throws(() => planMigration({ source: f.source, domainLock }), /offline/)
  assert.throws(() => planMigration({ source: f.source, offline: true }), /domainLock/)
  const held = acquireDomainOwner(domainLock)
  try {
    assert.throws(() => planMigrationForTest({ source: f.source }), error => error.code === 'OWNER_EXISTS')
    assert.equal(existsSync(join(f.project, '.baton')), false)
  } finally { held.release() }
  const plan = planMigrationForTest({ source: f.source })
  assert.equal(existsSync(domainLock), false)
  const heldAgain = acquireDomainOwner(domainLock)
  try {
    assert.match(approved(plan).error, /OWNER_EXISTS/)
    assert.equal(existsSync(plan.intent), false)
  } finally { heldAgain.release() }
  const altered = { ...plan, domainLock: join(f.root, 'other.lock') }
  assert.match(approved(altered).error, /plan changed/)
  assert.equal(existsSync(altered.domainLock), false)
  assert.equal(existsSync(plan.intent), false)
})

test('approval fails closed on changed targets, settings, or workspace list', () => {
  for (const mutate of [
    (f, plan) => put(plan.operations[0].file, { conflict: true }),
    f => put(join(f.project, '.agents', 'baton-loop.json'), { version: 1, settings: { agentLoadDefault: 8 } }),
    (f, plan) => plan.workspaces.push(f.other),
  ]) {
    const f = fixture(), plan = planMigrationForTest({ source: f.source })
    mutate(f, plan)
    const result = approved(plan)
    assert.match(result.error, /plan changed/)
    assert.equal(result.backup, null)
    assert.equal(existsSync(plan.intent), false)
    assert.equal(existsSync(plan.marker), false)
  }
})

test('intent remains on partial write and retry safely completes', () => {
  const f = fixture(), plan = planMigrationForTest({ source: f.source })
  const blocked = plan.operations[1].file
  mkdirSync(dirname(blocked), { recursive: true })
  writeFileSync(`${blocked}.lock`, 'busy')
  const result = approved(plan)
  assert.match(result.error, /EEXIST/)
  assert.ok(existsSync(plan.intent))
  assert.equal(existsSync(plan.marker), false)
  unlinkSync(`${blocked}.lock`)
  const retry = planMigrationForTest({ source: f.source })
  assert.deepEqual(retry.errors, [])
  assert.equal(approved(retry).error, null)
  assert.equal(existsSync(plan.intent), false)
  assert.ok(existsSync(plan.marker))
})

test('intent plus marker needs all targets verified before clearing', () => {
  const f = fixture(), plan = planMigrationForTest({ source: f.source })
  mkdirSync(dirname(plan.operations[1].file), { recursive: true })
  writeFileSync(`${plan.operations[1].file}.lock`, 'busy')
  const interrupted = approved(plan)
  assert.match(interrupted.error, /EEXIST/)
  unlinkSync(`${plan.operations[1].file}.lock`)
  writeFileSync(plan.marker, plan.markerText)
  assert.ok(planMigrationForTest({ source: f.source }).errors.some(error => /marker exists/.test(error)))
  assert.ok(existsSync(plan.intent))
  for (const op of plan.operations) {
    mkdirSync(dirname(op.file), { recursive: true })
    if (!existsSync(op.file)) writeFileSync(op.file, op.text)
  }
  const retry = planMigrationForTest({ source: f.source })
  assert.deepEqual(retry.errors, [])
  assert.equal(approved(retry).error, null)
  assert.equal(existsSync(plan.intent), false)
})

test('conflicting task and issue associations in one project are rejected', () => {
  const f = fixture()
  row(f.source, 'issues', 'i2', { issue: emptyIssue('i2', { title: 'Other', workspacePath: f.project, ts: 1 }) })
  row(f.source, 'log', '1', { event: { ...f.event, payload: { issueId: 'i2', taskId: 't1' } } })
  const plan = planMigrationForTest({ source: f.source })
  assert.ok(plan.errors.some(error => /ambiguous/.test(error)))
})

test('causal shared references are resolved only within a project', () => {
  const f = fixture()
  const second = { ...f.event, id: 'e2', seq: 2, causationId: 'e1', correlationId: 'external' }
  row(f.source, 'log', '2', { event: second })
  row(f.source, 'meta', 'seq', { value: 2 })
  row(f.source, 'cursors', 'projection', { seq: 2 }); row(f.source, 'cursors', 'dispatch', { seq: 2 })
  const plan = planMigrationForTest({ source: f.source })
  assert.deepEqual(plan.errors, [])
  const events = plan.operations.filter(op => op.kind === 'events').map(op => JSON.parse(op.text).record)
  const first = events.find(event => event.eventId === 'e1'), child = events.find(event => event.eventId === 'e2')
  assert.equal(child.sharedCausationId, first.id)
  assert.equal(child.causationId, 'e1')
  assert.equal(child.legacy.references.correlationId, 'unresolved')
  assert.equal(child.sharedCorrelationId, undefined)
  assert.ok(plan.notes.some(note => note.includes('source-local legacy reference')))
})

test('empty lazy source and empty directories survive backup', () => {
  const f = fixture()
  const source = join(f.root, 'empty')
  mkdirSync(join(source, 'issues'), { recursive: true })
  const plan = planMigrationForTest({ source, workspaces: [f.other] })
  assert.deepEqual(plan.errors, [])
  const result = approved(plan)
  assert.equal(result.error, null)
  assert.ok(existsSync(join(result.backup, 'issues')))
  assert.ok(existsSync(join(source, 'meta', 'projectStorageV1.json')))
})

test('legacy completed snapshots and normalized bus envelopes survive migration without replay', () => {
  const f = fixture()
  const input = { source: 'panel', partition: 'project', type: 'task.dispatched', subject: { kind: 'task', id: 't1' }, payload: { taskId: 't1', issueId: 'i1', mode: 'reuse', prompt: 'original', initiator: { sessionId: 'author' } }, correlationId: 'outside', payloadRef: 'not-spilled' }
  const first = normalizeEvent(input, { seq: 1, now: 100 }).event
  const done = normalizeEvent({ source: 'panel', partition: 'project', type: 'task.completed', subject: { kind: 'task', id: 't1' }, payload: { taskId: 't1', issueId: 'i1', summary: 'completed' }, causationId: first.id }, { seq: 2, now: 200 }).event
  const reviewed = { ...f.issue, state: 'accepted', acceptedBy: 'human', acceptedAt: 150, comments: [{ id: 'comment1', actor: 'human', body: 'verified', ts: 140, seq: 1 }], tasks: ['t1'] }
  const completed = foldTask(foldTask(undefined, first), done)
  row(f.source, 'issues', 'i1', { issue: reviewed }); row(f.source, 'tasks', 't1', { task: completed })
  row(f.source, 'log', '1', { event: first }); row(f.source, 'log', '2', { event: done })
  row(f.source, 'meta', 'seq', { value: 2 }); row(f.source, 'cursors', 'projection', { seq: 2 }); row(f.source, 'cursors', 'dispatch', { seq: 2 })
  const plan = planMigrationForTest({ source: f.source })
  assert.deepEqual(plan.errors, [])
  assert.equal(approved(plan).error, null)
  const files = new ProjectFiles(f.project)
  const { workspacePath, workspaceId, workspaceTitle, cwd, ...expectedIssue } = reviewed
  assert.deepEqual(files.read('issues', 'i1'), JSON.parse(JSON.stringify(expectedIssue)))
  assert.deepEqual(files.read('tasks', 't1'), JSON.parse(JSON.stringify(completed)))
  for (const original of [first, done]) {
    const op = plan.operations.find(item => item.kind === 'events' && JSON.parse(item.text).record.eventId === original.id)
    const saved = files.read('events', op.id)
    for (const [key, value] of Object.entries(JSON.parse(JSON.stringify(original)))) {
      if (key !== 'id') assert.deepEqual(saved[key], value, key)
    }
    assert.equal(saved.eventId, original.id)
  }
})

test('legacy task snapshot with absent mode or prompt is explicitly blocked', () => {
  const f = fixture()
  const event = { type: 'task.dispatched', ts: 1, payload: { taskId: 't1', issueId: 'i1' } }
  const task = foldTask(undefined, event)
  row(f.source, 'tasks', 't1', { task })
  const plan = planMigrationForTest({ source: f.source })
  assert.ok(plan.errors.some(error => error.includes('tasks/t1.json') && error.includes(f.project) && error.includes('mode, prompt') && error.includes('legacy record retained')))
  assert.throws(() => approved(plan), /plan has errors/)
  assert.equal(existsSync(join(f.project, '.baton')), false)
})

test('CLI dry-run and explicit settings-only workspace', () => {
  const f = fixture()
  const proc = spawnSync(process.execPath, ['../../src/storage/migration.js', '--source', f.source, '--domain-lock', join(f.root, 'domain.lock'), '--workspace', f.other, '--offline'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.equal(proc.status, 0, proc.stderr)
  const missingLock = spawnSync(process.execPath, ['../../src/storage/migration.js', '--source', f.source, '--offline'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.notEqual(missingLock.status, 0)
  const missingOffline = spawnSync(process.execPath, ['../../src/storage/migration.js', '--source', f.source, '--domain-lock', join(f.root, 'domain.lock')], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.notEqual(missingOffline.status, 0)
  const result = JSON.parse(proc.stdout)
  assert.equal(result.mode, 'dry-run')
  assert.equal(proc.stdout.includes('hello'), false)
  assert.ok(result.operations.every(op => !Object.hasOwn(op, 'text') && /^[a-f0-9]{64}$/.test(op.outputHash)))
  assert.ok(result.operations.some(op => op.project === f.other && op.kind === 'settings'))
  assert.equal(existsSync(join(f.other, '.baton')), false)
  const rejected = spawnSync(process.execPath, ['../../src/storage/migration.js', '--source', f.source, '--domain-lock', join(f.root, 'domain.lock'), '--workspace', f.other, '--apply', '--offline'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.notEqual(rejected.status, 0)
  assert.equal(existsSync(join(f.other, '.baton')), false)
  const applied = spawnSync(process.execPath, ['../../src/storage/migration.js', '--source', f.source, '--domain-lock', join(f.root, 'domain.lock'), '--workspace', f.other, '--apply', '--offline', '--inventory-complete', '--approve', result.approval], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.equal(applied.status, 0, applied.stderr)
})
