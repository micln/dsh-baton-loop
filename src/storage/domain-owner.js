import { randomBytes } from 'node:crypto'
import { constants, openSync, closeSync, fstatSync, fsyncSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import { syncDirectory } from './fsync-directory.js'

function failure(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code })
}

/**
 * Reclaim only a well-formed v1 lock whose local owner pid is dead. The `.reclaim`
 * guard serializes reclaimers so two starters cannot unlink each other's new lock.
 * Locks from 0.1.0 (no `host` field, including its failed Windows init leftovers)
 * are treated as local-only candidates and still require a dead pid.
 */
function reclaim(lock) {
  const guard = `${lock}.reclaim`
  let fd
  try { fd = openSync(guard, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
  try {
    let before
    try { before = lstatSync(lock) } catch (error) {
      if (error.code === 'ENOENT') return true
      throw error
    }
    if (!before.isFile() || before.isSymbolicLink() || before.size > 4096) return false
    let owner
    try { owner = JSON.parse(readFileSync(lock, 'utf8')) } catch (error) {
      if (error.code === 'ENOENT') return true
      return false
    }
    if (owner?.version !== 1 || typeof owner.token !== 'string' || owner.token === '' ||
        !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return false
    if (owner.host === undefined) {
      // Only Windows 0.1.0 is known to have left these on failed init.
      if (process.platform !== 'win32') return false
    } else if (typeof owner.host !== 'string' || owner.host !== hostname()) return false
    try { process.kill(owner.pid, 0); return false } catch (error) {
      if (error.code !== 'ESRCH') return false
    }
    let after, current
    try {
      after = lstatSync(lock)
      current = JSON.parse(readFileSync(lock, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return true
      return false
    }
    if (after.dev !== before.dev || after.ino !== before.ino || current?.token !== owner.token) return false
    try { unlinkSync(lock) } catch (error) {
      if (error.code === 'ENOENT') return true
      throw error
    }
    return true
  } finally {
    closeSync(fd)
    unlinkSync(guard)
  }
}

/** The existing canonical parent must be trusted; live, foreign and corrupt locks fail closed. */
export function acquireDomainOwner(absoluteLockPath) {
  if (typeof absoluteLockPath !== 'string' || !isAbsolute(absoluteLockPath) || resolve(absoluteLockPath) !== absoluteLockPath) {
    throw failure('INVALID_LOCK_PATH', 'domain lock path must be a normalized absolute path')
  }
  const file = absoluteLockPath
  const parent = dirname(file)
  const directory = lstatSync(parent, { bigint: true })
  if (!directory.isDirectory() || directory.isSymbolicLink() || realpathSync(parent) !== parent || file === parent) {
    throw failure('UNSAFE_LOCK_PATH', `domain lock parent must be an existing real directory: ${parent}`)
  }
  const token = randomBytes(32).toString('hex')
  let fd, identity, created = false, active = true

  function verify() {
    if (!active) throw failure('OWNER_CONFLICT', `domain ownership is no longer held: ${file}`)
    let checkFd
    try {
      const dir = lstatSync(parent, { bigint: true })
      if (!dir.isDirectory() || dir.isSymbolicLink() || dir.dev !== directory.dev || dir.ino !== directory.ino || realpathSync(parent) !== parent) throw new Error('parent changed')
      const before = lstatSync(file, { bigint: true })
      if (!before.isFile() || before.isSymbolicLink() || before.dev !== identity.dev || before.ino !== identity.ino || before.size > 4096) throw new Error('lock changed')
      checkFd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      const opened = fstatSync(checkFd, { bigint: true })
      if (!opened.isFile() || opened.dev !== identity.dev || opened.ino !== identity.ino || opened.size > 4096) throw new Error('lock changed')
      const data = JSON.parse(readFileSync(checkFd, 'utf8'))
      if (data?.version !== 1 || data.token !== token) throw new Error('lock token changed')
      const after = lstatSync(file, { bigint: true })
      if (!after.isFile() || after.isSymbolicLink() || after.dev !== identity.dev || after.ino !== identity.ino) throw new Error('lock changed')
      closeSync(checkFd)
      checkFd = undefined
      return true
    } catch (cause) {
      if (checkFd !== undefined) {
        try { closeSync(checkFd) } catch (closeError) { cause.closeError = closeError.message }
      }
      active = false
      throw failure('OWNER_CONFLICT', `domain ownership cannot be verified: ${file}`, cause)
    }
  }

  function release() {
    let unlinked = false
    try {
      verify()
      // Node has no conditional unlink-by-inode; callers must protect the parent
      // from non-cooperating concurrent replacement between verify and unlink.
      unlinkSync(file)
      unlinked = true
      active = false
      syncDirectory(parent)
    } catch (cause) {
      active = false
      throw Object.assign(failure('OWNER_RELEASE_FAILED', `domain lock release failed; lock may remain or release may have committed: ${file}`, cause), {
        path: file, lockMayRemain: !unlinked, commitUncertain: true, released: unlinked,
      })
    }
  }

  try {
    try { fd = openSync(file, 'wx', 0o600) } catch (cause) {
      if (cause.code !== 'EEXIST') throw cause
      if (!reclaim(file)) throw failure('OWNER_EXISTS', `domain already owned: ${file}`, cause)
      try { fd = openSync(file, 'wx', 0o600) } catch (retry) {
        if (retry.code === 'EEXIST') throw failure('OWNER_EXISTS', `domain already owned: ${file}`, retry)
        throw retry
      }
    }
    created = true
    identity = fstatSync(fd, { bigint: true })
    writeFileSync(fd, `${JSON.stringify({ version: 1, token, pid: process.pid, host: hostname() })}\n`)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    syncDirectory(parent)
    verify()
    return { verify, release }
  } catch (cause) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch (closeError) { cause.closeError = closeError.message }
    }
    if (!created) throw cause
    active = false
    throw Object.assign(failure('OWNER_ACQUIRE_FAILED', `domain lock initialization failed; lock may remain: ${file}`, cause), {
      path: file, lockMayRemain: true, commitUncertain: true,
    })
  }
}
