import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, lstatSync, linkSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, fstatSync, fsyncSync, unlinkSync, writeFileSync, fchmodSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ISSUE_STATES, LEGACY_ISSUE_STATES, TASK_STATES } from '../domain/issue.js'
import { replaceFileSync, syncDirectory } from './fsync-directory.js'

const KINDS = new Set(['issues', 'tasks', 'events'])
const ID = /^[A-Za-z0-9_-]{1,200}$/
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))

function problem(code, message) {
  return Object.assign(new Error(message), { code })
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeId = value => typeof value === 'string' && ID.test(value)
const optional = (record, key, check) => !Object.hasOwn(record, key) || check(record[key])
const nullableString = value => value === null || typeof value === 'string'
const number = value => typeof value === 'number' && Number.isFinite(value)
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string')

export function validateRecord(kind, id, record) {
  if (!KINDS.has(kind)) throw problem('INVALID_KIND', `invalid kind: ${kind}`)
  if (!safeId(id)) throw problem('INVALID_ID', `invalid id: ${id}`)
  let valid = object(record) && record.id === id
  if (valid && kind === 'issues') {
    valid = (ISSUE_STATES.includes(record.state) || Object.hasOwn(LEGACY_ISSUE_STATES, record.state)) &&
      typeof record.title === 'string' && typeof record.body === 'string' && strings(record.labels) &&
      Array.isArray(record.tasks) && record.tasks.every(safeId) &&
      Array.isArray(record.comments) && record.comments.every(comment => object(comment) &&
        typeof comment.id === 'string' && typeof comment.actor === 'string' && typeof comment.body === 'string' &&
        optional(comment, 'ts', number) && optional(comment, 'seq', number)) &&
      Number.isSafeInteger(record.wakeCount) && record.wakeCount >= 0 &&
      Object.hasOwn(record, 'assignee') && nullableString(record.assignee) &&
      optional(record, 'autoAssign', value => typeof value === 'boolean') &&
      optional(record, 'useWorktree', value => typeof value === 'boolean') &&
      optional(record, 'worktree', value => object(value) && ['path', 'branch', 'base'].every(key => typeof value[key] === 'string')) &&
      ['assignee', 'mainSessionId', 'leadSessionId', 'sessionOrigin', 'phase', 'acceptedBy', 'blockedReason', 'resumeState', 'createdBy', 'closedBy', 'closedNote']
        .every(key => optional(record, key, nullableString)) &&
      ['createdAt', 'updatedAt', 'acceptedAt', 'blockedAt', 'closedAt'].every(key => optional(record, key, value => value === null || number(value)))
  }
  if (valid && kind === 'tasks') {
    valid = TASK_STATES.includes(record.state) && safeId(record.issueId) &&
      (record.mode === 'fresh' || record.mode === 'reuse') && typeof record.prompt === 'string' &&
      ['preset', 'sessionId', 'sessionOrigin', 'result'].every(key => optional(record, key, nullableString)) &&
      optional(record, 'summary', value => typeof value === 'string') &&
      ['createdAt', 'updatedAt', 'wakeSeq'].every(key => optional(record, key, number)) &&
      optional(record, 'initiator', value => value === null || (object(value) &&
        ['sessionId', 'agentId'].every(key => optional(value, key, nullableString))))
  }
  if (valid && kind === 'events') {
    const nonempty = value => typeof value === 'string' && value.trim() !== ''
    const legacy = record.legacy
    const migrated = object(legacy) && legacy.scope === 'source-local' && nonempty(legacy.id) &&
      Number.isSafeInteger(legacy.seq) && legacy.seq > 0 && record.eventId === legacy.id &&
      record.stableId === id && record.seq === legacy.seq && object(legacy.references) &&
      nullableString(legacy.causationId) && nullableString(legacy.correlationId)
    valid = ['type', 'source', 'partition'].every(key => nonempty(record[key])) && number(record.ts) &&
      optional(record, 'depth', value => Number.isSafeInteger(value) && value >= 0) &&
      optional(record, 'seq', value => Number.isSafeInteger(value) && value > 0) &&
      optional(record, 'legacy', () => migrated) &&
      (migrated && (record.payload === undefined || record.payload === null) ||
        record.payload !== null && typeof record.payload === 'object') &&
      (record.subject === undefined || migrated && record.subject === null ||
        object(record.subject) && ['issue', 'task', 'session', 'external'].includes(record.subject.kind) && nonempty(record.subject.id))
  }
  if (!valid) throw problem('INVALID_RECORD', `invalid record for ${kind}/${id}`)
  return clone(record)
}

function validateIntent(value) {
  if (!object(value) || value.version !== 1 || typeof value.token !== 'string' || !value.token ||
      typeof value.eventId !== 'string' || !value.eventId || typeof value.localEventId !== 'string' || !value.localEventId ||
      typeof value.type !== 'string' || !value.type || !number(value.createdAt) ||
      !(value.subject === null || (object(value.subject) && typeof value.subject.kind === 'string' && value.subject.kind && safeId(value.subject.id)))) {
    throw problem('INVALID_INTENT', 'invalid project intent')
  }
  return clone(value)
}

function parse(text, kind, id) {
  const value = JSON.parse(text)
  if (!object(value) || value.version !== 1) throw problem('INVALID_RECORD', `invalid version for ${kind}/${id}`)
  return validateRecord(kind, id, value.record)
}

function directory(path, create) {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw problem('UNSAFE_PATH', `not a real directory: ${path}`)
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error
    let created = false
    try { mkdirSync(path); created = true } catch (e) { if (e.code !== 'EEXIST') throw e }
    if (created) syncDirectory(dirname(path))
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw problem('UNSAFE_PATH', `not a real directory: ${path}`)
  }
}

