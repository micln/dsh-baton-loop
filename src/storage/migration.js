// Offline only. Stop all Baton/DSH writers before planning or applying.
// Usage: node migration.js --source /absolute/path/to/baton
// The operator must stop every writer and must not restart an old version after cutover.
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, cpSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateRecord } from './project-files.js'
import { acquireDomainOwner } from './domain-owner.js'
import { normalizeSettings, projectFields } from './settings.js'
import { TASK_STATES } from '../domain/issue.js'

const ID = /^[A-Za-z0-9_-]{1,200}$/
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const serial = value => `${JSON.stringify(value, null, 2)}\n`
const errorText = error => `${error.code ?? 'ERROR'}: ${error.message}`

function regular(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`not a regular file: ${file}`)
  return readFileSync(file)
}
function maybe(file) {
  try { return regular(file) } catch (error) { if (error.code === 'ENOENT') return undefined; throw error }
}
function realDirectory(path) {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`not a real directory: ${path}`)
}
function snapshot(root) {
  const result = []
  function visit(dir, prefix = '') {
    realDirectory(dir)
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name), rel = prefix ? `${prefix}/${name}` : name
      const stat = lstatSync(file)
      if (stat.isSymbolicLink()) throw new Error(`symlink in source: ${file}`)
      if (stat.isDirectory()) { result.push([rel, 'directory']); visit(file, rel) }
      else if (stat.isFile()) result.push([rel, hash(regular(file))])
      else throw new Error(`unsupported source entry: ${file}`)
    }
  }
  visit(root)
  return result
}
// The migration-owned control records do not change the legacy input identity.
function sourceIdentity(root) {
  return snapshot(root).filter(([name]) => name !== 'meta' && name !== 'meta/projectStorageMigration.json' && name !== 'meta/projectStorageV1.json')
}
function checkLegacySibling(source, errors) {
  const file = `${source}.json`
  try {
    lstatSync(file)
    errors.push(`${file}: legacy whole-unit file exists; inspect and convert it offline before migration`)
  } catch (error) {
    if (error.code !== 'ENOENT') errors.push(`${file}: cannot inspect legacy whole-unit file: ${errorText(error)}`)
  }
}
function table(root, name, errors) {
  const dir = join(root, name)
  try { realDirectory(dir) } catch (error) {
    if (error.code !== 'ENOENT') errors.push(`${dir}: ${errorText(error)}`)
    return []
  }
  const rows = []
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name)
    try {
      if (!name.endsWith('.json')) throw new Error('unexpected non-JSON entry')
      const doc = JSON.parse(regular(file).toString('utf8'))
      if (!object(doc) || doc.version !== 1 || !object(doc.record)) throw new Error('invalid per-record envelope')
      rows.push({ file, row: doc.record })
    } catch (error) { errors.push(`${file}: ${errorText(error)}`) }
  }
  return rows
}
function cleanIssue(issue) {
  const { workspacePath, workspaceId, workspaceTitle, cwd, ...record } = issue
  return record
}
function targetStatus(file, text) {
  const existing = maybe(file)
  if (!existing) return 'new'
  return existing.toString('utf8') === text ? 'identical' : 'conflict'
}

function canonicalLock(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || dirname(path) === path || realpathSync(dirname(path)) !== dirname(path)) throw new Error('domainLock must be a normalized absolute path in an existing canonical directory')
  return path
}

/** Produce a plan while holding the same local domain owner lock as the runtime. */
export function planMigration({ source, workspaces = [], domainLock, offline = false, quarantine = false }) {
  if (typeof quarantine !== 'boolean') throw new Error('quarantine must be boolean')
  if (!offline) throw new Error('explicit offline acknowledgement is required')
  domainLock = canonicalLock(domainLock)
  const owner = acquireDomainOwner(domainLock)
  let failure
  try {
    owner.verify()
    const plan = planUnderOwner({ source, workspaces, domainLock, quarantine })
    owner.verify()
    return plan
  } catch (error) { failure = error; throw error } finally {
    try { owner.release() } catch (error) {
      if (failure) failure.message += `; domain owner release failed: ${errorText(error)} (lockMayRemain=${error.lockMayRemain}, commitUncertain=${error.commitUncertain})`
      else throw error
    }
  }
}

