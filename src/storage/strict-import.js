// Offline only. Stop all writers and Git synchronization before planning or applying.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { acquireDomainOwner } from './domain-owner.js'
import { planMigration } from './migration.js'
import { ProjectFiles } from './project-files.js'
import { TABLES } from './store.js'

const names = Object.values(TABLES).sort()
const keyPattern = /^[a-zA-Z0-9_-]+$/
const sha256 = data => createHash('sha256').update(data).digest('hex')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const same = (a, b) => a.dev === b.dev && a.ino === b.ino
const inside = (root, path) => { const r = relative(root, path); return r === '' || (r !== '..' && !r.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(r)) }
const overlap = (a, b) => inside(a, b) || inside(b, a)
const describe = error => `${error.code ?? 'ERROR'}: ${error.message}`

function canonicalDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) throw new Error(`expected normalized absolute path: ${path}`)
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) throw new Error(`expected canonical real directory: ${path}`)
  return path
}
function futurePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || dirname(path) === path) throw new Error(`expected normalized absolute path: ${path}`)
  canonicalDirectory(dirname(path))
  return path
}
function absent(path) {
  try { lstatSync(path); return false } catch (error) { if (error.code === 'ENOENT') return true; throw error }
}
function readRegular(path) {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink()) throw new Error(`not a regular file: ${path}`)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !same(before, opened)) throw new Error(`file changed: ${path}`)
    const bytes = readFileSync(fd), after = lstatSync(path, { bigint: true })
    if (!after.isFile() || after.isSymbolicLink() || !same(opened, after)) throw new Error(`file changed: ${path}`)
    return bytes
  } finally { closeSync(fd) }
}
function readOptional(path) {
  try { return readRegular(path) } catch (error) { if (error.code === 'ENOENT') return undefined; throw error }
}
function sourceInventory(source) {
  canonicalDirectory(source)
  const snapshot = [], manifest = Object.create(null), issueWorkspaces = []
  const entries = readdirSync(source).sort()
  for (const entry of entries) if (!names.includes(entry)) throw new Error(`unrecognized source entry: ${join(source, entry)}`)
  for (const table of names) {
    const rows = Object.create(null); manifest[table] = rows
    if (!entries.includes(table)) continue
    const dir = join(source, table)
    canonicalDirectory(dir)
    snapshot.push([table, 'directory'])
    for (const filename of readdirSync(dir).sort()) {
      const key = filename.endsWith('.json') ? filename.slice(0, -5) : ''
      if (!keyPattern.test(key)) throw new Error(`invalid physical key: ${join(dir, filename)}`)
      const file = join(dir, filename), raw = readRegular(file)
      let doc
      try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) } catch { throw new Error(`invalid JSON or UTF-8: ${file}`) }
      if (!object(doc) || doc.version !== 1 || !object(doc.record) || Object.keys(doc).some(key => key !== 'version' && key !== 'record')) throw new Error(`invalid per-record envelope: ${file}`)
      if (table === 'meta' && (key === 'projectStorageMigration' || key === 'projectStorageV1' || doc.record?.value?.kind === 'projectWrite')) throw new Error(`existing project migration marker or intent: ${file}`)
      if (table === 'issues' && typeof doc.record.issue?.workspacePath === 'string') issueWorkspaces.push(doc.record.issue.workspacePath)
      rows[key] = sha256(raw)
      snapshot.push([`${table}/${filename}`, rows[key]])
    }
  }
  return { snapshot, manifest, issueWorkspaces }
}
function dependencySnapshot() {
  const dir = dirname(fileURLToPath(import.meta.url))
  // Snapshot keys are part of the recorded manifest; only the file locations moved.
  const sources = {
    'strict-import.js': 'strict-import.js',
    'migration.js': 'migration.js',
    'strict-storage.js': 'strict-storage.js',
    'store.js': 'store.js',
    'project-files.js': 'project-files.js',
    'issue.js': '../domain/issue.js',
    'settings.js': 'settings.js',
    'domain-owner.js': 'domain-owner.js',
  }
  return Object.fromEntries(Object.entries(sources).map(([name, path]) => [name, sha256(readRegular(join(dir, path)))]))
}
function projectControl(project) {
  const agents = join(project, '.agents')
  if (!absent(agents)) canonicalDirectory(agents)
  const root = join(project, '.baton')
  if (absent(root)) return { state: 'absent', snapshot: [], controls: [] }
  const snapshot = [], controls = []
  function visit(dir, prefix = '') {
    canonicalDirectory(dir)
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), rel = prefix ? `${prefix}/${name}` : name
      const st = lstatSync(path)
      if (st.isSymbolicLink()) throw new Error(`symlink in project storage: ${path}`)
      if (st.isDirectory()) { snapshot.push([rel, 'directory']); visit(path, rel) }
      else if (st.isFile()) snapshot.push([rel, sha256(readRegular(path))])
      else throw new Error(`unsupported project storage entry: ${path}`)
      if (name === 'intent.json' || name === 'owner.lock' || name.endsWith('.lock') || name.endsWith('.lock.reclaim') || name.includes('.tmp-') || name.startsWith('.pending-')) controls.push(rel)
    }
  }
  visit(root)
  return { state: 'present', snapshot, controls }
}
function inspectProjects(plan, projects) {
  const errors = [], controls = [], inputs = [], operations = []
  for (const project of projects) {
    const control = projectControl(project)
    controls.push({ project, ...control })
    if (control.controls.length) errors.push(`project has pending control files: ${project}: ${control.controls.join(', ')}`)
  }
  for (const input of plan.settingsInputs) {
    const raw = readOptional(input.file), digest = raw === undefined ? null : sha256(raw)
    if (digest !== input.hash) throw new Error(`project settings changed: ${input.file}`)
    inputs.push({ file: input.file, hash: digest })
  }
  for (const op of plan.operations) {
    const raw = readOptional(op.file), currentHash = raw === undefined ? null : sha256(raw), outputHash = sha256(op.text)
    const status = raw === undefined ? 'new' : raw.equals(Buffer.from(op.text)) ? 'identical' : 'conflict'
    if (status !== op.status) throw new Error(`project destination changed: ${op.file}`)
    if (!absent(`${op.file}.lock`)) errors.push(`project destination lock exists: ${op.file}.lock`)
    operations.push({ project: op.project, kind: op.kind, id: op.id ?? null, origin: op.origin, file: op.file, status, currentHash, outputHash, inputHash: op.inputHash ?? null })
  }
  return { inputs, operations, controls, errors }
}

