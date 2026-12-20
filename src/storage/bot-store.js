/**
 * Project-level bots: `<workspace>/.baton/bots.json`.
 *
 * A project bot is a normal role record with a home in the project it belongs
 * to, so it travels with the repository (and its Git history) instead of
 * living only in the local `baton` storage domain. The file body is
 * `{ version: 1, bots: [role, ...] }`; the panel and the role registry treat
 * global and project bots as one namespace (ids are generated and unique).
 *
 * The write path follows `settings.js` / `stage-store.js`: a per-file lock, a
 * content-hash revision, a backup of the old body, a temp file renamed (or
 * linked for a first write) into place, and a read-back check. Callers must
 * read before writing; a stale revision is refused instead of clobbering an
 * external edit.
 *
 * @module dsh-baton-loop/bot-store
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const PROJECT_BOTS_RELATIVE = join('.baton', 'bots.json')
/** The panel refuses to send more than this; project bots stay small by design. */
export const MAX_BOTS_FILE_BYTES = 256 * 1024

const MISSING_REVISION = 'missing'
const observedDirectories = new Set()
const baselines = new Map()

export function revisionOf(body) {
  return body === undefined ? MISSING_REVISION : createHash('sha256').update(body).digest('hex')
}

export function assertWorkspacePath(workspacePath) {
  if (typeof workspacePath !== 'string' || workspacePath.trim() === '') throw new Error('workspace is required')
  const absolute = realpathSync(resolve(workspacePath))
  if (!statSync(absolute).isDirectory()) throw new Error(`workspace is not a directory: ${absolute}`)
  return absolute
}

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!fstatSync(fd).isDirectory()) throw new Error(`unsafe bots directory: ${path}`)
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

function checkDirectory(path, create = false) {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`unsafe bots directory: ${path}`)
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error
    let created = false
    try { mkdirSync(path); created = true } catch (e) { if (e.code !== 'EEXIST') throw e }
    checkDirectory(path)
    if (created) {
      try { syncDirectory(dirname(path)) } catch (e) {
        throw new Error(`bots directory was created but its durability is uncertain: ${path}: ${e.message}`, { cause: e })
      }
    }
  }
}

/** Read the file body with symlink-safe opens; undefined when it does not exist. */
function contents(path) {
  try {
    checkDirectory(dirname(path))
    observedDirectories.add(dirname(path))
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (!observedDirectories.has(dirname(path))) return undefined
      throw new Error(`bots directory disappeared: ${dirname(path)}`, { cause: error })
    }
    throw error
  }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error(`unsafe bots file: ${path}`)
    return { body: readFileSync(fd), mode: stat.mode & 0o777 }
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const stringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string')
const selection = value => value === null || value === undefined || stringArray(value)

/** Validate one stored project bot. Unknown fields are ignored on read. */
function validateBot(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('bot record must be an object')
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (id === '' || id.length > 200) throw new Error('bot id must be a non-empty string')
  if (raw.name !== undefined && typeof raw.name !== 'string') throw new Error(`bot ${id}: invalid name`)
  if (raw.prompt !== undefined && typeof raw.prompt !== 'string') throw new Error(`bot ${id}: invalid prompt`)
  if (raw.avatar !== undefined && typeof raw.avatar !== 'string') throw new Error(`bot ${id}: invalid avatar`)
  if (raw.model !== undefined && raw.model !== null && typeof raw.model !== 'string') throw new Error(`bot ${id}: invalid model`)
  if (raw.load !== undefined && (!Number.isFinite(raw.load) || raw.load < 1)) throw new Error(`bot ${id}: invalid load`)
  if (raw.allow !== undefined && !stringArray(raw.allow)) throw new Error(`bot ${id}: invalid allow list`)
  if (raw.deny !== undefined && !stringArray(raw.deny)) throw new Error(`bot ${id}: invalid deny list`)
  if (!selection(raw.mcp)) throw new Error(`bot ${id}: invalid mcp selection`)
  if (!selection(raw.skills)) throw new Error(`bot ${id}: invalid skills selection`)
  if (raw.disabled !== undefined && typeof raw.disabled !== 'boolean') throw new Error(`bot ${id}: invalid disabled flag`)
  if (raw.updatedAt !== undefined && typeof raw.updatedAt !== 'number') throw new Error(`bot ${id}: invalid updatedAt`)
  return raw
}

/** Parse and validate the whole file; duplicate ids are corrupt state, not last-wins. */
export function parseBots(body) {
  if (body.length > MAX_BOTS_FILE_BYTES) throw new Error(`bots file is larger than ${MAX_BOTS_FILE_BYTES} bytes`)
  const parsed = JSON.parse(body.toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1 || !Array.isArray(parsed.bots)) {
    throw new Error('invalid bots file: expected version 1 and a bots array')
  }
  const seen = new Set()
  for (const raw of parsed.bots) {
    validateBot(raw)
    const id = raw.id.trim()
    if (seen.has(id)) throw new Error(`duplicate bot id: ${id}`)
    seen.add(id)
  }
  return parsed
}