function planUnderOwner({ source, workspaces = [], domainLock, quarantine = false }) {
  if (typeof source !== 'string' || !isAbsolute(source)) throw new Error('source must be an explicit absolute path')
  realDirectory(source)
  source = realpathSync(source)
  const lockRelative = relative(source, domainLock)
  if (lockRelative === '' || (!lockRelative.startsWith('..') && !isAbsolute(lockRelative))) throw new Error('domain lock must be outside the source directory')
  const errors = [], operations = [], notes = [], quarantined = []
  // The JSON backend can bootstrap from this sibling when no table is initialized.
  // Refuse it even after partial initialization: its remaining data is ambiguous.
  checkLegacySibling(source, errors)
  const knownTables = new Set(['issues', 'tasks', 'log', 'meta', 'cursors', 'claims', 'dead', 'decisions', 'rules', 'dedupe'])
  const entries = readdirSync(source)
  for (const name of entries) if (!knownTables.has(name)) errors.push(`${join(source, name)}: unrecognized source entry`)
  for (const name of knownTables) if (!entries.includes(name)) notes.push(`Legacy table ${name}: absent (may be an empty lazy table); confirm source is complete`)
  const sourceSnapshot = snapshot(source)
  const issues = table(source, 'issues', errors)
  const tasks = table(source, 'tasks', errors)
  const events = table(source, 'log', errors)
  const meta = table(source, 'meta', errors)
  const cursors = table(source, 'cursors', errors)
  const claims = table(source, 'claims', errors)
  const dead = table(source, 'dead', errors)
  for (const name of ['decisions', 'rules', 'dedupe']) table(source, name, errors)
  if (claims.length) errors.push('claims exist: inspect and resolve the legacy runtime state before cutover')
  if (dead.length && !quarantine) errors.push('dead/failed records exist: inspect and resolve them before cutover')
  const seqs = events.map(({ row }) => row.event?.seq)
  let cutoffSeq = 0
  if (seqs.some(seq => !Number.isSafeInteger(seq) || seq < 1) || new Set(seqs).size !== seqs.length) errors.push('invalid or duplicate legacy event sequence')
  else cutoffSeq = Math.max(0, ...seqs)
  const seqRow = meta.find(({ file }) => basename(file) === 'seq.json')
  if (!seqRow && events.length) errors.push('legacy sequence counter is missing while log contains events')
  if (seqRow && (!Number.isSafeInteger(seqRow.row.value) || seqRow.row.value < cutoffSeq)) errors.push('legacy sequence counter is invalid or behind the log')
  if (seqRow) cutoffSeq = Math.max(cutoffSeq, Number.isSafeInteger(seqRow.row.value) ? seqRow.row.value : 0)
  for (const subscription of ['projection', 'dispatch']) {
    const row = cursors.find(({ file }) => basename(file) === `${subscription}.json`)
    const cursor = row?.row.seq ?? 0
    if (!Number.isSafeInteger(cursor) || cursor < 0 || events.some(({ row }) => row.event?.seq > cursor)) errors.push(`${subscription} cursor has pending or invalid events`)
    if (Number.isSafeInteger(cursor) && cursor > 0 && (!seqRow || !Number.isSafeInteger(seqRow.row.value) || cursor > seqRow.row.value)) {
      errors.push(`${subscription} cursor exceeds the verified legacy sequence counter or the counter is missing`)
    }
  }
  const issueProjects = new Map(), taskProjects = new Map(), taskIssues = new Map(), standaloneTasks = new Map(), seenTasks = new Set(), projects = new Set()
  if (!Array.isArray(workspaces)) throw new Error('workspaces must be an array of explicit absolute paths')
  for (const workspace of workspaces) {
    try {
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) throw new Error('workspace must be an absolute path')
      realDirectory(workspace)
      const root = realpathSync(workspace)
      if (root === source || (!relative(source, root).startsWith('..') && relative(source, root) !== '')) throw new Error('workspace must not be inside source')
      projects.add(root)
    } catch (error) { errors.push(`${workspace}: ${errorText(error)}`) }
  }
  notes.push('Workspace registry is not queried; supply every additional workspace explicitly to inspect settings-only projects.')
  function add(project, kind, id, record, origin) {
    if (!ID.test(id ?? '')) { errors.push(`${origin}: invalid ${kind} id`); return }
    try { validateRecord(kind, id, record) } catch (error) { errors.push(`${origin}: ${errorText(error)}`); return }
    const file = join(project, '.baton', kind, `${id}.json`)
    operations.push({ project, kind, id, origin, file, text: serial({ version: 1, record }) })
  }
  for (const { file, row } of issues) {
    const issue = row.issue
    try {
      if (!object(issue) || typeof issue.id !== 'string' || !ID.test(issue.id)) throw new Error('invalid issue record')
      validateRecord('issues', issue.id, cleanIssue(issue))
      if (typeof issue.workspacePath !== 'string' || !isAbsolute(issue.workspacePath)) throw new Error('issue has no explicit absolute workspacePath')
      realDirectory(issue.workspacePath)
      const root = realpathSync(issue.workspacePath)
      if (root === source || (!relative(source, root).startsWith('..') && relative(source, root) !== '')) throw new Error('workspace must not be inside source')
      if (issueProjects.has(issue.id)) throw new Error(`duplicate issue id ${issue.id}`)
      issueProjects.set(issue.id, root); projects.add(root)
      add(root, 'issues', issue.id, cleanIssue(issue), file)
    } catch (error) { errors.push(`${file}: ${errorText(error)}`) }
  }
  for (const { file, row } of tasks) {
    const task = row.task
    if (!object(task) || typeof task.id !== 'string' || !ID.test(task.id)) {
      errors.push(`${file}: task id or issueId is invalid/unmapped`); continue
    }
    if (seenTasks.has(task.id)) { errors.push(`${file}: duplicate task id ${task.id}`); continue }
    seenTasks.add(task.id)
    if (task.issueId === undefined || task.issueId === null) {
      if (!quarantine) { errors.push(`${file}: task id or issueId is invalid/unmapped`); continue }
      try {
        // Validate the complete legacy record except the intentionally absent link.
        if (!TASK_STATES.includes(task.state)) throw new Error('invalid state')
        validateRecord('tasks', task.id, { ...task, issueId: 'validation-only' })
        standaloneTasks.set(task.id, file)
        quarantined.push({ kind: 'task', file, id: task.id, reason: 'standalone task without issueId; retained locally only' })
      } catch (error) { errors.push(`${file}: invalid standalone task: ${errorText(error)}`) }
      continue
    }
    if (typeof task.issueId !== 'string' || !issueProjects.has(task.issueId)) {
      errors.push(`${file}: task id or issueId is invalid/unmapped`); continue
    }
    const root = issueProjects.get(task.issueId)
    const invalidFields = []
    if (task.mode !== 'fresh' && task.mode !== 'reuse') invalidFields.push('mode')
    if (typeof task.prompt !== 'string') invalidFields.push('prompt')
    if (invalidFields.length) {
      errors.push(`${file}: project ${root}: task ${task.id} has missing or invalid ${invalidFields.join(', ')}; legacy record retained`)
      continue
    }
    try { validateRecord('tasks', task.id, task) } catch (error) { errors.push(`${file}: project ${root}: ${errorText(error)}`); continue }
    if (taskProjects.has(task.id)) { errors.push(`${file}: duplicate task id ${task.id}`); continue }
    taskProjects.set(task.id, root)
    taskIssues.set(task.id, task.issueId)
    add(root, 'tasks', task.id, task, file)
  }
  for (const { file, row } of issues) {
    if (!object(row.issue) || !Array.isArray(row.issue.tasks)) continue
    for (const taskId of row.issue.tasks) {
      if (taskIssues.get(taskId) !== row.issue.id) errors.push(`${file}: issue task ${taskId} is missing or belongs to a different issue`)
    }
  }
  const mappedEvents = [], eventIds = new Map(), allEvents = new Map()
  for (const { file, row } of events) {
    const event = row.event
    if (!object(event) || typeof event.id !== 'string' || !event.id || !Number.isSafeInteger(event.seq)) { errors.push(`${file}: invalid event id or seq`); continue }
    if (allEvents.has(event.id)) { errors.push(`${file}: duplicate legacy event id ${event.id}`); continue }
    allEvents.set(event.id, { file, event })
    const refs = []
    if (event.payload?.issueId !== undefined) refs.push(['issue', event.payload.issueId])
    if (event.payload?.taskId !== undefined) refs.push(['task', event.payload.taskId])
    if (event.subject?.kind === 'issue' || event.subject?.kind === 'task') refs.push([event.subject.kind, event.subject.id])
    if (quarantine && (refs.length === 0 || refs.every(([kind, id]) => kind === 'task' && standaloneTasks.has(id) && id === refs[0][1]))) {
      try {
        if (event.eventId !== undefined && event.eventId !== event.id) throw new Error('eventId conflicts with legacy id')
        if (['legacy', 'sharedCausationId', 'sharedCorrelationId', 'stableId'].some(key => Object.hasOwn(event, key))) throw new Error('migration metadata conflicts with existing event fields')
        for (const key of ['causationId', 'correlationId']) if (event[key] != null && (typeof event[key] !== 'string' || !event[key])) throw new Error(`invalid ${key}`)
        const stableId = `legacy_${hash(JSON.stringify(event))}`
        validateRecord('events', stableId, { ...event, id: stableId, eventId: event.id, stableId, legacy: { scope: 'source-local', id: event.id, seq: event.seq, causationId: event.causationId ?? null, correlationId: event.correlationId ?? null, references: {} } })
        quarantined.push({ kind: 'event', file, id: event.id, seq: event.seq, reason: refs.length ? `event references standalone task ${refs[0][1]}; retained locally only` : 'event has no issue or task association; retained locally only' })
      } catch (error) { errors.push(`${file}: invalid unassociated event: ${errorText(error)}`) }
      continue
    }
    const referencedIssues = new Set(refs.flatMap(([kind, id]) => kind === 'issue' ? [id] : taskIssues.has(id) ? [taskIssues.get(id)] : []))
    const mapped = new Set()
    let bad = refs.length === 0 || referencedIssues.size > 1
    for (const [kind, id] of refs) {
      const project = (kind === 'issue' ? issueProjects : taskProjects).get(id)
      if (!project) bad = true
      else mapped.add(project)
    }
    if (bad || mapped.size !== 1) { errors.push(`${file}: event association missing, unknown, or ambiguous`); continue }
    if (event.eventId !== undefined && event.eventId !== event.id) { errors.push(`${file}: eventId conflicts with legacy id`); continue }
    if (eventIds.has(event.id)) { errors.push(`${file}: duplicate legacy event id ${event.id}`); continue }
    const stableId = `legacy_${hash(JSON.stringify(event))}`
    const item = { event, file, stableId, project: [...mapped][0] }
    mappedEvents.push(item)
    eventIds.set(event.id, item)
  }
  if (quarantine) for (const { file, row } of dead) {
    const match = /^(projection|dispatch)-(\d+)\.json$/.exec(basename(file))
    const seq = match ? Number(match[2]) : NaN
    const cursor = match ? cursors.find(item => basename(item.file) === `${match[1]}.json`)?.row.seq : undefined
    const linked = events.filter(item => item.row.event?.seq === seq)
    if (!match || !Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(row.attempts) || row.attempts < 3 || typeof row.lastError !== 'string' || typeof row.at !== 'number' || !Number.isFinite(row.at) || !Number.isSafeInteger(cursor) || cursor < cutoffSeq || linked.length !== 1) {
      errors.push(`${file}: invalid or unacknowledged dead letter; cannot quarantine`); continue
    }
    const event = linked[0].row.event
    const refs = []
    if (event.payload?.issueId !== undefined) refs.push(['issue', event.payload.issueId])
    if (event.payload?.taskId !== undefined) refs.push(['task', event.payload.taskId])
    if (event.subject?.kind === 'issue' || event.subject?.kind === 'task') refs.push([event.subject.kind, event.subject.id])
    const issueIds = [...new Set(refs.flatMap(([kind, id]) => kind === 'issue' && issueProjects.has(id) ? [id] : kind === 'task' && taskIssues.has(id) ? [taskIssues.get(id)] : []))]
    quarantined.push({ kind: 'dead', file, id: basename(file, '.json'), seq, eventId: event.id, issueIds, reason: 'acknowledged dead letter; side effects unknown and must be isolated before cutover' })
  }
  for (const { event, file, stableId, project } of mappedEvents) {
    if (['legacy', 'sharedCausationId', 'sharedCorrelationId', 'stableId'].some(key => Object.hasOwn(event, key))) {
      errors.push(`${file}: migration metadata conflicts with existing event fields`); continue
    }
    const record = { ...event, id: stableId, eventId: event.id, stableId,
      legacy: { scope: 'source-local', id: event.id, seq: event.seq, causationId: event.causationId ?? null, correlationId: event.correlationId ?? null, references: {} } }
    for (const [key, shared] of [['causationId', 'sharedCausationId'], ['correlationId', 'sharedCorrelationId']]) {
      const value = event[key]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string' || !value) { errors.push(`${file}: invalid ${key}`); continue }
      const referenced = eventIds.get(value)
      const status = !referenced ? 'unresolved' : referenced.project === project ? 'mapped' : 'cross-project'
      record.legacy.references[key] = status
      if (status === 'mapped') record[shared] = referenced.stableId
      else notes.push(`${file}: ${key} is ${status}; retained as a source-local legacy reference`)
    }
    add(project, 'events', stableId, record, file)
  }
  for (const { file, row } of meta) {
    if (basename(file) === 'settingsGlobal.json') {
      if (!object(row.value)) errors.push(`${file}: invalid global settings`)
      else notes.push(`Global settings remain in the original domain: ${file}`)
    }
  }
  const settingsInputs = []
  for (const project of [...projects].sort()) {
    const file = join(project, '.agents', 'baton-loop.json')
    try {
      const raw = maybe(file)
      settingsInputs.push({ file, hash: raw ? hash(raw) : null })
      if (raw) {
        const doc = JSON.parse(raw.toString('utf8'))
        if (!object(doc) || doc.version !== 1 || !object(doc.settings)) throw new Error('invalid project settings')
        const normalized = normalizeSettings(doc.settings)
        const allowed = new Set(projectFields())
        if (Object.keys(doc.settings).some(key => !allowed.has(key) || !Object.hasOwn(normalized, key) || JSON.stringify(doc.settings[key]) !== JSON.stringify(normalized[key]))) throw new Error('unsupported or invalid project settings')
        operations.push({ project, kind: 'settings', origin: file, file: join(project, '.baton', 'settings.json'), text: serial(doc), inputHash: hash(raw) })
      }
    } catch (error) { errors.push(`${file}: ${errorText(error)}`) }
  }
  const seen = new Set()
  for (const op of operations) {
    if (seen.has(op.file)) { errors.push(`${op.file}: duplicate destination`); continue }
    seen.add(op.file)
    try {
      // Refuse symlinked destination directories, even during dry-run.
      for (const dir of [join(op.project, '.baton'), ...(op.kind === 'settings' ? [] : [dirname(op.file)])]) {
        try { realDirectory(dir) } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      op.status = targetStatus(op.file, op.text)
      if (op.status === 'conflict') errors.push(`${op.file}: target conflict`)
    } catch (error) { errors.push(`${op.file}: ${errorText(error)}`) }
  }
  const intent = join(source, 'meta', 'projectStorageMigration.json')
  const intentData = { version: 1, sourceSnapshotHash: hash(JSON.stringify(sourceIdentity(source))), planHash: hash(JSON.stringify({ operations: operations.map(({ status, ...op }) => op), settingsInputs, cutoffSeq, quarantine, quarantined })) }
  const intentText = serial({ version: 1, record: { value: intentData } })
  try { if (targetStatus(intent, intentText) === 'conflict') errors.push(`${intent}: another or changed migration is in progress`) }
  catch (error) { errors.push(`${intent}: ${errorText(error)}`) }
  const marker = join(source, 'meta', 'projectStorageV1.json')
  const markerText = serial({ version: 1, record: { value: { version: 1, legacyCutover: true, cutoffSeq } } })
  try {
    const status = targetStatus(marker, markerText)
    if (status === 'conflict') errors.push(`${marker}: cutover marker conflicts`)
    if (status === 'identical' && operations.some(op => op.status !== 'identical')) errors.push('cutover marker exists but migration targets do not match')
  } catch (error) { errors.push(`${marker}: ${errorText(error)}`) }
  notes.push('Dry-run does not modify business data, but creates and releases the domain owner lock.')
  notes.push('Stop all source and target writers and Git synchronization, including older versions and other machines; local locks cannot stop uncooperative writers.')
  notes.push('The operator must supply exactly the runtime domain lock path; the tool cannot verify the runtime configuration.')
  notes.push('Other legacy tables and global settings remain in the source and backup; they are not imported.')
  notes.push('File and directory fsync is requested; hardware, filesystem and operating-system power-loss guarantees still apply.')
  if (quarantine) notes.push('Quarantine is plan-only: complete source must be retained locally; dead-letter side effects require separate verified isolation before cutover.')
  const approval = hash(JSON.stringify({ source, domainLock, workspaces, sourceSnapshot, settingsInputs, operations, cutoffSeq, quarantine, quarantined, errors }))
  return { source, domainLock, workspaces: [...workspaces], sourceSnapshot, settingsInputs, operations, cutoffSeq, quarantineMode: quarantine, quarantine: quarantined, intent, intentText, marker, markerText, approval, errors, notes }
}

