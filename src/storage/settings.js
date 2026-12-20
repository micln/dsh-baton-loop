/**
 * Settings for the workbench: one global layer in the storage domain and one
 * project layer inside each workspace directory.
 *
 * The global layer lives in the `meta` table (`settingsGlobal`) because it
 * belongs to the installation, not to a requirement. The project layer is a
 * file the user can read, diff and commit with the project:
 *
 *     <workspace>/.baton/settings.json
 *     { "version": 1, "settings": { "perIssueWakeBudget": 40 } }
 *
 * Only keys that *differ* from the global layer are written, so the file states
 * "this project overrides these" instead of freezing a full copy that drifts
 * from the global values. Deleting a key therefore means "inherit again".
 *
 * Writes follow the workspace rule for user files: back up, write a sibling
 * temp file, rename, then read back and compare. Failures after rename may
 * leave a committed file; the backup is retained for manual recovery.
 *
 * @module dsh-baton-loop/settings
 */

import { createHash, randomUUID } from 'node:crypto'
import { constants, closeSync, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** File the project layer is stored in, relative to the workspace root. */
export const PROJECT_SETTINGS_RELATIVE = join('.baton', 'settings.json')

/** Every knob the settings tab can edit. */
export const SETTINGS_FIELDS = Object.freeze([
  Object.freeze({
    key: 'autoAssignRole',
    scope: 'both',
    kind: 'role',
    description: 'Who picks up an unassigned requirement: auto (first role), none, or one role id.',
  }),
  Object.freeze({
    key: 'agentLoadDefault',
    scope: 'both',
    kind: 'int',
    min: 1,
    max: 20,
    description: 'Concurrency a new bot gets by default; a saved bot keeps its own load.',
  }),
  Object.freeze({
    key: 'wakePreset',
    scope: 'both',
    kind: 'text',
    description: 'Agent preset a wake session is composed from.',
  }),
  Object.freeze({
    key: 'reliveLimit',
    scope: 'both',
    kind: 'int',
    min: 1,
    max: 50,
    description: 'How many automatic revivals a stalled requirement gets.',
  }),
  Object.freeze({
    key: 'reliveCooldownMs',
    scope: 'both',
    kind: 'int',
    min: 0,
    max: 86_400_000,
    description: 'Cooldown between two automatic revivals, in milliseconds.',
  }),
  Object.freeze({
    key: 'perIssueWakeBudget',
    scope: 'both',
    kind: 'int',
    min: 1,
    max: 1000,
    description: 'Wake budget one requirement may spend.',
  }),
  Object.freeze({
    key: 'worktreeMode',
    scope: 'both',
    kind: 'enum',
    options: Object.freeze(['off', 'per-issue']),
    description: 'off: sessions work in the workspace; per-issue: each started requirement gets its own git worktree and branch.',
  }),
  Object.freeze({
    key: 'autoReviewer',
    scope: 'both',
    // The settings tab renders a bot dropdown ("off" = `none`).
    kind: 'text',
    description: 'Bot id that reviews a submitted requirement in a fresh session; "none" (or empty) turns it off.',
  }),
  Object.freeze({
    key: 'mrReviewer',
    scope: 'both',
    kind: 'text',
    description: 'Bot id that reviews new commits on a linked merge request in a fresh session; "none" (or empty) turns it off.',
  }),
  Object.freeze({
    key: 'mrWatch',
    scope: 'both',
    kind: 'enum',
    options: Object.freeze(['off', 'auto', 'gh', 'glab', 'gt']),
    description: 'How to discover merge requests for worktree requirements without webhooks: off, auto (detect from the git remote), gh (GitHub CLI), glab (GitLab CLI) or gt (Gitea CLI).',
  }),
  Object.freeze({
    key: 'humanFinalAcceptance',
    scope: 'both',
    kind: 'bool',
    description: 'A reviewer bot\'s accept only records a machine pre-review; a human still gives the final verdict.',
  }),
  Object.freeze({
    key: 'reviewerDifferentModel',
    scope: 'both',
    kind: 'bool',
    description: 'Skip the automatic review when the reviewer would run on the same model as the follower.',
  }),
  Object.freeze({
    key: 'requireCiPass',
    scope: 'both',
    kind: 'bool',
    description: 'Submitting and accepting a requirement need its latest CI result to be green (docs/guides/CI-LINK.md).',
  }),
  Object.freeze({
    key: 'maxDepth',
    scope: 'global',
    kind: 'int',
    min: 1,
    max: 32,
    description: 'Event cascade depth the bus may follow.',
  }),
  Object.freeze({
    key: 'maxConcurrentWakes',
    scope: 'global',
    kind: 'int',
    min: 1,
    max: 64,
    description: 'Wakes allowed to be in flight at the same time.',
  }),
  Object.freeze({
    key: 'reliveSweepMs',
    scope: 'global',
    kind: 'int',
    min: 0,
    max: 86_400_000,
    description: 'Heartbeat interval that pumps stalled work; 0 turns it off.',
  }),
  Object.freeze({
    key: 'devMode',
    scope: 'global',
    kind: 'bool',
    description: 'Show the panel "Restart DSH" button; a development switch, off by default.',
  }),
])

/** Field ids in display order. */
export const SETTINGS_KEYS = Object.freeze(SETTINGS_FIELDS.map(field => field.key))

/** Value `autoAssignRole` uses when the user does not pin a role. */
export const AUTO_ASSIGN_AUTO = 'auto'
/** Value `autoAssignRole` uses when unassigned requirements must stay in the pool. */
export const AUTO_ASSIGN_NONE = 'none'

/** Coerce one field, returning undefined when the value is unusable. */
function coerce(field, value) {
  if (field.kind === 'bool') {
    if (value === true || value === 1 || value === 'true' || value === '1') return true
    if (value === false || value === 0 || value === 'false' || value === '0') return false
    return undefined
  }
  if (field.kind === 'int') {
    const number = typeof value === 'string' ? Number(value.trim()) : value
    if (!Number.isInteger(number)) return undefined
    if (field.min !== undefined && number < field.min) return undefined
    if (field.max !== undefined && number > field.max) return undefined
    return number
  }
  if (field.kind === 'enum') {
    const option = typeof value === 'string' ? value.trim() : value
    return field.options.includes(option) ? option : undefined
  }
  if (field.kind === 'role') {
    if (value === AUTO_ASSIGN_AUTO || value === AUTO_ASSIGN_NONE) return value
    if (typeof value !== 'string') return undefined
    const id = value.trim()
    return id === '' ? undefined : id.slice(0, 64)
  }
  if (typeof value !== 'string') return undefined
  return value.trim().slice(0, 200)
}

/**
 * Keep only known keys, coerce them, and drop the ones that do not parse.
 * An empty string clears an override, which is how the panel says "inherit".
 * @param values - raw object, usually straight from JSON.
 * @returns normalized settings object (may be empty).
 */
export function normalizeSettings(values) {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return {}
  const settings = {}
  for (const field of SETTINGS_FIELDS) {
    if (!Object.hasOwn(values, field.key)) continue
    const raw = values[field.key]
    if (raw === undefined || raw === '') continue
    const parsed = coerce(field, raw)
    if (parsed !== undefined) settings[field.key] = parsed
  }
  return settings
}

/**
 * Fields the settings tab renders. Every field is rendered now; a field may
 * still opt out with `panel: false` (file/profile only).
 */
export function panelFields() {
  return SETTINGS_FIELDS.filter(field => field.panel !== false)
}

/**
 * A save only changes the keys it names. A key absent from the request keeps
 * its stored value (a panel bundle older than a field, or a hidden field, must
 * not wipe what the file or store holds); an empty string still clears it.
 * @param incoming - normalized values the panel sent.
 * @param raw - the raw values object (to tell "absent" from "cleared").
 * @param stored - the layer's current values.
 * @returns incoming plus the stored values of absent fields.
 */
export function keepUnlistedSettings(incoming, raw, stored) {
  const kept = { ...incoming }
  const sent = raw !== null && typeof raw === 'object' ? raw : {}
  for (const field of SETTINGS_FIELDS) {
    if (Object.hasOwn(sent, field.key)) continue
    if (stored?.[field.key] !== undefined) kept[field.key] = stored[field.key]
  }
  return kept
}

/** Fields the project layer is allowed to override. */
export function projectFields() {
  return SETTINGS_FIELDS.filter(field => field.scope === 'both').map(field => field.key)
}

/**
 * Overlay the project layer on the global layer.
 * @param global - effective global settings.
 * @param project - project overrides.
 * @returns merged settings.
 */
export function mergeSettings(global, project) {
  const merged = { ...(global ?? {}) }
  const allowed = new Set(projectFields())
  for (const [key, value] of Object.entries(project ?? {})) {
    if (allowed.has(key) && value !== undefined) merged[key] = value
  }
  return merged
}

/**
 * Project overrides relative to the global layer.
 * @param values - effective values the user saved for one project.
 * @param global - effective global settings.
 * @returns only the keys that differ.
 */
export function diffFromGlobal(values, global) {
  const overrides = {}
  for (const key of projectFields()) {
    const value = values?.[key]
    if (value === undefined) continue
    if (global?.[key] === value) continue
    overrides[key] = value
  }
  return overrides
}

/** Absolute path of a project's settings file. */
export function settingsFilePath(workspacePath) {
  return join(workspacePath, PROJECT_SETTINGS_RELATIVE)
}

/** Validate a workspace root for reading/writing its settings file. */
export function assertWorkspacePath(workspacePath) {
  if (typeof workspacePath !== 'string' || workspacePath.trim() === '') {
    throw new Error('workspace is required: pass a workspace id or path')
  }
  const absolute = realpathSync(resolve(workspacePath))
  const stat = statSync(absolute)
  if (!stat.isDirectory()) throw new Error(`workspace is not a directory: ${absolute}`)
  return absolute
}

const baselines = new Map()
const observedDirectories = new Set()
const missingRevision = 'missing'

function revision(content) {
  return content === undefined ? missingRevision : createHash('sha256').update(content).digest('hex')
}

function syncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!fstatSync(fd).isDirectory()) throw new Error(`unsafe settings directory: ${path}`)
    fsyncSync(fd)
  } finally { closeSync(fd) }
}

