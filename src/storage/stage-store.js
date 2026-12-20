/**
 * The project stage definition file as the panel sees it: read the raw text
 * with a revision for optimistic concurrency, and write it under a per-file
 * lock after strict validation (`stage-model.parseStagesFile`).
 *
 * `readProjectStages` in stage-model.js stays the runtime's cached reader; this
 * module is the editor half. The write path mirrors `writeProjectSettings`:
 * a lock file, a content-hash revision, a backup of the old body, a temp file
 * renamed (or linked for a first write) into place, and a read-back check.
 *
 * Defining a bad flow is refused before anything is written; an already invalid
 * file may be replaced once the editor has read its revision (that is how the
 * panel repairs one).
 *
 * @module dsh-baton-loop/stage-store
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseStagesFile, STAGES_RELATIVE } from '../domain/stage-model.js'

/** Revision value for a project with no stages file yet. */
export const MISSING_REVISION = 'missing'
/** The panel refuses to send more than this; the file stays small by design. */
export const MAX_STAGES_FILE_BYTES = 256 * 1024

const observedDirectories = new Set()

function revisionOf(body) {
  return body === undefined ? MISSING_REVISION : createHash('sha256').update(body).digest('hex')
}

function assertWorkspacePath(workspacePath) {
  if (typeof workspacePath !== 'string' || workspacePath === '') throw new Error('workspace is required')
  const absolute = realpathSync(resolve(workspacePath))
  if (!statSync(absolute).isDirectory()) throw new Error(`workspace is not a directory: ${absolute}`)
  return absolute
}

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!fstatSync(fd).isDirectory()) throw new Error(`unsafe stages directory: ${path}`)
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

function checkDirectory(path, create = false) {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`unsafe stages directory: ${path}`)
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error
    let created = false
    try { mkdirSync(path); created = true } catch (e) { if (e.code !== 'EEXIST') throw e }
    checkDirectory(path)
    if (created) {
      try { syncDirectory(dirname(path)) } catch (e) {
        throw new Error(`stages directory was created but its durability is uncertain: ${path}: ${e.message}`, { cause: e })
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
      throw new Error(`stages directory disappeared: ${dirname(path)}`, { cause: error })
    }
    throw error
  }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error(`unsafe stages file: ${path}`)
    return { body: readFileSync(fd), mode: stat.mode & 0o777 }
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Read one project's stage file for the editor. Unlike `readProjectStages`,
 * an invalid definition still returns its raw text and a revision, so the
 * panel can show what is wrong and save a repair over it.
 *
 * @param workspacePath - absolute project directory.
 * @returns `{ path, exists, text, stages, error, revision }`.
 */
export function readStagesDetail(workspacePath) {
  const root = assertWorkspacePath(workspacePath)
  const path = join(root, STAGES_RELATIVE)
  const current = contents(path)
  if (current === undefined) {
    return { path, exists: false, text: '', stages: [], error: null, revision: MISSING_REVISION }
  }
  const text = current.body.toString('utf8')
  const parsed = parseStagesFile(text)
  const revision = revisionOf(current.body)
  if (parsed.error !== undefined) return { path, exists: true, text, stages: [], error: parsed.error, revision }
  return { path, exists: true, text, stages: parsed.stages, error: null, revision }
}

/**
 * Validate and write one project's stage file.
 *
 * @param workspacePath - absolute project directory.
 * @param text - full file body (`{ "version": 1, "stages": [...] }`).
 * @param expectedRevision - revision returned by `readStagesDetail`.
 * @returns `{ path, stages, revision, backup }`; throws before writing when
 *   the definition is invalid or the file changed since it was read.
 */
export function writeStagesFile(workspacePath, text, expectedRevision) {
  const root = assertWorkspacePath(workspacePath)
  const path = join(root, STAGES_RELATIVE)
  if (typeof text !== 'string') throw new Error('stages file text is required')
  if (Buffer.byteLength(text, 'utf8') > MAX_STAGES_FILE_BYTES) throw new Error('stages file is too large')
  if (typeof expectedRevision !== 'string' || expectedRevision === '') throw new Error('stages revision is required; reload')
  const parsed = parseStagesFile(text)
  if (parsed.error !== undefined) throw new Error(`invalid stage definitions: ${parsed.error}`)
  const body = Buffer.from(text, 'utf8')
  const expected = expectedRevision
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
    if (revisionOf(current?.body) !== expected) throw new Error('stages file changed since it was read; reload')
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
    if (revisionOf(contents(path)?.body) !== expected) throw new Error('stages file changed while writing; reload')
    if (current) {
      renameSync(temp, path)
      committed = true
      temp = undefined
    } else {
      try { linkSync(temp, path) } catch (error) {
        if (error.code === 'EEXIST') throw new Error('stages file changed while writing; reload', { cause: error })
        throw error
      }
      committed = true
      unlinkSync(temp)
      temp = undefined
    }
    syncDirectory(dirname(path))
    const back = contents(path)
    if (!back || !back.body.equals(body)) throw new Error('stages file did not read back as written')
    result = { path, stages: parsed.stages, revision: revisionOf(back.body), backup: backup ?? null }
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
    const detail = [failure?.message, ...cleanupErrors.map(error => `cleanup failed: ${error.message}`)].filter(Boolean).join('; ')
    const prefix = committed
      ? `stages file may have been replaced; durability is uncertain; inspect ${path}${backup ? ` and backup ${backup}` : ''}: `
      : backup ? `stages file not replaced; backup ${backup} may be incomplete or its durability uncertain: ` : ''
    throw new Error(`${prefix}${detail}`, { cause: failure ?? cleanupErrors[0] })
  }
  return result
}
