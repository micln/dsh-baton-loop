/**
 * Projects: which workspace owns a requirement, and the per-project files under
 * `<workspace>/.baton/` that hold its authoritative state.
 *
 * Extracted from index.js; behaviour is unchanged. `refreshProjects()` re-reads
 * every project's snapshots (never replaying history), `projectAvailable()` is
 * the gate every write passes, and `knob()` resolves one setting for one
 * requirement (project layer first, then global config).
 */
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, join, sep } from 'node:path'
import { ProjectFiles } from '../storage/project-files.js'
import { readProjectSettings } from '../storage/settings.js'
import { readProjectBots } from '../storage/bot-store.js'

/**
 * @param {object} deps
 * @param {object} deps.workspaces host workspace port (current).
 * @param {object} deps.runtime plugin runtime (`store`, `projects`, `projectOwners`, `projectSettings`, `status`, `domainOwner`).
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {() => (object|undefined)} deps.currentRegistry the live workspace registry, if any.
 */
export function createProjects({ workspaces, runtime, config, trace, currentRegistry }) {
/**
 * Which project a directory belongs to. DSH workspaces are the project unit,
 * so an issue created in `<workspace>/…` belongs to that workspace; a
 * directory no workspace owns still keeps its basename and path.
 *
 * `workspaceRegistry` is optional: headless profiles run without it, and the
 * issue must still be creatable there.
 */
function describeWorkspaceById(id) {
  const registry = workspaces.current()
  const owned = registry === undefined ? undefined : registry.list().find(workspace => workspace.id === id)
  if (owned === undefined) return { workspaceId: id, workspaceTitle: null, workspacePath: null }
  return { workspaceId: owned.id, workspaceTitle: owned.title, workspacePath: owned.path }
}

function describeWorkspace(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return { workspaceId: null, workspaceTitle: null, workspacePath: null }
  const fallback = { workspaceId: null, workspaceTitle: basename(cwd), workspacePath: cwd }
  const registry = workspaces.current()
  if (registry === undefined) return fallback
  try {
    // Deepest owner wins: a workspace inside another workspace's directory
    // (a plugin checkout under the suite) must map to itself, not its parent.
    const owned = registry.list()
      .filter(workspace => cwd === workspace.path || cwd.startsWith(`${workspace.path}${sep}`))
      .sort((left, right) => right.path.length - left.path.length)[0]
    if (owned === undefined) return fallback
    return { workspaceId: owned.id, workspaceTitle: owned.title, workspacePath: owned.path }
  } catch {
    return fallback
  }
}

/** Registered workspaces, or undefined when the host has no usable registry. */
function listRegistryWorkspaces() {
  const registry = currentRegistry()
  if (registry === undefined) return undefined
  try {
    const rows = registry.list()
    return Array.isArray(rows) ? rows : undefined
  } catch (error) {
    runtime.status.lastWorkspaceError = `list: ${error?.message ?? error}`
    trace(`workspace:list failed ${error?.message ?? error}`)
    return undefined
  }
}

/**
 * Resolve a requirement's workspace choice: a registry id or its absolute
 * path. An empty key means "the configured directory", not an error; a
 * non-empty key the registry cannot match is a mistake worth reporting.
 */
function resolveWorkspace(key) {
  if (typeof key !== 'string' || key === '') return undefined
  const owned = (listRegistryWorkspaces() ?? []).find(workspace => workspace.id === key || workspace.path === key)
  if (owned !== undefined) return owned
  // The compose picker also lists buckets only issues have seen: a directory
  // no workspace owns keeps its requirements together by path. Picking one has
  // to land there instead of failing, while any other unknown key stays a
  // mistake worth reporting.
  const seen = (runtime.store?.entries('issues') ?? [])
    .map(([, row]) => row.issue)
    .find(issue => issue?.workspacePath === key)
  if (seen !== undefined) return { id: seen.workspaceId ?? null, title: seen.workspaceTitle ?? basename(key), path: key }
  throw new Error(`no such workspace: ${key}`)
}

/** Resolve a workspace key for the settings tab: registry, issue bucket, or a real directory. */
function settingsWorkspace(key) {
  if (typeof key !== 'string' || key === '') throw new Error('workspace is required')
  try {
    const found = resolveWorkspace(key)
    if (found !== undefined && typeof found.path === 'string') {
      return { id: found.id ?? null, title: found.title ?? basename(found.path), path: found.path }
    }
  } catch {}
  if (existsSync(key)) return { id: null, title: basename(key), path: key }
  throw new Error(`no such workspace: ${key}`)
}

/** Missing directories are uninitialized, not owned; symlinks still need validation. */
function projectDirectoryExists(path) {
  try { lstatSync(join(path, '.baton')); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/** Refresh authoritative project snapshots without replaying history. */
function refreshProjects() {
  if (!runtime.store) return
  runtime.domainOwner.verify()
  const listed = listRegistryWorkspaces()
  // An empty registry is the normal state of a fresh profile, not "no registry":
  // treating it as authoritative left a brand-new instance with zero projects and
  // the first ingress failed with "unresolved workspace" even though config.cwd
  // names the directory. Only a `undefined` list (registry missing or broken)
  // falls through here; an empty one keeps config.cwd as the sole project.
  const known = Array.isArray(listed) && listed.length > 0 ? listed : undefined
  const workspaces = known ?? (typeof config.cwd === 'string' && config.cwd !== '' ? [{ id: null, title: basename(config.cwd), path: config.cwd }] : undefined)
  if (!workspaces) {
    for (const project of runtime.projects.values()) project.error = 'workspace registry unavailable'
    runtime.status.lastProjectError = 'workspace registry unavailable'
    return
  }
  const normalized = []
  for (const workspace of workspaces) {
    if (typeof workspace?.path !== 'string' || !workspace.path) continue
    try { normalized.push({ ...workspace, sourcePath: workspace.path, path: realpathSync(workspace.path) }) }
    catch (error) {
      runtime.status.lastProjectError = `${workspace.path}: ${error.message}`
      const old = [...runtime.projects.values()].find(project => project.sourcePath === workspace.path || project.workspace.id === workspace.id)
      if (old) { old.error = runtime.status.lastProjectError; normalized.push({ ...old.workspace, unavailable: true }) }
    }
  }
  const active = new Set(normalized.map(workspace => workspace.path))
  for (const path of runtime.projects.keys()) if (!active.has(path)) runtime.projects.delete(path)
  const merged = { issues: new Map(), tasks: new Map() }
  const visited = new Set()
  for (const workspace of normalized) {
    if (visited.has(workspace.path)) continue
    visited.add(workspace.path)
    let project = runtime.projects.get(workspace.path)
    try {
      if (!project) {
        project = { workspace, snapshots: { issues: new Map(), tasks: new Map() } }
        runtime.projects.set(workspace.path, project)
      }
      project.sourcePath = workspace.sourcePath ?? project.sourcePath
      if (workspace.unavailable) throw new Error(project.partialError ?? 'workspace unavailable')
      if (!project.files) {
        let files = runtime.projectOwners.get(workspace.path)
        if (!files && projectDirectoryExists(workspace.path)) {
          files = new ProjectFiles(workspace.path)
          files.acquireProjectOwner()
          runtime.projectOwners.set(workspace.path, files)
        }
        project.files = files
      }
      project.workspace = workspace
      if (!project.files) {
        project.error = project.partialError
        runtime.projectSettings.delete(workspace.path)
        continue
      }
      project.files.verifyProjectOwner()
      project.workspace = workspace
      const errors = []
      let projectIntent
      try { projectIntent = project.files.readIntent() } catch (error) { errors.push(`intent: ${error?.message ?? error}`); projectIntent = true }
      if (projectIntent) errors.push('incomplete project write requires manual inspection')
      for (const kind of ['issues', 'tasks', 'events']) {
        const result = project.files.scan(kind)
        errors.push(...result.errors.map(error => `${kind}/${error.id}: ${error.message}`))
        if (kind !== 'events') project.snapshots[kind] = result.records
      }
      for (const [id, task] of project.snapshots.tasks) {
        if (task.issueId && !project.snapshots.issues.has(task.issueId)) errors.push(`tasks/${id}: issue ${task.issueId} missing from project`)
      }
      for (const [id, issue] of project.snapshots.issues) {
        for (const taskId of issue.tasks ?? []) {
          const task = project.snapshots.tasks.get(taskId)
          if (!task || task.issueId !== id) errors.push(`issues/${id}: task ${taskId} missing or belongs to another issue`)
        }
      }
      const settings = readProjectSettings(workspace.path)
      project.settings = settings
      if (settings.error) errors.push(`settings: ${settings.error}`)
      else runtime.projectSettings.set(workspace.path, settings.values)
      // Project-level bots travel with the project (<workspace>/.baton/bots.json).
      // A bad file yields no bots from this project and a reported error; unlike
      // settings it does not make the project unavailable (global bots and the
      // project's issues still work).
      const bots = readProjectBots(workspace.path)
      project.bots = bots
      if (bots.error) runtime.status.lastRoleError = `${workspace.path}: ${bots.error}`
      if (errors.length === 0 && !projectIntent) {
        // The project is clean: a leftover local write intent (crash after the
        // local intent landed, or after an operator repaired the project files)
        // must not keep the project quarantined or block the next restart.
        const localIntentKey = `projectWrite-${createHash('sha256').update(workspace.path).digest('hex')}`
        for (const [key, row] of runtime.store.entries('meta')) {
          if (key === localIntentKey || (row?.value?.kind === 'projectWrite' && row.value.root === workspace.path)) {
            runtime.store.del('meta', key)
          }
        }
        project.partialError = undefined
        project.error = undefined
      } else {
        project.error = project.partialError ?? (errors.length ? errors.join('; ') : undefined)
      }
    } catch (error) {
      if (!project) { project = { workspace, snapshots: { issues: new Map(), tasks: new Map() } }; runtime.projects.set(workspace.path, project) }
      project.error = String(error?.message ?? error)
    }
    if (project.error) runtime.status.lastProjectError = `${workspace.path}: ${project.error}`
    for (const kind of ['issues', 'tasks']) {
      for (const [id, record] of project.snapshots[kind]) {
        if (merged[kind].has(id)) {
          project.error = `duplicate ${kind} id: ${id}`
          runtime.status.lastProjectError = project.error
          const other = runtime.projects.get(merged[kind].get(id)[kind === 'issues' ? 'issue' : 'task'].workspacePath)
          if (other) other.error = project.error
          continue
        }
        const value = { ...record, workspaceId: workspace.id, workspaceTitle: workspace.title, workspacePath: workspace.path }
        if (kind === 'issues') { value.comments ??= []; value.tasks ??= []; value.labels ??= []; value.wakeCount ??= 0 }
        merged[kind].set(id, { [kind === 'issues' ? 'issue' : 'task']: value })
      }
    }
  }
  runtime.store.setProjectSnapshot('issues', merged.issues)
  runtime.store.setProjectSnapshot('tasks', merged.tasks)
}

/** Create ownership only for a write, then re-read every baseline under it. */
function prepareProjectWrite(project) {
  if (!project || project.error) throw new Error(`project unavailable or invalid: ${project?.error ?? 'unresolved workspace'}`)
  if (!project.files) {
    try {
      const files = new ProjectFiles(project.workspace.path)
      files.acquireProjectOwner()
      runtime.projectOwners.set(project.workspace.path, files)
      project.files = files
    } catch (error) {
      project.error = String(error?.message ?? error)
      runtime.status.lastProjectError = `${project.workspace.path}: ${project.error}`
      throw new Error(`project unavailable or invalid: ${project.error}`, { cause: error })
    }
    refreshProjects()
    project = runtime.projects.get(project.workspace.path)
  }
  if (!projectAvailable({ workspacePath: project?.workspace.path })) throw new Error(`project unavailable or invalid: ${project?.error ?? 'unresolved workspace'}`)
  return project
}

function projectAvailable(value) {
  const project = runtime.projects.get(value?.workspacePath)
  if (!project || project.error || !project.files) return false
  try { runtime.domainOwner.verify(); project.files.verifyProjectOwner(); return true } catch (error) {
    project.error = `project owner lost: ${error?.message ?? error}`
    runtime.status.lastProjectError = project.error
    return false
  }
}

/** Workspace paths whose project layer this instance should read. */
function knownWorkspacePaths() {
  const paths = new Set()
  for (const workspace of listRegistryWorkspaces() ?? []) {
    if (typeof workspace?.path === 'string' && workspace.path !== '') paths.add(workspace.path)
  }
  for (const [, row] of runtime.store?.entries('issues') ?? []) {
    const path = row.issue?.workspacePath
    if (typeof path === 'string' && path !== '' && existsSync(path)) paths.add(path)
  }
  return [...paths]
}

/** Re-read every project layer. A broken file is reported, never fatal. */
function refreshProjectSettings() {
  refreshProjects()
}

/** One requirement's project layer (empty when it inherits everything). */
function settingsFor(issue) {
  const path = issue?.workspacePath
  if (typeof path !== 'string' || path === '') return {}
  return runtime.projectSettings.get(path) ?? {}
}

/** A knob's value for one requirement: project layer first, then global. */
function knob(issue, key) {
  const value = settingsFor(issue)[key]
  return value === undefined ? config[key] : value
}

  return {
    describeWorkspaceById, describeWorkspace, listRegistryWorkspaces, resolveWorkspace, settingsWorkspace,
    projectDirectoryExists, refreshProjects, prepareProjectWrite, projectAvailable, knownWorkspacePaths,
    refreshProjectSettings, settingsFor, knob,
  }
}
