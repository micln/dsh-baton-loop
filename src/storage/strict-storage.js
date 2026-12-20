import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { TextDecoder } from 'node:util'
import { acquireDomainOwner } from './domain-owner.js'
import { TABLES, normalizeJsonValue } from './store.js'

// This is a separate plugin-owned unit, not the host's live JSON directory.
// Provision ready.json and manifest.json only in an explicit offline process.
// owner.lock coordinates only cooperating writers using this exact path. Git,
// editors and malicious writers are not CAS participants; stop them during use.
// No local manifest detects a consistent whole-store rollback or alteration.
const names = Object.values(TABLES)
const keyPattern = /^[a-zA-Z0-9_-]+$/
const marker = { version: 1, domain: 'baton', layout: 'per-record' }
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => a.dev === b.dev && a.ino === b.ino
const fault = (code, message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code })

function identity(path, directory) {
  const st = lstatSync(path, { bigint: true })
  if (st.isSymbolicLink() || !(directory ? st.isDirectory() : st.isFile())) throw fault('UNSAFE_PATH', `unexpected file type: ${path}`)
  return st
}
function readFile(path) {
  const before = identity(path, false)
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !same(before, opened)) throw fault('CHANGED_PATH', `file changed: ${path}`)
    const data = readFileSync(fd)
    if (!same(opened, identity(path, false))) throw fault('CHANGED_PATH', `file changed: ${path}`)
    return data
  } finally { closeSync(fd) }
}
function parse(data, path) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) } catch (cause) { throw fault('INVALID_JSON', `invalid JSON: ${path}`, cause) }
}
function record(data, path) {
  const envelope = parse(data, path)
  if (!plain(envelope) || envelope.version !== 1 || !Object.hasOwn(envelope, 'record') || Object.keys(envelope).some(k => k !== 'version' && k !== 'record')) {
    throw fault('INVALID_RECORD', `invalid record envelope: ${path}`)
  }
  return envelope.record
}
function syncDir(dir) {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { if (!fstatSync(fd).isDirectory()) throw fault('UNSAFE_PATH', `not a directory: ${dir}`); fsyncSync(fd) } finally { closeSync(fd) }
}
function exclusive(path, bytes) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { writeFileSync(fd, bytes); fsyncSync(fd) } finally { closeSync(fd) }
}
function atomic(path, bytes, dir) {
  const temp = join(dir, `.pending-${randomUUID()}`)
  exclusive(temp, bytes)
  renameSync(temp, path)
  syncDir(dir)
}
function validateManifest(m) {
  if (!plain(m) || m.version !== 1 || m.domain !== 'baton' || Object.keys(m).sort().join(',') !== 'domain,tables,version' || !plain(m.tables) || Object.keys(m.tables).sort().join(',') !== [...names].sort().join(',')) throw fault('INVALID_MANIFEST', 'invalid storage manifest')
  for (const table of names) {
    const rows = m.tables[table]
    if (!plain(rows)) throw fault('INVALID_MANIFEST', `invalid table manifest: ${table}`)
    for (const [key, hash] of Object.entries(rows)) if (!keyPattern.test(key) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw fault('INVALID_MANIFEST', `invalid manifest entry: ${table}/${key}`)
  }
  return m
}
function validateSpec(spec) {
  if (spec?.name !== 'baton' || spec.version !== 1 || spec.layout !== 'per-record' || !plain(spec.tables) || Object.keys(spec.tables).sort().join(',') !== [...names].sort().join(',')) throw fault('INVALID_SPEC', 'expected WORKBENCH_DOMAIN version 1')
}

/** The directory must be an existing, canonical real path; no initialization is performed. */
export function createStrictStorageDomain(root) {
  if (process.platform === 'win32') throw fault('UNSUPPORTED_PLATFORM', 'strict storage requires POSIX directory fsync; Windows is not supported')
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root || realpathSync(root) !== root) throw fault('INVALID_ROOT', 'storage root must be an existing canonical absolute path')
  identity(root, true)
  return { async open(spec) {
    validateSpec(spec)
    const rootStat = identity(root, true)
    const owner = acquireDomainOwner(join(root, 'owner.lock'))
    try { return openOwned(root, rootStat, owner, spec) } catch (error) {
      try { owner.release() } catch (releaseError) { throw Object.assign(fault('OPEN_RELEASE_FAILED', 'open failed and ownership could not be safely released', error), { releaseError, commitUncertain: true, lockMayRemain: true }) }
      throw error
    }
  } }
}