// Serialize stale-lock recovery separately: two reclaimers must never unlink a
// newly acquired lock. A crashed reclaimer requires manual inspection/removal.
function reclaim(lock) {
  const guard = `${lock}.reclaim`
  let fd
  try { fd = openSync(guard, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
  try {
    let owner
    try { owner = JSON.parse(readFileSync(lock, 'utf8')) } catch { return false }
    if (owner?.host !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.token !== 'string') return false
    try { process.kill(owner.pid, 0); return false } catch (error) {
      if (error.code !== 'ESRCH') return false
    }
    // The guard is respected by every reclaimer, and the dead owner cannot
    // release its lock; other writers cannot acquire until it is removed.
    unlinkSync(lock)
    return true
  } finally {
    closeSync(fd)
    unlinkSync(guard)
  }
}

function contents(path) {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink()) throw problem('UNSAFE_PATH', `not a regular file: ${path}`)
    return { text: readFileSync(path, 'utf8'), mode: stat.mode & 0o777 }
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Synchronous per-project files. A scan or read establishes the write baseline. */
export class ProjectFiles {
  constructor(root) {
    if (typeof root !== 'string' || !root) throw problem('INVALID_ROOT', 'project root is required')
    this.root = realpathSync(resolve(root))
    directory(this.root, false)
    this.baselines = new Map()
    this.values = new Map()
    this.scanned = new Set()
    const stat = lstatSync(this.root)
    this.directories = new Map([[this.root, { dev: stat.dev, ino: stat.ino }]])
  }

  checkDirectory(path, create) {
    try {
      directory(path, create && !this.directories.has(path))
      const stat = lstatSync(path)
      const previous = this.directories.get(path)
      if (previous && (previous.dev !== stat.dev || previous.ino !== stat.ino)) throw problem('CHANGED_DIRECTORY', `previously observed directory was replaced: ${path}`)
      this.directories.set(path, { dev: stat.dev, ino: stat.ino })
    } catch (error) {
      if (error.code === 'ENOENT' && this.directories.has(path)) throw problem('MISSING_DIRECTORY', `previously observed directory is missing: ${path}`)
      throw error
    }
  }

  path(kind, id, create = false) {
    if (!KINDS.has(kind)) throw problem('INVALID_KIND', `invalid kind: ${kind}`)
    if (id !== undefined && (typeof id !== 'string' || !ID.test(id))) throw problem('INVALID_ID', `invalid id: ${id}`)
    this.checkDirectory(this.root, false)
    const base = join(this.root, '.baton')
    this.checkDirectory(base, create)
    const dir = join(base, kind)
    this.checkDirectory(dir, create)
    return id === undefined ? dir : join(dir, `${id}.json`)
  }

  acquireProjectOwner() {
    if (this.owner) throw problem('OWNER_EXISTS', 'project owner already acquired')
    const file = join(dirname(this.intentPath(true)), 'owner.lock')
    const token = randomUUID()
    let fd, stat, created = false
    try {
      try { fd = openSync(file, 'wx', 0o600) } catch (error) {
        if (error.code !== 'EEXIST') throw error
        // A process that exits without disposing (the panel's restart does
        // exactly that) leaves this marker behind. Reclaim it only when the
        // recorded pid is gone on this host — the record locks already follow
        // this rule, and without it one forced exit makes the whole project
        // unreadable until a human deletes the file.
        if (!reclaim(file)) throw problem('OWNER_EXISTS', `project already owned: ${file}`)
        try { fd = openSync(file, 'wx', 0o600) } catch (retry) {
          if (retry.code === 'EEXIST') throw problem('OWNER_EXISTS', `project already owned: ${file}`)
          throw retry
        }
      }
      created = true
      stat = fstatSync(fd)
      writeFileSync(fd, `${JSON.stringify({ version: 1, token, pid: process.pid, host: hostname() }, null, 2)}\n`)
      fsyncSync(fd)
      closeSync(fd)
      fd = undefined
      syncDirectory(dirname(file))
      const owner = JSON.parse(contents(file).text)
      const disk = lstatSync(file)
      if (owner.token !== token || disk.dev !== stat.dev || disk.ino !== stat.ino) throw problem('OWNER_CONFLICT', `project ownership changed: ${file}`)
      this.owner = { file, token, dev: stat.dev, ino: stat.ino }
      return token
    } catch (error) {
      // A created ownership marker is deliberately retained on every failure.
      // Its state is unknown and must be inspected, never guessed or stolen.
      if (fd !== undefined) { try { closeSync(fd) } catch (closeError) { error.closeError = closeError.message } }
      if (created) { error.commitUncertain = true; error.path = file }
      throw error
    }
  }

  verifyProjectOwner() {
    const owner = this.owner
    if (!owner) throw problem('OWNER_CONFLICT', 'project owner is not held by this instance')
    this.intentPath()
    let current, stat
    try { stat = lstatSync(owner.file); current = JSON.parse(contents(owner.file).text) } catch {
      throw problem('OWNER_CONFLICT', `project ownership cannot be verified: ${owner.file}`)
    }
    if (stat.dev !== owner.dev || stat.ino !== owner.ino || current?.token !== owner.token) throw problem('OWNER_CONFLICT', `project ownership changed: ${owner.file}`)
    return true
  }

  releaseProjectOwner() {
    this.verifyProjectOwner()
    const owner = this.owner
    let removed = false
    try {
      unlinkSync(owner.file)
      removed = true
      syncDirectory(dirname(owner.file))
      this.owner = undefined
    } catch (error) {
      if (removed) { error.commitUncertain = true; error.path = owner.file }
      throw error
    }
  }

  intentPath(create = false) {
    this.checkDirectory(this.root, false)
    const base = join(this.root, '.baton')
    this.checkDirectory(base, create)
    return join(base, 'intent.json')
  }

  readIntent() {
    let file
    try { file = this.intentPath() } catch (error) {
      if (error.code === 'ENOENT') return undefined
      throw error
    }
    return this.withIntentGuard(file, () => this.readIntentFile(file))
  }

  readIntentFile(file) {
    const current = contents(file)
    this.intentPath()
    return current ? validateIntent(JSON.parse(current.text)) : undefined
  }

  // A short-lived guard serializes both begin and end. Never reclaim it
  // automatically: a crashed owner must be inspected by a human.
  withIntentGuard(file, operation) {
    const guard = `${file}.lock`
    let fd, stat, result, failure
    try { fd = openSync(guard, 'wx', 0o600) } catch (error) {
      if (error.code === 'EEXIST') throw problem('LOCKED', `project intent is locked: ${guard}`)
      throw error
    }
    try {
      stat = fstatSync(fd)
      writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token: randomUUID() }))
      closeSync(fd)
      fd = undefined
      result = operation(() => {
        const current = lstatSync(guard)
        if (!stat || current.dev !== stat.dev || current.ino !== stat.ino) throw problem('LOCKED', `project intent guard changed: ${guard}`)
      })
    } catch (error) { failure = error } finally {
      if (!stat && fd !== undefined) { try { stat = fstatSync(fd) } catch (error) { failure ??= error } }
      if (fd !== undefined) { try { closeSync(fd) } catch (error) { failure ??= error } }
      try {
        const current = lstatSync(guard)
        if (stat && current.dev === stat.dev && current.ino === stat.ino) unlinkSync(guard)
      } catch (error) { if (error.code !== 'ENOENT') failure ??= error }
    }
    if (failure) throw failure
    return result
  }

  syncIntentDirectory() {
    syncDirectory(join(this.root, '.baton'))
  }

  beginIntent(info) {
    const file = this.intentPath(true)
    let installed = false
    try {
      return this.withIntentGuard(file, checkGuard => {
        const token = randomUUID()
        const intent = validateIntent({ ...info, version: 1, token })
        const temp = `${file}.tmp-${randomUUID()}`
        let fd, created = false, failure
        try {
          fd = openSync(temp, 'wx', 0o600)
          created = true
          writeFileSync(fd, `${JSON.stringify(intent, null, 2)}\n`)
          fsyncSync(fd)
          closeSync(fd)
          fd = undefined
          this.intentPath()
          checkGuard()
          try { linkSync(temp, file) } catch (error) {
            if (error.code === 'EEXIST') throw problem('INTENT_EXISTS', `project intent already exists: ${file}`)
            throw error
          }
          installed = true
          this.syncIntentDirectory()
          unlinkSync(temp)
          created = false
          if (this.readIntentFile(file)?.token !== token) throw problem('VERIFY_FAILED', `project intent did not read back: ${file}`)
        } catch (error) { failure = error } finally {
          if (fd !== undefined) { try { closeSync(fd) } catch (error) { failure ??= error } }
          if (created) { try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') failure ??= error } }
        }
        if (failure) throw failure
        return token
      })
    } catch (failure) {
      if (installed) {
        failure.commitUncertain = true
        failure.path = file
        failure.message = `${failure.message} (intent may be installed; inspect ${file})`
      }
      throw failure
    }
  }

  endIntent(token) {
    const file = this.intentPath()
    let removed = false
    try {
      return this.withIntentGuard(file, checkGuard => {
        const intent = this.readIntentFile(file)
        if (!intent || typeof token !== 'string' || token !== intent.token) throw problem('INTENT_CONFLICT', 'project intent token does not match')
        checkGuard()
        unlinkSync(file)
        removed = true
        this.syncIntentDirectory()
      })
    } catch (failure) {
      if (removed) {
        failure.commitUncertain = true
        failure.path = file
        failure.message = `${failure.message} (intent may be removed; inspect ${file})`
      }
      throw failure
    }
  }

  key(kind, id) { return `${kind}/${id}` }

  read(kind, id) {
    const key = this.key(kind, id)
    let file
    try { file = this.path(kind, id) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      // Validate even when the directory does not exist.
      if (!KINDS.has(kind)) throw problem('INVALID_KIND', `invalid kind: ${kind}`)
      if (typeof id !== 'string' || !ID.test(id)) throw problem('INVALID_ID', `invalid id: ${id}`)
      this.baselines.set(key, undefined)
      this.values.delete(key)
      return undefined
    }
    const current = contents(file)
    this.path(kind, id)
    if (!current) {
      this.baselines.set(key, undefined)
      this.values.delete(key)
      return undefined
    }
    try {
      const record = parse(current.text, kind, id)
      this.baselines.set(key, current.text)
      this.values.set(key, clone(record))
      return clone(record)
    } catch (error) {
      error.record = clone(this.values.get(key))
      throw error
    }
  }

  scan(kind) {
    const oldValues = new Map(this.values)
    const oldBaselines = new Map(this.baselines)
    const failed = error => {
      this.values = oldValues
      this.baselines = oldBaselines
      const records = new Map([...oldValues].filter(([key]) => key.startsWith(`${kind}/`)).map(([key, value]) => [key.slice(kind.length + 1), clone(value)]))
      return { records, errors: [{ kind, id: undefined, message: error.message, code: error.code }] }
    }
    let dir, names
    try {
      dir = this.path(kind)
      names = readdirSync(dir).filter(name => name.endsWith('.json')).sort()
      this.path(kind)
    } catch (error) {
      if (error.code === 'ENOENT') {
        // Distinguish an uninitialized directory from one lost during readdir.
        try { this.path(kind) } catch (check) {
          if (check.code === 'MISSING_DIRECTORY') return failed(check)
          if (check.code !== 'ENOENT') throw check
        }
        this.scanned.add(kind)
        return { records: new Map(), errors: [] }
      }
      if (error.code === 'INVALID_KIND' || error.code === 'INVALID_ID') throw error
      return failed(error)
    }
    const records = new Map()
    const errors = []
    const seen = new Set()
    for (const name of names) {
      const id = name.slice(0, -5)
      seen.add(id)
      try {
        const value = this.read(kind, id)
        if (value !== undefined) records.set(id, value)
      } catch (error) {
        if (error.code === 'MISSING_DIRECTORY' || error.code === 'CHANGED_DIRECTORY') return failed(error)
        const value = this.values.get(this.key(kind, id))
        if (value !== undefined) records.set(id, clone(value))
        errors.push({ kind, id, message: error.message, code: error.code ?? 'INVALID_JSON' })
      }
    }
    try { this.path(kind) } catch (error) { return failed(error) }
    for (const key of this.values.keys()) {
      if (key.startsWith(`${kind}/`) && !seen.has(key.slice(kind.length + 1))) {
        this.values.delete(key)
        this.baselines.set(key, undefined)
      }
    }
    this.scanned.add(kind)
    return { records, errors }
  }

  write(kind, id, value) {
    const key = this.key(kind, id)
    const file = this.path(kind, id, true)
    if (!this.baselines.has(key) && !this.scanned.has(kind)) throw problem('NO_BASELINE', `read or scan before writing ${key}`)
    const text = `${JSON.stringify({ version: 1, record: value }, null, 2)}\n`
    const record = parse(text, kind, id)
    const lock = `${file}.lock`
    let fd
    try { fd = openSync(lock, 'wx', 0o600) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!reclaim(lock)) throw problem('LOCKED', `record is locked: ${key}`)
      try { fd = openSync(lock, 'wx', 0o600) } catch (retry) {
        if (retry.code === 'EEXIST') throw problem('LOCKED', `record is locked: ${key}`)
        throw retry
      }
    }
    let lockStat, temp, installed = false, failure, result
    try {
      lockStat = fstatSync(fd)
      const token = randomUUID()
      writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), token }))
      closeSync(fd)
      fd = undefined
      const current = contents(file)
      if (current?.text !== this.baselines.get(key)) throw problem('CONFLICT', `file changed since last read: ${key}`)
      if (current) {
        const backup = `${file}.backup-${randomUUID()}`
        copyFileSync(file, backup, constants.COPYFILE_EXCL)
        // Windows rejects FlushFileBuffers on read-only handles; keep the
        // backup writable long enough to fsync its bytes on every platform.
        const backupFd = openSync(backup, 'r+')
        try { fsyncSync(backupFd) } finally { closeSync(backupFd) }
        syncDirectory(dirname(file))
      }
      const tempPath = `${file}.tmp-${randomUUID()}`
      const out = openSync(tempPath, 'wx', current?.mode ?? 0o644)
      temp = tempPath
      try { fchmodSync(out, current?.mode ?? 0o644); writeFileSync(out, text); fsyncSync(out) } finally { closeSync(out) }
      if (contents(file)?.text !== current?.text) throw problem('CONFLICT', `file changed while writing: ${key}`)
      if (current) {
        replaceFileSync(temp, file)
        installed = true
        temp = undefined
      } else {
        try { linkSync(temp, file) } catch (error) {
          if (error.code === 'EEXIST') throw problem('CONFLICT', `file appeared while writing: ${key}`)
          throw error
        }
        installed = true
        unlinkSync(temp)
        temp = undefined
      }
      syncDirectory(dirname(file))
      if (contents(file)?.text !== text) throw problem('VERIFY_FAILED', `file did not read back as written: ${key}`)
      this.baselines.set(key, text)
      this.values.set(key, clone(record))
      result = clone(record)
    } catch (error) {
      failure = error
    } finally {
      // Retry fstat if the initial stat failed; never remove an unverified inode.
      if (!lockStat && fd !== undefined) {
        try { lockStat = fstatSync(fd) } catch (error) { failure ??= error }
      }
      if (fd !== undefined) { try { closeSync(fd) } catch (error) { failure ??= error } }
      if (temp !== undefined) { try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') failure ??= error } }
      try {
        const currentLock = lstatSync(lock)
        if (lockStat && currentLock.dev === lockStat.dev && currentLock.ino === lockStat.ino) unlinkSync(lock)
      } catch (error) {
        if (error.code !== 'ENOENT') failure ??= error
      }
    }
    if (failure) {
      if (installed) {
        failure.commitUncertain = true
        failure.path = file
        failure.message = `${failure.message} (commit status uncertain; inspect ${file})`
      }
      throw failure
    }
    return result
  }
}
