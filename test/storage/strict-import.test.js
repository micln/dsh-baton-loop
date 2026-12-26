import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { applyStrictImport, planStrictImport } from '../../src/storage/strict-import.js'
import { ProjectFiles } from '../../src/storage/project-files.js'
import { planMigration } from '../../src/storage/migration.js'
import { createStrictStorageDomain } from '../../src/storage/strict-storage.js'
import { WORKBENCH_DOMAIN } from '../../src/storage/store.js'
import { emptyIssue } from '../../src/domain/issue.js'

// Offline strict import targets the POSIX-only strict storage backend.
const test = process.platform === 'win32'
  ? (name, fn) => nodeTest(name, { skip: 'strict import is POSIX-only' }, fn)
  : nodeTest

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-strict-import-')))
  const source = join(root, 'source'), project = join(root, 'project')
  mkdirSync(source); mkdirSync(project)
  const sourceIssue = { issue: emptyIssue('i1', { title: '迁移', workspacePath: project, ts: 1 }) }
  function row(table, key, record) {
    const file = join(source, table, `${key}.json`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, ` { "version":1, "record": ${JSON.stringify(record)} }\n`)
    return file
  }
  row('issues', 'i1', sourceIssue)
  const opaque = row('rules', 'r-1', { value: { role: { allow: ['one'] } } })
  row('meta', 'settingsGlobal', { value: { maxDepth: 4 } })
  const settings = join(project, '.agents', 'baton-loop.json')
  mkdirSync(dirname(settings)); writeFileSync(settings, '{"version":1,"settings":{"wakePreset":"standard"}}\n')
  const options = { source, target: join(root, 'target'), backup: join(root, 'backup'), workspaces: [project], domainLock: join(root, 'domain.lock'), offline: true }
  return { root, source, project, opaque, settings, options, row }
}

test('dry-run inventories original physical bytes and project operations without creating targets', () => {
  const f = fixture(), original = readFileSync(f.opaque)
  const plan = planStrictImport(f.options)
  assert.equal(plan.mode, 'dry-run')
  assert.deepEqual(plan.blockers, [])
  assert.equal(plan.manifest.tables.rules['r-1'], createHash('sha256').update(original).digest('hex'))
  assert.equal(plan.manifest.tables.meta.settingsGlobal, createHash('sha256').update(readFileSync(join(f.source, 'meta', 'settingsGlobal.json'))).digest('hex'))
  assert.equal(plan.projectOperations.length, 2)
  assert.ok(plan.workspaces.includes(f.project))
  assert.match(plan.reviewDigest, /^[a-f0-9]{64}$/)
  assert.deepEqual(readFileSync(f.opaque), original)
  for (const file of [f.options.target, f.options.backup, f.options.domainLock, join(f.project, '.baton')]) assert.equal(existsSync(file), false, file)
})

test('review manifest is compatible with strict backend for an isolated fixture', async () => {
  const f = fixture(), plan = planStrictImport(f.options)
  const migration = planMigration({ source: f.source, workspaces: [f.project], domainLock: f.options.domainLock, offline: true })
  const root = join(f.root, 'strict-fixture'); mkdirSync(root)
  for (const [table, records] of Object.entries(plan.manifest.tables)) for (const key of Object.keys(records)) {
    const dir = join(root, table); mkdirSync(dir, { recursive: true })
    const bytes = table === 'meta' && key === 'projectStorageV1' ? Buffer.from(migration.markerText) : readFileSync(join(f.source, table, `${key}.json`))
    writeFileSync(join(dir, `${key}.json`), bytes, { flag: 'wx' })
  }
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(plan.manifest), { flag: 'wx' })
  writeFileSync(join(root, 'ready.json'), JSON.stringify({ version: 1, domain: 'baton', layout: 'per-record' }), { flag: 'wx' })
  const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN)
  assert.deepEqual(domain.table('rules').get('r-1'), { value: { role: { allow: ['one'] } } })
  assert.deepEqual(domain.table('meta').get('projectStorageV1'), { value: { version: 1, legacyCutover: true, cutoffSeq: 0 } })
  await domain.close()
  assert.equal(existsSync(f.options.target), false)
  assert.equal(existsSync(f.options.backup), false)
})

test('review detects sibling, dead, claims, pending cursors, existing targets and project intent', () => {
  const cases = [
    [f => writeFileSync(`${f.source}.json`, '{}'), /legacy whole-unit file exists/],
    [f => f.row('dead', 'dead-1', { value: 1 }), /dead\/failed records exist/],
    [f => f.row('claims', 'claim-1', { value: 1 }), /claims exist/],
    [f => f.row('cursors', 'dispatch', { seq: 2 }), /cursor exceeds/],
    [f => mkdirSync(f.options.target), /path already exists/],
    [f => mkdirSync(f.options.backup), /path already exists/],
    [f => { const dir = join(f.project, '.baton'); mkdirSync(dir); writeFileSync(join(dir, 'intent.json'), '{}') }, /pending control files/],
    [f => { const dir = join(f.project, '.baton', 'tasks'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'other.json.lock'), '{}') }, /pending control files/],
    [f => { const dir = join(f.project, '.baton', 'events'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'old.json.tmp-123'), '{}') }, /pending control files/],
  ]
  for (const [mutate, message] of cases) {
    const f = fixture(); mutate(f)
    const plan = planStrictImport(f.options)
    assert.ok(plan.blockers.some(blocker => message.test(blocker.message)), message.toString())
    assert.equal(existsSync(f.options.domainLock), false)
  }
})