// planMigration takes the same lock itself. Its complete result is checked again
// under our owner before any apply writes; the lock is never re-entered.
function withInventory({ source, target, backup, workspaces = [], domainLock, offline = false }, use) {
  if (!offline) throw new Error('explicit offline acknowledgement is required')
  source = canonicalDirectory(source)
  target = futurePath(target); backup = futurePath(backup); domainLock = futurePath(domainLock)
  if (!Array.isArray(workspaces)) throw new Error('workspaces must be an array')
  const declared = [...new Set(workspaces.map(canonicalDirectory))].sort()
  const first = sourceInventory(source)
  const discovered = first.issueWorkspaces.map(canonicalDirectory)
  const projects = [...new Set([...declared, ...discovered])].sort()
  const paths = [source, target, backup, ...projects]
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    if (overlap(paths[i], paths[j])) throw new Error(`paths overlap: ${paths[i]} and ${paths[j]}`)
  }
  const intent = `${target}.strict-import-intent.json`, sourceSibling = `${source}.json`, targetSibling = `${target}.json`
  if (paths.some(path => inside(path, domainLock)) || [intent, sourceSibling, targetSibling].includes(domainLock)) throw new Error('domain lock overlaps a source, destination or control path')
  if ([intent, sourceSibling, targetSibling].some(path => paths.some(root => root === path || inside(root, path)))) throw new Error('source, destination and control paths overlap')
  if (new Set([intent, sourceSibling, targetSibling]).size !== 3) throw new Error('source, destination and control paths overlap')
  const blockers = []
  const initialDependencies = dependencySnapshot()
  const migration = planMigration({ source, workspaces: declared, domainLock, offline: true })
  const owner = acquireDomainOwner(domainLock)
  let result, failure
  try {
    owner.verify()
    const before = sourceInventory(source), dependencies = dependencySnapshot()
    if (JSON.stringify(before.snapshot) !== JSON.stringify(first.snapshot) || JSON.stringify(before.snapshot) !== JSON.stringify(migration.sourceSnapshot) || JSON.stringify(dependencies) !== JSON.stringify(initialDependencies)) throw new Error('source or dependency changed during inventory')
    const reported = [...new Set(migration.operations.map(op => op.project).concat(migration.settingsInputs.map(input => dirname(dirname(input.file)))))].sort()
    if (JSON.stringify(projects) !== JSON.stringify(reported)) throw new Error('workspace inventory changed during planning')
    for (const error of migration.errors) blockers.push({ code: 'MIGRATION', message: error })
    for (const path of [target, backup, intent]) if (!absent(path)) blockers.push({ code: 'PATH_EXISTS', message: `path already exists: ${path}` })
    if (!absent(`${target}.json`)) blockers.push({ code: 'TARGET_SIBLING', message: `target sibling exists: ${target}.json` })
    const project = inspectProjects(migration, projects)
    for (const error of project.errors) blockers.push({ code: 'PROJECT_CONTROL', message: error })
    const manifest = { version: 1, domain: 'baton', tables: before.manifest }
    manifest.tables.meta.projectStorageV1 = sha256(migration.markerText)
    const end = sourceInventory(source)
    if (JSON.stringify(end.snapshot) !== JSON.stringify(before.snapshot) || JSON.stringify(dependencySnapshot()) !== JSON.stringify(dependencies)) throw new Error('source or dependency changed during inventory')
    const secondProject = inspectProjects(migration, projects)
    if (JSON.stringify(project) !== JSON.stringify(secondProject)) throw new Error('project changed during inventory')
    owner.verify()
    const review = { version: 1, source, target, backup, intent, domainLock, declaredWorkspaces: declared, workspaces: projects, sourceSnapshot: before.snapshot, manifest, settingsInputs: project.inputs, projectOperations: project.operations, projectControls: project.controls, cutoffSeq: migration.cutoffSeq, markerHash: sha256(migration.markerText), dependencies, blockers }
    result = { mode: 'dry-run', ...review, reviewDigest: sha256(JSON.stringify(review)), notes: [...migration.notes.filter(note => !note.startsWith('Other legacy tables')), 'All legacy domain rows are copied unchanged; the source is not modified.', 'The external domain lock coordinates cooperating source operators; the strict target has its own owner.lock, held through ready publication.', 'Do not point the runtime at the strict target until ready has been published and import has succeeded.', 'All writers and Git synchronization must remain stopped; this inventory is not an atomic multi-file snapshot.', 'Review this plan and supply its digest as explicit approval; inventory completeness cannot be verified automatically.'] }
    if (use) result = use({ plan: result, migration, owner })
  } catch (error) { failure = error } finally {
    try { owner.release() } catch (error) { if (failure) failure.message += `; lock release failed: ${describe(error)}`; else failure = error }
  }
  if (failure) throw failure
  return result
}