function checkDirectory(path, create = false) {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`unsafe settings directory: ${path}`)
  } catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error
    let created = false
    try { mkdirSync(path); created = true } catch (e) { if (e.code !== 'EEXIST') throw e }
    checkDirectory(path)
    if (created) {
      try { syncDirectory(dirname(path)) } catch (e) {
        throw new Error(`settings directory was created but its durability is uncertain: ${path}: ${e.message}`, { cause: e })
      }
    }
  }
}

function contents(path) {
  try {
    checkDirectory(dirname(path))
    observedDirectories.add(dirname(path))
  } catch (error) {
    if (error.code === 'ENOENT') {
      if (!observedDirectories.has(dirname(path))) return undefined
      throw new Error(`settings directory disappeared: ${dirname(path)}`, { cause: error })
    }
    throw error
  }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error(`unsafe settings file: ${path}`)
    return { body: readFileSync(fd), mode: stat.mode & 0o777 }
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function parseSettings(body) {
  const parsed = JSON.parse(body.toString('utf8'))
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || parsed.version !== 1 ||
      !parsed.settings || Array.isArray(parsed.settings) || typeof parsed.settings !== 'object') {
    throw new Error('invalid settings file: expected version 1 and settings object')
  }
  const normalized = normalizeSettings(parsed.settings)
  const allowed = new Set(projectFields())
  if (Object.keys(parsed).some(key => key !== 'version' && key !== 'settings') ||
      Object.keys(parsed.settings).some(key => !allowed.has(key) || !Object.hasOwn(normalized, key))) {
    throw new Error('settings file contains unsupported or invalid fields')
  }
  return parsed
}