test('malformed source, unsafe names, symlinks and old migration marker fail closed', () => {
  const cases = [
    f => writeFileSync(f.opaque, '{'),
    f => f.row('rules', 'unsafe.name', { value: 1 }),
    f => { const dir = join(f.source, 'rules'); symlinkSync(f.opaque, join(dir, 'linked.json')) },
    f => f.row('meta', 'projectStorageV1', { value: { version: 1 } }),
    f => f.row('meta', 'pending-work', { value: { kind: 'projectWrite' } }),
    f => symlinkSync(f.source, join(f.project, '.baton')),
  ]
  for (const mutate of cases) {
    const f = fixture(); mutate(f)
    assert.throws(() => planStrictImport(f.options))
    assert.equal(existsSync(f.options.target), false)
    assert.equal(existsSync(f.options.domainLock), false)
  }
})

test('review digest changes with source, settings, target and explicitly inventoried workspace', () => {
  const f = fixture(), first = planStrictImport(f.options).reviewDigest
  writeFileSync(f.opaque, `${readFileSync(f.opaque, 'utf8')} `)
  const sourceChanged = planStrictImport(f.options).reviewDigest
  assert.notEqual(sourceChanged, first)
  writeFileSync(f.settings, '{"version":1,"settings":{"wakePreset":"other"}}\n')
  const settingsChanged = planStrictImport(f.options).reviewDigest
  assert.notEqual(settingsChanged, sourceChanged)
  mkdirSync(f.options.target)
  const targetChanged = planStrictImport(f.options).reviewDigest
  assert.notEqual(targetChanged, settingsChanged)
  const other = join(f.root, 'settings-only'); mkdirSync(other)
  const workspaceChanged = planStrictImport({ ...f.options, workspaces: [f.project, other] }).reviewDigest
  assert.notEqual(workspaceChanged, targetChanged)
})

test('apply preserves source bytes and global rows while migrating state, settings and history', async () => {
  const f = fixture()
  const issueFile = join(f.source, 'issues', 'i1.json')
  f.row('tasks', 't1', { task: { id: 't1', issueId: 'i1', state: 'done', mode: 'fresh', prompt: 'work' } })
  f.row('log', 'e1', { event: { id: 'e1', seq: 1, type: 'issue.created', source: 'test', partition: 'issue:i1', ts: 1, payload: { issueId: 'i1' } } })
  f.row('meta', 'seq', { value: 1 })
  f.row('cursors', 'projection', { seq: 1 })
  f.row('cursors', 'dispatch', { seq: 1 })
  const originalIssue = readFileSync(issueFile), originalRule = readFileSync(f.opaque), originalSettings = readFileSync(f.settings)
  const plan = planStrictImport(f.options)
  assert.deepEqual(plan.blockers, [])
  const result = applyStrictImport(plan, { offline: true, inventoryComplete: true, approval: plan.reviewDigest })
  assert.equal(result.error, null)
  assert.equal(result.readyPublished, true)
  assert.deepEqual(readFileSync(issueFile), originalIssue)
  assert.deepEqual(readFileSync(f.settings), originalSettings)
  assert.deepEqual(readFileSync(join(f.options.backup, 'issues', 'i1.json')), originalIssue)
  assert.deepEqual(readFileSync(join(f.options.backup, 'rules', 'r-1.json')), originalRule)
  const settingsBackup = join(f.options.backup, 'project-settings')
  const [settingsEntry] = JSON.parse(readFileSync(join(settingsBackup, 'index.json')))
  assert.equal(settingsEntry.source, f.settings)
  assert.deepEqual(readFileSync(join(settingsBackup, settingsEntry.file)), originalSettings)
  assert.deepEqual(readFileSync(join(f.options.target, 'rules', 'r-1.json')), originalRule)
  assert.equal(JSON.parse(readFileSync(join(f.project, '.baton', 'issues', 'i1.json'))).record.id, 'i1')
  assert.equal(JSON.parse(readFileSync(join(f.project, '.baton', 'tasks', 't1.json'))).record.id, 't1')
  const history = plan.projectOperations.find(op => op.kind === 'events')
  assert.equal(JSON.parse(readFileSync(history.file)).record.legacy.seq, 1)
  assert.deepEqual(JSON.parse(readFileSync(join(f.project, '.baton', 'settings.json'))).settings, { wakePreset: 'standard' })
  const domain = await createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN)
  assert.deepEqual(domain.table('meta').get('projectStorageV1'), { value: { version: 1, legacyCutover: true, cutoffSeq: 1 } })
  assert.deepEqual(domain.table('meta').get('settingsGlobal'), { value: { maxDepth: 4 } })
  assert.equal(domain.table('log').get('e1').event.seq, 1)
  await domain.close()
})