/** Inventory only; an operator must review it before supplying its digest. */
export function planStrictImport(options) {
  return withInventory(options)
}

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { if (!fstatSync(fd).isDirectory()) throw new Error(`not a directory: ${path}`); fsyncSync(fd) } finally { closeSync(fd) }
}
function createDirectory(path) {
  mkdirSync(path, { mode: 0o700 })
  canonicalDirectory(path)
  syncDirectory(dirname(path))
}
function ensureDirectory(path) {
  if (absent(path)) createDirectory(path)
  else canonicalDirectory(path)
}
function exclusive(path, bytes) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
  syncDirectory(dirname(path))
  if (!readRegular(path).equals(Buffer.from(bytes))) throw new Error(`verification failed: ${path}`)
}
// Publish an already-fsynced sibling using link, which never replaces an existing file.
function publish(path, bytes, tempDir = dirname(path)) {
  const temp = join(tempDir, `.pending-strict-import-${randomUUID()}`)
  let created = false
  try {
    exclusive(temp, bytes); created = true
    linkSync(temp, path)
    syncDirectory(dirname(path))
    if (!readRegular(path).equals(Buffer.from(bytes))) throw new Error(`verification failed: ${path}`)
  } finally {
    if (created) { unlinkSync(temp); syncDirectory(tempDir) }
  }
}
function copyInventory(source, destination, snapshot) {
  createDirectory(destination)
  for (const [name, expected] of snapshot) {
    const path = join(destination, name)
    if (expected === 'directory') createDirectory(path)
    else {
      const bytes = readRegular(join(source, name))
      if (sha256(bytes) !== expected) throw new Error(`source changed: ${name}`)
      exclusive(path, bytes)
    }
  }
  if (JSON.stringify(sourceInventory(destination).snapshot) !== JSON.stringify(snapshot)) throw new Error(`copy verification failed: ${destination}`)
}
function checkProjects(plan, migration) {
  const project = inspectProjects(migration, plan.workspaces)
  if (JSON.stringify(project.inputs) !== JSON.stringify(plan.settingsInputs) || JSON.stringify(project.operations) !== JSON.stringify(plan.projectOperations) || JSON.stringify(project.controls) !== JSON.stringify(plan.projectControls) || project.errors.length) throw new Error('project changed since review')
}
function expectedProjects(plan, migration) {
  const expected = new Map(plan.projectControls.map(item => [item.project, new Map(item.snapshot)]))
  for (const op of migration.operations) {
    if (op.status !== 'new') continue
    const entries = expected.get(op.project)
    if (op.kind !== 'settings') entries.set(op.kind, 'directory')
    entries.set(relative(join(op.project, '.baton'), op.file), sha256(op.text))
  }
  return expected
}
function verifyProjects(plan, migration, expected, active) {
  for (const input of plan.settingsInputs) {
    const bytes = readOptional(input.file)
    if ((bytes === undefined ? null : sha256(bytes)) !== input.hash) throw new Error(`project settings changed: ${input.file}`)
  }
  for (const op of migration.operations) if (!readRegular(op.file).equals(Buffer.from(op.text))) throw new Error(`project output changed: ${op.file}`)
  for (const control of plan.projectControls) {
    const current = projectControl(control.project)
    const entries = new Map(current.snapshot)
    if (active.has(control.project)) {
      entries.delete('owner.lock'); entries.delete('intent.json')
    }
    const wanted = expected.get(control.project)
    if (JSON.stringify([...entries].sort()) !== JSON.stringify([...wanted].sort())) throw new Error(`project contents changed: ${control.project}`)
    const shouldExist = control.state === 'present' || wanted.size > 0 || active.has(control.project)
    if ((current.state === 'present') !== shouldExist) throw new Error(`project directory changed: ${control.project}`)
  }
}
function verifyBackup(plan) {
  const inventory = sourceInventorySubset(plan.backup)
  if (JSON.stringify(inventory) !== JSON.stringify(plan.sourceSnapshot)) throw new Error('backup changed')
  const inputs = plan.settingsInputs.filter(input => input.hash !== null)
  const dir = join(plan.backup, 'project-settings')
  if (!inputs.length) {
    if (!absent(dir)) throw new Error('unexpected settings backup')
    return
  }
  canonicalDirectory(dir)
  const index = inputs.map(input => ({ source: input.file, file: `${sha256(input.file)}.json`, hash: input.hash }))
  if (JSON.stringify(JSON.parse(readRegular(join(dir, 'index.json')))) !== JSON.stringify(index)) throw new Error('settings backup index changed')
  if (JSON.stringify(readdirSync(dir).sort()) !== JSON.stringify(['index.json', ...index.map(item => item.file)].sort())) throw new Error('settings backup contents changed')
  for (const item of index) if (sha256(readRegular(join(dir, item.file))) !== item.hash) throw new Error(`settings backup changed: ${item.source}`)
}
function sourceInventorySubset(root) {
  // Exclude only the importer-owned settings backup directory from the source image.
  const entries = readdirSync(root)
  for (const entry of entries) if (entry !== 'project-settings' && !names.includes(entry)) throw new Error(`unexpected backup entry: ${entry}`)
  const snapshot = []
  for (const name of names) {
    if (!entries.includes(name)) continue
    const dir = canonicalDirectory(join(root, name))
    snapshot.push([name, 'directory'])
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.json') || !keyPattern.test(file.slice(0, -5))) throw new Error(`unexpected backup row: ${file}`)
      snapshot.push([`${name}/${file}`, sha256(readRegular(join(dir, file)))])
    }
  }
  return snapshot
}
function verifyTarget(target, manifest, controls = []) {
  canonicalDirectory(target)
  const expectedNames = new Set(['owner.lock', 'manifest.json', ...controls, ...names.filter(name => Object.keys(manifest.tables[name]).length)])
  const actualNames = readdirSync(target).sort()
  if (JSON.stringify(actualNames) !== JSON.stringify([...expectedNames].sort())) throw new Error('target contents changed')
  if (JSON.stringify(JSON.parse(readRegular(join(target, 'manifest.json')))) !== JSON.stringify(manifest)) throw new Error('target manifest changed')
  for (const name of names) {
    const rows = manifest.tables[name], keys = Object.keys(rows).sort()
    if (!keys.length) continue
    const dir = canonicalDirectory(join(target, name))
    if (JSON.stringify(readdirSync(dir).sort()) !== JSON.stringify(keys.map(key => `${key}.json`).sort())) throw new Error(`target table changed: ${name}`)
    for (const key of keys) if (sha256(readRegular(join(dir, `${key}.json`))) !== rows[key]) throw new Error(`target row changed: ${name}/${key}`)
  }
}

