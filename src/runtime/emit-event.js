/**
 * The single write path for one event.
 *
 * Project-scoped events are written to `<workspace>/.baton/` first (intent,
 * event file, then the issue/task file), then appended to the local bus; a
 * failure part-way is quarantined on the project for manual repair. Events with
 * no project (local-only tasks) go straight to the local bus.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { eventIdOf, normalizeEvent } from '../domain/bus.js'
import { foldIssue, foldTask } from '../domain/issue.js'
import { validateRecord } from '../storage/project-files.js'

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {() => (string|undefined)} deps.localSessionOrigin this machine's session origin marker.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {(value: object) => boolean} deps.projectAvailable whether a project is readable and owned.
 * @param {(project: object) => object} deps.prepareProjectWrite take project ownership for a write.
 * @param {(issue: object) => (object|null)} deps.autoAssignTarget role that would claim an owner-less issue.
 * @param {() => void} deps.schedulePump re-queue the pump.
 */
export function createEmitSerial({ runtime, config, localSessionOrigin, refreshProjects, projectAvailable, prepareProjectWrite, autoAssignTarget, schedulePump }) {
async function emitSerial(input, expectedIssue, expectedAutoAssignment) {
  runtime.domainOwner.verify()
  // Caller-supplied session ids do not establish local ownership.
  if (input?.type === 'task.dispatched') input = { ...input, payload: { ...input.payload, sessionOrigin: input.payload?.mode === 'fresh' ? localSessionOrigin() : null } }
  const checked = normalizeEvent(input, { seq: (runtime.store.get('meta', 'seq')?.value ?? 0) + 1, now: Date.now() })
  if (checked.errors.length) throw Object.assign(new Error(checked.errors.join('; ')), { code: 'invalid_event' })
  const key = checked.event.dedupeKey
  const seen = runtime.store.get('dedupe', key)
  if (seen !== undefined) return { event: runtime.store.get('log', eventIdOf(seen.seq))?.event, duplicate: true, errors: [] }
  refreshProjects()
  const payload = checked.event.payload
  const issueId = payload.issueId ?? (input.subject?.kind === 'issue' ? input.subject.id : undefined)
  const taskId = payload.taskId ?? (input.subject?.kind === 'task' ? input.subject.id : undefined)
  const task = taskId && runtime.store.get('tasks', taskId)?.task
  let issue = (issueId ?? task?.issueId) && runtime.store.get('issues', issueId ?? task.issueId)?.issue
  if (expectedIssue && (!issue || issue.state !== 'ready' || issue.assignee !== expectedIssue.assignee || issue.leadSessionId !== expectedIssue.leadSessionId || issue.workspacePath !== expectedIssue.workspacePath)) {
    throw new Error(`issue changed before starting ${expectedIssue.id}; inspect the created session`)
  }
  if (expectedAutoAssignment && (!issue || !projectAvailable(issue) || (issue.state !== 'pool' && issue.state !== 'open') || issue.assignee !== null || issue.autoAssign === false || autoAssignTarget(issue)?.id !== expectedAutoAssignment)) {
    return { skipped: true, errors: [] }
  }
  let project = issue && runtime.projects.get(issue.workspacePath)
  if (!project && input.type === 'issue.created') {
    let cwd = payload.workspacePath ?? payload.cwd ?? config.cwd
    try { if (cwd) cwd = realpathSync(cwd) } catch { /* unresolved paths have no owner */ }
    project = [...runtime.projects.values()].filter(item => cwd === item.workspace.path || cwd?.startsWith(`${item.workspace.path}${sep}`)).sort((a, b) => b.workspace.path.length - a.workspace.path.length)[0]
  }
  const localOnly = !issueId && (!taskId || (task?.localOnly === true) || input.type === 'task.dispatched')
  if (!project && localOnly) {
    const result = runtime.bus.append(input)
    if (taskId && input.type.startsWith('task.')) {
      const next = foldTask(task, result.event)
      if (next !== undefined && next !== task) runtime.store.put('tasks', taskId, { task: { ...next, localOnly: true }, localOnly: true })
    }
    if (!await runtime.store.flush()) throw new Error(`cannot persist local event: ${runtime.store.lastWriteError}`)
    schedulePump()
    return result
  }
  if (input.type === 'issue.created') {
    project = prepareProjectWrite(project)
    issue = issueId && runtime.store.get('issues', issueId)?.issue
  }
  if (!project || !projectAvailable({ workspacePath: project.workspace.path })) throw new Error(`project unavailable or invalid: ${project?.error ?? issueId ?? taskId ?? 'unresolved workspace'}`)
  if (task && issue && task.workspacePath !== issue.workspacePath) throw new Error('task and issue belong to different projects')
  if (input.type !== 'issue.created' && issueId && !issue) throw new Error(`issue not found: ${issueId}`)
  if (input.type === 'issue.created' && issue) throw new Error(`issue already exists: ${issueId}`)
  const sharedId = `event-${randomUUID()}`
  const intentKey = `projectWrite-${createHash('sha256').update(project.workspace.path).digest('hex')}`
  const info = { eventId: sharedId, localEventId: checked.event.id, type: input.type, subject: input.subject ?? null, createdAt: Date.now() }
  const intent = { ...info, kind: 'projectWrite', version: 1, root: project.workspace.path }
  // Preflight everything that will be written before the project intent is
  // created. A malformed id or record must fail this request cleanly instead of
  // leaving an intent + partial event that quarantines the whole project.
  const { cwd: _cwd, workspacePath: _workspacePath, workspaceId: _workspaceId, workspaceTitle: _workspaceTitle, ...portablePayload } = checked.event.payload
  const shared = { ...checked.event, id: sharedId, payload: portablePayload }
  delete shared.seq
  for (const field of ['causationId', 'correlationId']) {
    const reference = shared[field]
    if (reference !== undefined) {
      const mapped = runtime.store.get('meta', `sharedEvent:${reference}`)?.value
      if (mapped) shared[field] = mapped
      else { delete shared[field]; shared[`unresolved${field[0].toUpperCase()}${field.slice(1)}`] = reference }
    }
  }
  validateRecord('events', sharedId, shared)
  const augmented = { ...checked.event, payload: { ...payload, workspaceId: project.workspace.id, workspaceTitle: project.workspace.title, workspacePath: project.workspace.path } }
  let nextIssue
  if (issueId && (input.type.startsWith('issue.') || input.type === 'task.dispatched')) {
    const next = foldIssue(issue, augmented)
    if (next !== undefined && next !== issue) {
      const { workspaceId, workspaceTitle, workspacePath, cwd, ...portable } = next
      portable.comments = portable.comments.map(({ seq, ...comment }) => comment)
      nextIssue = validateRecord('issues', issueId, portable)
    }
  }
  let nextTask
  if (taskId && input.type.startsWith('task.')) {
    const next = foldTask(task, augmented)
    if (next !== undefined && next !== task) {
      const { workspaceId, workspaceTitle, workspacePath, cwd, ...portable } = next
      nextTask = validateRecord('tasks', taskId, portable)
    }
  }
  runtime.store.put('meta', intentKey, { value: intent })
  if (!await runtime.store.flush()) throw new Error(`cannot persist project write intent: ${runtime.store.lastWriteError}`)
  let stage = 'project intent'
  try {
    if (!projectAvailable({ workspacePath: project.workspace.path })) throw new Error('project ownership lost before write')
    const token = project.files.beginIntent(info)
    stage = 'event'
    project.files.write('events', sharedId, shared)
    if (nextIssue !== undefined) {
      stage = 'issue'
      project.files.write('issues', issueId, nextIssue)
    }
    if (nextTask !== undefined) {
      stage = 'task'
      project.files.write('tasks', taskId, nextTask)
    }
    stage = 'local queue'
    runtime.domainOwner.verify()
    project.files.verifyProjectOwner()
    const result = runtime.bus.append(input)
    runtime.store.put('meta', `sharedEvent:${result.event.id}`, { value: sharedId })
    runtime.store.put('meta', `eventProject:${result.event.id}`, { value: { workspaceId: project.workspace.id, path: project.workspace.path } })
    if (!await runtime.store.flush()) throw new Error(String(runtime.store.lastWriteError))
    stage = 'finish project intent'
    runtime.domainOwner.verify()
    project.files.verifyProjectOwner()
    project.files.endIntent(token)
    stage = 'clear local intent'
    runtime.store.del('meta', intentKey)
    if (!await runtime.store.flush()) throw new Error(String(runtime.store.lastWriteError))
    refreshProjects()
    schedulePump()
    return result
  } catch (error) {
    const message = `project write failed at ${stage}; earlier files may have committed; inspect and repair before resuming: ${error?.message ?? error}`
    project.partialError = message
    project.error = message
    runtime.status.lastProjectError = message
    throw Object.assign(new Error(message, { cause: error }), { code: 'project_write_ambiguous' })
  }
}

  return emitSerial
}