function openOwned(root, rootStat, owner, spec) {
  const dirs = new Map(), rows = new Map(names.map(name => [name, new Map()]))
  let state = 'open', manifest, manifestBytes, readyBytes
  const readyPath = join(root, 'ready.json'), manifestPath = join(root, 'manifest.json'), intent = join(root, 'intent.json')
  function verifyRoot() {
    owner.verify()
    if (!same(rootStat, identity(root, true)) || realpathSync(root) !== root) throw fault('CHANGED_DIRECTORY', `storage root changed: ${root}`)
  }
  function checkDirectory(name) {
    const dir = join(root, name), expected = dirs.get(name)
    try {
      const actual = identity(dir, true)
      if (!expected || !same(actual, expected)) throw fault('CHANGED_DIRECTORY', `table directory changed: ${dir}`)
    } catch (error) { if (error.code === 'ENOENT' && !expected) return false; throw error }
    return true
  }
  function checkControl() {
    verifyRoot()
    if (!readFile(readyPath).equals(readyBytes) || !readFile(manifestPath).equals(manifestBytes)) throw fault('CHANGED_CONTROL', 'ready marker or manifest changed')
  }
  function ensureOpen() {
    if (state !== 'open') throw fault(state === 'closed' ? 'CLOSED' : 'UNKNOWN_STATE', `strict storage is ${state}`)
    try { verifyRoot() } catch (error) { state = 'uncertain'; throw error }
  }
  function checkTarget(name, key) {
    checkControl()
    const presentDir = checkDirectory(name)
    const expected = Object.hasOwn(manifest.tables[name], key) ? manifest.tables[name][key] : undefined
    if (!presentDir) {
      if (expected !== undefined) throw fault('CHANGED_RECORD', `missing table: ${name}`)
      return false
    }
    const path = join(root, name, `${key}.json`)
    let bytes
    try { bytes = readFile(path) } catch (error) {
      if (error.code === 'ENOENT' && expected === undefined) return false
      throw error
    }
    record(bytes, path)
    if (expected === undefined || digest(bytes) !== expected) throw fault('CHANGED_RECORD', `record does not match manifest: ${name}/${key}`)
    return true
  }
  verifyRoot()
  const rootNames = readdirSync(root)
  for (const entry of rootNames) if (!['owner.lock', 'ready.json', 'manifest.json', ...names].includes(entry)) throw fault('UNEXPECTED_ENTRY', `unexpected storage entry: ${entry}`)
  readyBytes = readFile(readyPath)
  if (!isDeepStrictEqual(parse(readyBytes, readyPath), marker)) throw fault('INVALID_READY', 'invalid storage ready marker')
  manifestBytes = readFile(manifestPath)
  manifest = validateManifest(parse(manifestBytes, manifestPath))
  for (const name of names) {
    const dir = join(root, name)
    if (!rootNames.includes(name)) {
      if (Object.keys(manifest.tables[name]).length) throw fault('MISSING_RECORD', `missing table directory: ${name}`)
      continue
    }
    dirs.set(name, identity(dir, true))
    const files = readdirSync(dir)
    for (const file of files) {
      if (!file.endsWith('.json') || !keyPattern.test(file.slice(0, -5))) throw fault('UNEXPECTED_ENTRY', `unexpected table entry: ${name}/${file}`)
      const key = file.slice(0, -5), path = join(dir, file), data = readFile(path)
      const value = record(data, path)
      if (!Object.hasOwn(manifest.tables[name], key) || manifest.tables[name][key] !== digest(data)) throw fault('CHANGED_RECORD', `record does not match manifest: ${name}/${key}`)
      rows.get(name).set(key, spec.tables[name].valueSchema.parse(value))
    }
    if (files.length !== Object.keys(manifest.tables[name]).length) throw fault('MISSING_RECORD', `manifest records missing: ${name}`)
    checkDirectory(name)
  }
  checkControl()

  function mutate(name, key, value, deleting) {
    ensureOpen()
    if (typeof key !== 'string' || !keyPattern.test(key)) throw fault('INVALID_KEY', `unsafe record key: ${key}`)
    let data
    if (!deleting) {
      let parsed
      try { parsed = normalizeJsonValue(spec.tables[name].valueSchema.parse(value)) }
      catch (cause) { throw fault('INVALID_RECORD', 'record contains a non-JSON or cyclic value', cause) }
      data = Buffer.from(`${JSON.stringify({ version: 1, record: parsed }, null, 2)}\n`)
      if (!isDeepStrictEqual(record(data, 'new record'), parsed)) throw fault('INVALID_RECORD', 'record cannot round-trip through JSON without loss')
    }
    let exists
    try { exists = checkTarget(name, key) } catch (error) { state = 'uncertain'; throw error }
    if (deleting && !exists) return false
    const next = structuredClone(manifest)
    if (deleting) delete next.tables[name][key]
    else Object.defineProperty(next.tables[name], key, { value: digest(data), enumerable: true, configurable: true, writable: true })
    let started = false
    try {
      // After intent creation any failure can leave a partial commit or residue;
      // do not release the lock or guess at recovery.
      started = true
      exclusive(intent, Buffer.from(`${JSON.stringify({ version: 1, table: name, key, operation: deleting ? 'delete' : 'put' })}\n`))
      syncDir(root)
      verifyRoot()
      // Recheck after the durable intent and before publication. The lock does
      // not make external editors/Git participants in this check.
      checkTarget(name, key)
      if (!checkDirectory(name)) {
        const dir = join(root, name)
        mkdirSync(dir, { mode: 0o700 })
        dirs.set(name, identity(dir, true))
        syncDir(root)
      }
      const dir = join(root, name), path = join(dir, `${key}.json`)
      verifyRoot(); checkDirectory(name)
      if (deleting) { unlinkSync(path); syncDir(dir) } else atomic(path, data, dir)
      verifyRoot(); checkDirectory(name)
      const nextBytes = Buffer.from(`${JSON.stringify(next, null, 2)}\n`)
      atomic(manifestPath, nextBytes, root)
      verifyRoot()
      unlinkSync(intent)
      syncDir(root)
      manifest = next; manifestBytes = nextBytes
      if (deleting) rows.get(name).delete(key)
      else rows.get(name).set(key, record(data, path))
      return deleting ? true : undefined
    } catch (cause) {
      if (started) {
        state = 'uncertain'
        throw Object.assign(fault('UNKNOWN_STATE', `storage write failed; inspect lock, intent and medium: ${name}/${key}`, cause), { commitUncertain: true, lockMayRemain: true })
      }
      throw cause
    }
  }
  return {
    table(name) {
      ensureOpen()
      if (!rows.has(name)) throw fault('UNKNOWN_TABLE', `unknown table: ${name}`)
      return {
        get(key) { ensureOpen(); return rows.get(name).get(key) },
        entries() { ensureOpen(); return rows.get(name).entries() },
        async put(key, value) { return mutate(name, key, value, false) },
        async delete(key) { return mutate(name, key, undefined, true) },
      }
    },
    async close() {
      if (state === 'closed') return
      if (state !== 'open') throw Object.assign(fault('UNKNOWN_STATE', 'storage state is uncertain; inspect medium and lock before recovery'), { commitUncertain: true, lockMayRemain: true })
      try { checkControl(); owner.release(); state = 'closed' } catch (cause) {
        state = 'uncertain'
        throw Object.assign(fault('CLOSE_FAILED', 'storage ownership could not be safely released', cause), { commitUncertain: true, lockMayRemain: cause.lockMayRemain ?? true })
      }
    },
  }
}