/** Offline import of one reviewed, conflict-free source. Not a cross-file transaction. */
export function applyStrictImport(reviewed, { offline = false, inventoryComplete = false, approval, onStage } = {}) {
  if (offline !== true || inventoryComplete !== true) throw new Error('explicit offline and inventory acknowledgement is required')
  if (!reviewed || !Array.isArray(reviewed.blockers) || reviewed.blockers.length || typeof approval !== 'string' || !/^[a-f0-9]{64}$/.test(approval) || approval !== reviewed.reviewDigest) throw new Error('an approved blocker-free review digest is required')
  const { mode, reviewDigest, notes, ...review } = reviewed
  if (mode !== 'dry-run' || sha256(JSON.stringify(review)) !== approval) throw new Error('reviewed plan was changed')
  if (onStage !== undefined && typeof onStage !== 'function') throw new Error('onStage must be a function')
  const stage = name => { if (onStage) onStage(name) }
  return withInventory({ source: review.source, target: review.target, backup: review.backup, workspaces: review.declaredWorkspaces, domainLock: review.domainLock, offline: true }, ({ plan, migration, owner }) => {
    if (plan.blockers.length || plan.reviewDigest !== approval || JSON.stringify(plan) !== JSON.stringify(reviewed)) throw new Error('plan changed since review; repeat dry-run')
    const report = { backup: null, target: null, completed: [], error: null, readyPublished: false, readyMayExist: false, targetLockMayRemain: false }
    const projectOwners = new Map(), intents = new Map()
    let targetOwner
    try {
      owner.verify()
      checkProjects(plan, migration)
      copyInventory(plan.source, plan.backup, plan.sourceSnapshot)
      report.backup = plan.backup
      const presentSettings = plan.settingsInputs.filter(input => input.hash !== null)
      if (presentSettings.length) {
        const settingsDir = join(plan.backup, 'project-settings')
        createDirectory(settingsDir)
        const index = []
        for (const input of presentSettings) {
          const bytes = readRegular(input.file)
          if (sha256(bytes) !== input.hash) throw new Error(`project settings changed: ${input.file}`)
          const name = `${sha256(input.file)}.json`
          exclusive(join(settingsDir, name), bytes)
          index.push({ source: input.file, file: name, hash: input.hash })
        }
        exclusive(join(settingsDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
      }
      stage('backup')
      if (JSON.stringify(sourceInventory(plan.source).snapshot) !== JSON.stringify(plan.sourceSnapshot) || JSON.stringify(dependencySnapshot()) !== JSON.stringify(plan.dependencies)) throw new Error('source or dependencies changed after backup')
      checkProjects(plan, migration)
      createDirectory(plan.target); report.target = plan.target
      targetOwner = acquireDomainOwner(join(plan.target, 'owner.lock'))
      const targetIntent = join(plan.target, 'intent.json')
      exclusive(targetIntent, `${JSON.stringify({ version: 1, kind: 'strict-import', approval })}\n`)
      stage('intent')
      for (const project of [...new Set(migration.operations.filter(op => op.status === 'new').map(op => op.project))].sort()) {
        owner.verify(); targetOwner.verify()
        const files = new ProjectFiles(project)
        files.acquireProjectOwner(); projectOwners.set(project, files)
        const token = files.beginIntent({ eventId: `strict-import-${approval}`, localEventId: `strict-import-${approval}`, type: 'strict-import', createdAt: Date.now(), subject: null })
        intents.set(project, token)
      }
      const expected = expectedProjects(plan, migration)
      // All project intents are durable before any output is published.
      for (const op of migration.operations) {
        owner.verify(); targetOwner.verify()
        const files = projectOwners.get(op.project)
        if (files) files.verifyProjectOwner()
        if (op.status === 'new') {
          ensureDirectory(join(op.project, '.baton'))
          if (op.kind !== 'settings') ensureDirectory(dirname(op.file))
          publish(op.file, op.text)
          report.completed.push(op.file)
        } else if (!readRegular(op.file).equals(Buffer.from(op.text))) throw new Error(`project destination changed: ${op.file}`)
        stage('project')
      }
      for (const [table, rows] of Object.entries(plan.manifest.tables)) {
        if (!Object.keys(rows).length) continue
        const dir = join(plan.target, table); createDirectory(dir)
        for (const [key, hash] of Object.entries(rows)) {
          const bytes = table === 'meta' && key === 'projectStorageV1' ? Buffer.from(migration.markerText) : readRegular(join(plan.source, table, `${key}.json`))
          if (sha256(bytes) !== hash) throw new Error(`source changed: ${table}/${key}`)
          exclusive(join(dir, `${key}.json`), bytes)
        }
      }
      exclusive(join(plan.target, 'manifest.json'), `${JSON.stringify(plan.manifest, null, 2)}\n`)
      stage('before-verify')
      if (JSON.stringify(sourceInventory(plan.source).snapshot) !== JSON.stringify(plan.sourceSnapshot) || JSON.stringify(dependencySnapshot()) !== JSON.stringify(plan.dependencies) || !absent(`${plan.source}.json`) || !absent(`${plan.target}.json`)) throw new Error('source, sibling or dependencies changed')
      verifyBackup(plan)
      verifyProjects(plan, migration, expected, projectOwners)
      for (const [project, files] of projectOwners) { files.verifyProjectOwner(); files.endIntent(intents.get(project)) }
      for (const files of projectOwners.values()) files.releaseProjectOwner()
      projectOwners.clear()
      verifyProjects(plan, migration, expected, projectOwners)
      owner.verify(); targetOwner.verify()
      if (!readRegular(targetIntent).equals(Buffer.from(`${JSON.stringify({ version: 1, kind: 'strict-import', approval })}\n`))) throw new Error('target intent changed')
      verifyTarget(plan.target, plan.manifest, ['intent.json'])
      stage('before-ready')
      // The durable intent prevents strict open until ready is fully verified.
      owner.verify(); targetOwner.verify()
      verifyTarget(plan.target, plan.manifest, ['intent.json'])
      verifyProjects(plan, migration, expected, projectOwners)
      verifyBackup(plan)
      if (JSON.stringify(sourceInventory(plan.source).snapshot) !== JSON.stringify(plan.sourceSnapshot) || JSON.stringify(dependencySnapshot()) !== JSON.stringify(plan.dependencies) || !absent(`${plan.source}.json`) || !absent(`${plan.target}.json`)) throw new Error('source or dependencies changed before ready')
      report.readyMayExist = true
      publish(join(plan.target, 'ready.json'), `${JSON.stringify({ version: 1, domain: 'baton', layout: 'per-record' })}\n`, dirname(plan.target))
      stage('ready')
      owner.verify(); targetOwner.verify()
      verifyTarget(plan.target, plan.manifest, ['intent.json', 'ready.json'])
      if (!readRegular(targetIntent).equals(Buffer.from(`${JSON.stringify({ version: 1, kind: 'strict-import', approval })}\n`))) throw new Error('target intent changed')
      unlinkSync(targetIntent); syncDirectory(plan.target)
      stage('activated')
      owner.verify(); targetOwner.verify()
      verifyTarget(plan.target, plan.manifest, ['ready.json'])
      report.readyPublished = true
    } catch (error) {
      report.error = `${describe(error)}; inspect backup, target, project outputs and intent/locks before recovery; publication may be partial`
    } finally {
      // Never clear project intents after failure. An interrupted project remains unavailable.
      for (const files of projectOwners.values()) {
        try { files.releaseProjectOwner() } catch (error) { report.error = [report.error, `project owner release failed: ${describe(error)}`].filter(Boolean).join('; ') }
      }
      if (targetOwner && report.error && report.readyMayExist) {
        report.targetLockMayRemain = true
        report.error += '; ready may exist and target lock is retained for inspection'
      } else if (targetOwner) {
        try { targetOwner.release() } catch (error) {
          report.targetLockMayRemain = error.lockMayRemain ?? true
          report.error = [report.error, `target owner release failed: ${describe(error)}`].filter(Boolean).join('; ')
        }
      }
    }
    return report
  })
}
