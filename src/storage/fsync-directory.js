import { closeSync, constants, fstatSync, fsyncSync, openSync, renameSync } from 'node:fs'

/**
 * Flush directory metadata after creating or unlinking a file. Windows rejects
 * FlushFileBuffers on directory handles with EPERM, so the directory-entry
 * barrier is unavailable there; file data is still fsynced before rename or
 * unlink. POSIX keeps the full durability barrier.
 */
export function syncDirectory(path) {
  if (process.platform === 'win32') return
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!fstatSync(fd).isDirectory()) throw new Error(`not a directory: ${path}`)
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

/**
 * Replace one file atomically. On Windows a concurrent scanner/indexer can
 * briefly hold the destination and make rename fail with EPERM/EACCES/EBUSY;
 * retry those transient errors with a bounded backoff (about two seconds at
 * worst), then surface the original failure so callers keep reporting an
 * uncertain commit honestly.
 */
export function replaceFileSync(source, destination) {
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(source, destination)
      return
    } catch (error) {
      if (process.platform !== 'win32' || attempt >= 23 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error
      Atomics.wait(wait, 0, 0, Math.min(100, 10 * (attempt + 1)))
    }
  }
}