function syncPath(path) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
function syncTree(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (lstatSync(path).isDirectory()) syncTree(path)
    else syncPath(path)
  }
  syncPath(dir)
}
function ensureDirectory(path) {
  let created = false
  try { mkdirSync(path); created = true } catch (error) { if (error.code !== 'EEXIST') throw error }
  realDirectory(path)
  if (created) syncPath(dirname(path))
}

function lock(file) {
  const fd = openSync(file, 'wx', 0o600)
  try { writeFileSync(fd, `${process.pid}\n`) } finally { closeSync(fd) }
  return () => unlinkSync(file)
}
function publish(op) {
  if (op.kind !== 'marker') {
    ensureDirectory(join(op.project, '.baton'))
    if (op.kind !== 'settings') ensureDirectory(dirname(op.file))
  }
  const unlock = lock(`${op.file}.lock`)
  let temp, published = false, failure
  try {
    const status = targetStatus(op.file, op.text)
    if (status === 'identical') return 'identical'
    if (status !== 'new') throw new Error(`target conflict: ${op.file}`)
    temp = `${op.file}.tmp-${randomUUID()}`
    writeFileSync(temp, op.text, { flag: 'wx', mode: 0o600 })
    syncPath(temp)
    linkSync(temp, op.file) // atomic create, never replaces a racing target
    published = true
    syncPath(dirname(op.file))
    if (regular(op.file).toString('utf8') !== op.text) throw new Error(`verification failed: ${op.file}`)
    return 'created'
  } catch (error) {
    if (published) error.message += ` (possibly committed: ${op.file})`
    failure = error
    throw error
  } finally {
    const cleanup = []
    if (temp) { try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') cleanup.push(errorText(error)) } }
    try { unlock() } catch (error) { cleanup.push(errorText(error)) }
    if (cleanup.length) {
      const message = `cleanup failed for ${op.file}${published ? ' (possibly committed)' : ''}: ${cleanup.join('; ')}`
      if (failure) failure.message += `; ${message}`
      else throw new Error(message)
    }
  }
}

/** Apply only an explicitly reviewed plan, with offline acknowledgement. */
export function applyMigration(plan, { offline = false, inventoryComplete = false, approval } = {}) {
  if (!offline || !inventoryComplete) throw new Error('explicit offline and inventory acknowledgement is required')
  if (!plan || plan.errors?.length) throw new Error('migration plan has errors; nothing was written')
  if (plan.quarantineMode || plan.quarantine?.length) throw new Error('quarantine plans are read-only; isolation and cutover require a separate audited mechanism')
  if (typeof approval !== 'string' || approval !== plan.approval) throw new Error('approval from a reviewed dry-run is required')
  const report = { backup: null, completed: [], error: null }
  let unlock, owner
  try {
    const domainLock = canonicalLock(plan.domainLock)
    if (domainLock !== plan.domainLock) throw new Error('domain lock path changed since dry-run')
    owner = acquireDomainOwner(domainLock)
    owner.verify()
    unlock = lock(`${plan.source}.migration.lock`)
    if (JSON.stringify(snapshot(plan.source)) !== JSON.stringify(plan.sourceSnapshot)) throw new Error('source changed since dry-run')
    // Re-plan under lock; never trust caller-modified operations or stale target checks.
    const fresh = planUnderOwner({ source: plan.source, workspaces: plan.workspaces, domainLock })
    owner.verify()
    if (fresh.errors.length || fresh.approval !== approval || JSON.stringify(fresh.operations) !== JSON.stringify(plan.operations) || JSON.stringify(fresh.settingsInputs) !== JSON.stringify(plan.settingsInputs)) throw new Error(`plan changed: ${fresh.errors.join('; ')}`)
    const backup = `${plan.source}.migration-backup-${randomUUID()}`
    cpSync(plan.source, backup, { recursive: true, errorOnExist: true, force: false })
    report.backup = backup
    for (const [index, input] of fresh.settingsInputs.entries()) {
      if (input.hash === null) continue
      if (hash(regular(input.file)) !== input.hash) throw new Error(`settings changed: ${input.file}`)
      const saved = join(backup, `migration-settings-${index}.json`)
      copyFileSync(input.file, saved, constants.COPYFILE_EXCL)
      if (hash(regular(saved)) !== input.hash) throw new Error(`settings backup verification failed: ${input.file}`)
    }
    const backupSnapshot = snapshot(backup).filter(([name]) => !/^migration-settings-\d+\.json$/.test(name))
    if (JSON.stringify(backupSnapshot) !== JSON.stringify(plan.sourceSnapshot) || JSON.stringify(snapshot(plan.source)) !== JSON.stringify(plan.sourceSnapshot)) throw new Error('source or backup verification failed')
    syncTree(backup)
    syncPath(dirname(backup))
    owner.verify()
    ensureDirectory(dirname(fresh.intent))
    try { report.completed.push({ file: fresh.intent, status: publish({ project: fresh.source, kind: 'marker', file: fresh.intent, text: fresh.intentText }) }) }
    catch (error) { report.completed.push({ file: fresh.intent, status: 'possibly-committed' }); throw error }
    for (const op of fresh.operations) {
      owner.verify()
      if (op.inputHash && hash(regular(op.origin)) !== op.inputHash) throw new Error(`settings changed: ${op.origin}`)
      try { report.completed.push({ file: op.file, status: publish(op) }) }
      catch (error) { report.completed.push({ file: op.file, status: 'possibly-committed' }); throw error }
    }
    if (hash(JSON.stringify(sourceIdentity(plan.source))) !== JSON.parse(fresh.intentText).record.value.sourceSnapshotHash) throw new Error('source changed during migration')
    const legacyErrors = []
    checkLegacySibling(plan.source, legacyErrors)
    if (legacyErrors.length) throw new Error(legacyErrors.join('; '))
    for (const input of fresh.settingsInputs) {
      const current = maybe(input.file)
      if ((current ? hash(current) : null) !== input.hash) throw new Error(`settings changed during migration: ${input.file}`)
    }
    for (const op of fresh.operations) {
      if (targetStatus(op.file, op.text) !== 'identical') throw new Error(`target verification failed: ${op.file}`)
    }
    owner.verify()
    ensureDirectory(dirname(fresh.marker))
    try { report.completed.push({ file: fresh.marker, status: publish({ project: fresh.source, kind: 'marker', file: fresh.marker, text: fresh.markerText }) }) }
    catch (error) { report.completed.push({ file: fresh.marker, status: 'possibly-committed' }); throw error }
    owner.verify()
    if (targetStatus(fresh.intent, fresh.intentText) !== 'identical') throw new Error('migration intent changed; manual recovery required')
    unlinkSync(fresh.intent)
    syncPath(dirname(fresh.intent))
    report.completed.push({ file: fresh.intent, status: 'cleared' })
  } catch (error) { report.error = errorText(error) } finally {
    if (unlock) {
      try { unlock() } catch (error) { report.error = [report.error, `lock cleanup failed: ${errorText(error)}`].filter(Boolean).join('; ') }
    }
    if (owner) {
      try { owner.release() } catch (error) { report.error = [report.error, `domain owner release failed: ${errorText(error)} (lockMayRemain=${error.lockMayRemain}, commitUncertain=${error.commitUncertain})`].filter(Boolean).join('; ') }
    }
  }
  return report
}

function displayPlan(plan) {
  return { ...plan, operations: plan.operations.map(({ text, ...operation }) => ({ ...operation, outputHash: hash(text) })) }
}

function main(args) {
  let source, approve, domainLock
  const workspaces = []
  let apply = false, offline = false, inventoryComplete = false, quarantine = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--source' && !source && args[i + 1] && !args[i + 1].startsWith('--')) source = args[++i]
    else if (arg === '--workspace' && args[i + 1] && !args[i + 1].startsWith('--')) workspaces.push(args[++i])
    else if (arg === '--domain-lock' && !domainLock && args[i + 1] && !args[i + 1].startsWith('--')) domainLock = args[++i]
    else if (arg === '--approve' && !approve && args[i + 1] && /^[a-f0-9]{64}$/.test(args[i + 1])) approve = args[++i]
    else if (arg === '--apply' && !apply) apply = true
    else if (arg === '--offline' && !offline) offline = true
    else if (arg === '--quarantine' && !quarantine) quarantine = true
    else if (arg === '--inventory-complete' && !inventoryComplete) inventoryComplete = true
    else throw new Error('usage: node migration.js --source /absolute/path --domain-lock /absolute/lock/path --offline [--workspace /absolute/path ...] [--apply --inventory-complete --approve <dry-run approval>]')
  }
  if (!source || !domainLock || !offline || (!apply && (approve || inventoryComplete))) throw new Error('usage: node migration.js --source /absolute/path --domain-lock /absolute/lock/path --offline [--workspace /absolute/path ...] [--apply --inventory-complete --approve <dry-run approval>]')
  if (apply && quarantine) throw new Error('--quarantine is plan-only; apply is prohibited')
  const plan = planMigration({ source, workspaces, domainLock, offline, quarantine })
  if (!apply) { console.log(JSON.stringify({ mode: 'dry-run', ...displayPlan(plan) }, null, 2)); return plan.errors.length ? 1 : 0 }
  if (!offline || !inventoryComplete || approve !== plan.approval) throw new Error('apply requires --offline, --inventory-complete (confirming the chosen source and all workspaces), and the approval hash from an unchanged, reviewed dry-run')
  const result = applyMigration(plan, { offline, inventoryComplete, approval: approve })
  console.log(JSON.stringify({ mode: 'apply', plan: displayPlan(plan), result }, null, 2))
  return result.error ? 1 : 0
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = main(process.argv.slice(2)) } catch (error) { console.error(errorText(error)); process.exitCode = 1 }
}