/** Read project overrides and capture a revision for optimistic concurrency. */
export function readProjectSettings(workspacePath) {
  const root = assertWorkspacePath(workspacePath)
  const path = settingsFilePath(root)
  try {
    const current = contents(path)
    const parsed = current ? parseSettings(current.body) : undefined
    const allowed = new Set(projectFields())
    const values = Object.fromEntries(Object.entries(normalizeSettings(parsed?.settings)).filter(([key]) => allowed.has(key)))
    const rev = revision(current?.body)
    baselines.set(root, rev)
    return { values, path, exists: !!current, error: undefined, revision: rev }
  } catch (error) {
    baselines.delete(root)
    return { values: {}, path, exists: true, error: `unreadable settings file: ${error?.message ?? error}` }
  }
}

/** Write overrides under a per-file cross-process lock; never remove an empty file. */
export function writeProjectSettings(workspacePath, values, expectedRevision) {
  const root = assertWorkspacePath(workspacePath)
  const path = settingsFilePath(root)
  const expected = expectedRevision ?? baselines.get(root)
  if (expected === undefined) throw new Error('read settings before writing')
  const allowed = new Set(projectFields())
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('invalid settings input')
  const overrides = normalizeSettings(values)
  if (Object.keys(values).some(key => !allowed.has(key) || !Object.hasOwn(overrides, key))) {
    throw new Error('unsupported or invalid settings input')
  }
  const body = `${JSON.stringify({ version: 1, settings: overrides }, null, 2)}\n`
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
    if (revision(current?.body) !== expected) throw new Error('settings file changed since it was read')
    if (current) {
      const parsed = parseSettings(current.body)
      const normalized = normalizeSettings(parsed.settings)
      if (Object.keys(parsed).some(key => key !== 'version' && key !== 'settings') ||
          Object.keys(parsed.settings).some(key => !allowed.has(key) || !Object.hasOwn(normalized, key))) {
        throw new Error('settings file contains unsupported or invalid fields; refusing to overwrite')
      }
    }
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
    if (revision(contents(path)?.body) !== expected) throw new Error('settings file changed while writing')
    if (current) {
      renameSync(temp, path)
      committed = true
      temp = undefined
    } else {
      try { linkSync(temp, path) } catch (error) {
        if (error.code === 'EEXIST') throw new Error('settings file changed while writing', { cause: error })
        throw error
      }
      committed = true
      unlinkSync(temp)
      temp = undefined
    }
    syncDirectory(dirname(path))
    const back = contents(path)
    if (!back || !back.body.equals(Buffer.from(body))) throw new Error('settings file did not read back as written')
    const rev = revision(back.body)
    baselines.set(root, rev)
    result = { path, values: overrides, backup, revision: rev }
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
      ? `settings file may have been replaced; durability is uncertain; inspect ${path}${backup ? ` and backup ${backup}` : ''}: `
      : backup ? `settings file not replaced; backup ${backup} may be incomplete or its durability uncertain: ` : ''
    throw new Error(`${prefix}${detail}`, { cause: failure ?? cleanupErrors[0] })
  }
  return result
}

/** Clearing overrides is a write, not a deletion. */
export function removeProjectSettings(workspacePath, expectedRevision) {
  return writeProjectSettings(workspacePath, {}, expectedRevision).backup
}