test('approval, complete inventory and blockers are mandatory', () => {
  const f = fixture(), plan = planStrictImport(f.options)
  for (const options of [
    { inventoryComplete: true, approval: plan.reviewDigest },
    { offline: true, approval: plan.reviewDigest },
    { offline: true, inventoryComplete: true, approval: '0'.repeat(64) },
  ]) assert.throws(() => applyStrictImport(plan, options))
  assert.throws(() => applyStrictImport({ ...plan, source: f.project }, { offline: true, inventoryComplete: true, approval: plan.reviewDigest }))
  f.row('dead', 'dead-1', { value: 1 })
  const blocked = planStrictImport(f.options)
  assert.ok(blocked.blockers.some(item => /dead/.test(item.message)))
  assert.throws(() => applyStrictImport(blocked, { offline: true, inventoryComplete: true, approval: blocked.reviewDigest }))
  assert.equal(existsSync(f.options.target), false)
})

test('changes since review or during apply fail without replacing existing files', async () => {
  for (const mutate of [
    f => writeFileSync(f.opaque, 'changed'),
    f => writeFileSync(f.settings, '{"version":1,"settings":{"wakePreset":"changed"}}'),
    f => { mkdirSync(f.options.backup); writeFileSync(join(f.options.backup, 'keep'), 'keep') },
    f => { mkdirSync(join(f.project, '.baton', 'issues'), { recursive: true }); writeFileSync(join(f.project, '.baton', 'issues', 'i1.json'), 'keep') },
  ]) {
    const f = fixture(), plan = planStrictImport(f.options); mutate(f)
    assert.throws(() => applyStrictImport(plan, { offline: true, inventoryComplete: true, approval: plan.reviewDigest }))
    assert.equal(existsSync(f.options.target), false)
  }
  for (const phase of ['backup', 'before-verify', 'before-ready']) {
    const f = fixture(), plan = planStrictImport(f.options)
    const result = applyStrictImport(plan, { offline: true, inventoryComplete: true, approval: plan.reviewDigest, onStage(stage) {
      if (stage === phase) writeFileSync(f.opaque, `${readFileSync(f.opaque, 'utf8')} `)
    } })
    assert.match(result.error, /changed/)
    assert.equal(existsSync(join(f.options.target, 'ready.json')), false)
    if (existsSync(f.options.target)) await assert.rejects(createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN))
  }
})

test('interruption leaves a persistent target or project intent and cannot open the strict backend', async () => {
  for (const phase of ['intent', 'project', 'before-verify', 'before-ready']) {
    const f = fixture(), plan = planStrictImport(f.options)
    const result = applyStrictImport(plan, { offline: true, inventoryComplete: true, approval: plan.reviewDigest, onStage(stage) {
      if (stage === phase) throw new Error(`interrupted at ${phase}`)
    } })
    assert.match(result.error, /interrupted/)
    assert.equal(existsSync(join(f.options.target, 'ready.json')), false)
    await assert.rejects(createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN))
    assert.equal(existsSync(join(f.options.target, 'intent.json')), true)
    if (phase === 'project' || phase === 'before-verify') assert.ok(new ProjectFiles(f.project).readIntent())
    assert.deepEqual(readFileSync(join(f.options.backup, 'rules', 'r-1.json')), readFileSync(f.opaque))
  }
})

test('strict target owner excludes competing startup through ready and uncertain activation', async () => {
  for (const phase of ['intent', 'before-ready', 'ready', 'activated']) {
    const f = fixture(), plan = planStrictImport(f.options), opens = []
    const result = applyStrictImport(plan, { offline: true, inventoryComplete: true, approval: plan.reviewDigest, onStage(stage) {
      if (stage === phase) {
        opens.push(createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN))
        if (phase === 'ready' || phase === 'activated') throw new Error(`interrupted at ${phase}`)
      }
    } })
    assert.equal(opens.length, 1)
    await assert.rejects(opens[0], { code: 'OWNER_EXISTS' })
    if (phase === 'ready' || phase === 'activated') {
      assert.equal(result.readyMayExist, true)
      assert.equal(result.readyPublished, false)
      assert.equal(result.targetLockMayRemain, true)
      await assert.rejects(createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN), { code: 'OWNER_EXISTS' })
    } else {
      assert.equal(result.error, null)
      const domain = await createStrictStorageDomain(f.options.target).open(WORKBENCH_DOMAIN)
      await domain.close()
    }
  }
})

test('rejects nested or aliased source, target, backup, workspace and lock', () => {
  const f = fixture()
  for (const options of [
    { ...f.options, target: join(f.source, 'target') },
    { ...f.options, backup: f.options.target },
    { ...f.options, domainLock: join(f.project, 'lock') },
    { ...f.options, domainLock: `${f.source}.json` },
    { ...f.options, domainLock: `${f.options.target}.json` },
    { ...f.options, backup: `${f.source}.json` },
    { ...f.options, backup: `${f.options.target}.strict-import-intent.json` },
    { ...f.options, workspaces: [f.root] },
    { ...f.options, offline: false },
  ]) assert.throws(() => planStrictImport(options))
})