/**
 * Read one project's bots file. An absent or invalid file yields no bots (and
 * an error message) instead of throwing: one broken project must not take the
 * global roster down with it.
 */
export function readProjectBots(workspacePath) {
  const root = assertWorkspacePath(workspacePath)
  const path = join(root, PROJECT_BOTS_RELATIVE)
  try {
    const current = contents(path)
    const parsed = current === undefined ? { bots: [] } : parseBots(current.body)
    const rev = revisionOf(current?.body)
    baselines.set(root, rev)
    return { path, exists: current !== undefined, bots: parsed.bots, revision: rev, error: undefined }
  } catch (error) {
    baselines.delete(root)
    return { path, exists: true, bots: [], revision: undefined, error: `unreadable bots file: ${error?.message ?? error}` }
  }
}

/**
 * Replace one project's bots list. `expectedRevision` comes from the read the
 * caller based its change on (`missing` for a project with no file yet).
 */
export function writeProjectBots(workspacePath, bots, expectedRevision) {
  if (!Array.isArray(bots)) throw new Error('bots must be an array')
  const root = assertWorkspacePath(workspacePath)
  const path = join(root, PROJECT_BOTS_RELATIVE)
  const expected = expectedRevision ?? baselines.get(root)
  if (expected === undefined) throw new Error('read the bots file before writing')
  const body = `${JSON.stringify({ version: 1, bots }, null, 2)}\n`
  parseBots(Buffer.from(body))
  if (observedDirectories.has(dirname(path))) checkDirectory(dirname(path))
  else checkDirectory(dirname(path), true)
  observedDirectories.add(dirname(path))
  const lock = `${path}.lock`
  const token = randomUUID()
  const fd = openSync(lock, 'wx', 0o600)
  let temp
  let committed = false
  let backup
  let lockInitialized = false
  let failure
  let result
  try {
    writeFileSync(fd, token)
    lockInitialized = true
    const current = contents(path)
    if (revisionOf(current?.body) !== expected) throw new Error('bots file changed since it was read')
    if (current) parseBots(current.body)
    if (current) {
      backup = `${path}.backup-${randomUUID()}`
      const backupFd = openSync(backup, 'wx', current.mode)
      try { fchmodSync(backupFd, current.mode); writeFileSync(backupFd, current.body); fsyncSync(backupFd) } finally { closeSync(backupFd) }
      syncDirectory(dirname(path))
    }
    const candidate = `${path}.tmp-${randomUUID()}`
    const tempFd = openSync(candidate, 'wx', current?.mode ?? 0o666)
    temp = candidate
    try { if (current) fchmodSync(tempFd, current.mode); writeFileSync(tempFd, body); fsyncSync(tempFd) } finally { closeSync(tempFd) }
    if (revisionOf(contents(path)?.body) !== expected) throw new Error('bots file changed while writing')
    if (current) {
      renameSync(temp, path)
      committed = true
      temp = undefined
    } else {
      try { linkSync(temp, path) } catch (error) {
        if (error.code === 'EEXIST') throw new Error('bots file changed while writing', { cause: error })
        throw error
      }
      committed = true
      unlinkSync(temp)
      temp = undefined
    }
    syncDirectory(dirname(path))
    const back = contents(path)
    if (!back || !back.body.equals(Buffer.from(body))) throw new Error('bots file did not read back as written')
    const rev = revisionOf(back.body)
    baselines.set(root, rev)
    result = { path, bots, backup, revision: rev }
  } catch (error) {
    failure = error
  }
  const cleanupErrors = []
  if (temp !== undefined) {
    try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') cleanupErrors.push(error) }
  }
  let lockRemoved = false
  try {
    const lockStat = lstatSync(lock)
    const fdStat = fstatSync(fd)
    if (lockStat.ino === fdStat.ino && lockStat.dev === fdStat.dev &&
        (!lockInitialized || readFileSync(lock, 'utf8') === token)) {
      unlinkSync(lock)
      lockRemoved = true
    }
  } catch (error) { if (error.code !== 'ENOENT') cleanupErrors.push(error) }
  if (lockRemoved) {
    try { syncDirectory(dirname(path)) } catch (error) { cleanupErrors.push(error) }
  }
  try { closeSync(fd) } catch (error) { cleanupErrors.push(error) }
  if (failure || cleanupErrors.length) {
    if (committed) baselines.delete(root)
    const detail = [failure?.message, ...cleanupErrors.map(error => `cleanup failed: ${error.message}`)].filter(Boolean).join('; ')
    const prefix = committed
      ? `bots file may have been replaced; durability is uncertain; inspect ${path}${backup ? ` and backup ${backup}` : ''}: `
      : backup ? `bots file not replaced; backup ${backup} may be incomplete or its durability uncertain: ` : ''
    throw new Error(`${prefix}${detail}`, { cause: failure ?? cleanupErrors[0] })
  }
  return result
}
