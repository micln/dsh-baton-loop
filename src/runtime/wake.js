/**
 * Delivering one wake: dedupe against the durable intent, open or reuse the
 * target session, re-apply the role policy, then follow up with the message.
 * Never waits for the turn it started (a tool in that turn would deadlock the pump).
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { buildWakeMessage, progressNoteFor, wakeMessageText } from './wake-message.js'
import { reviewStillWanted } from './auto-review.js'
import { mrReviewStillWanted } from '../integrations/mr-link.js'
import { stageWakeStillWanted } from './stages.js'

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (recordedMessage/flush).
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {{keep: Function}} deps.retirement session retirement tracker.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the issue's project is readable.
 * @param {(origin: unknown) => boolean} deps.isLocalOrigin whether a session origin is this machine.
 * @param {(sessionId: string) => (string|null)} deps.roleOf role bound to a session.
 * @param {(id: string) => (object|undefined)} deps.getRole one role.
 * @param {(sessionId: string) => string} deps.applyRolePolicy re-apply a bound role's tool policy.
 * @param {(sessionId: string) => Promise<string>} deps.applyRoleSkills apply the bound role's skill selection.
 * @param {Function} deps.wakePending wake an agent that has queued messages.
 * @param {Function} deps.reuseAgent the live handle of an existing session.
 * @param {Function} deps.createAgent open a fresh wake session.
 */
export function createWake({ agentRuntime, runtime, config, retirement, refreshProjects, projectAvailable, isLocalOrigin, roleOf, getRole, applyRolePolicy, applyRoleSkills, wakePending, reuseAgent, createAgent }) {
/**
 * Apply the bound bot's tool, MCP and skill policy before it gets any work.
 * A failure must not fall through to an unrestricted wake.
 */
async function enforceRolePolicy(agent) {
  const policy = applyRolePolicy(agent.id)
  if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
  const skills = await applyRoleSkills(agent.id)
  if (skills === 'failed' || skills === 'missing' || skills === 'no-agent') throw new Error(`cannot apply bot skill policy for ${agent.id}: ${skills}`)
}

/** Resolve after `ms`; bounds waits so a pump can never hang for good. */
function delay(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/** Prompt marker: the bot whose prompt already opened this session. */
function promptMarkKey(sessionId) {
  return `rolePrompt_${sessionId}`
}

/** Record that this bot's prompt already opened the session. */
function markPrompted(sessionId, roleId) {
  runtime.store.put('meta', promptMarkKey(sessionId), { value: { role: roleId, at: Date.now() } })
}

/** A bot's prompt, trimmed; empty when the bot is gone or has no prompt. */
function rolePromptText(roleId) {
  const prompt = roleId === null ? undefined : getRole(roleId)?.prompt
  return typeof prompt === 'string' ? prompt.trim() : ''
}

/**
 * Which bot prompt this wake should inject, if any. A session hears its bot's
 * instructions once: the first wake after creation, or the first wake after the
 * session was bound to a different bot. Hosts that expose agent-scoped system
 * prompt sections get the prompt from roles.js there (applied on bind, save,
 * delete and agent creation), so the wake message must not repeat it. Older
 * hosts keep the first-wake prefix, where the marker below still applies.
 */
function freshPromptRole(sessionId) {
  if (typeof agentRuntime.supportsScopedSystemPrompt === 'function' && agentRuntime.supportsScopedSystemPrompt()) return null
  const boundRole = roleOf(sessionId) ?? null
  if (boundRole === null || rolePromptText(boundRole) === '') return null
  const marker = runtime.store.get('meta', promptMarkKey(sessionId))?.value
  return marker?.role === boundRole ? null : boundRole
}

/** The requirement whose progress a wake would carry (a task wake uses its issue). */
function progressIssue(event) {
  const task = event.payload?.taskId ? runtime.store.get('tasks', event.payload.taskId)?.task : undefined
  const issueId = event.subject?.kind === 'issue' ? event.subject.id : event.payload?.issueId ?? task?.issueId
  return issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
}

/** Deliver one wake into an existing or a fresh session. */
async function wake(event, decision, issueId, issueLeadTarget = false) {
  // The session is decided before the message: a bot bound to a fresh session
  // (a task dispatched by bot id) contributes its prompt to the message, and the
  // dedupe compares queued content byte for byte.
  const plannedSessionId = decision.mode === 'fresh'
    ? (event.payload?.sessionId ?? `session-wb-${randomUUID()}`)
    : decision.sessionId
  const targetKey = decision.mode === 'fresh'
    ? `fresh:${decision.preset ?? 'default'}`
    : `reuse:${decision.sessionId}`
  // A per-requirement worktree (worktreeMode: per-issue) is named in every wake
  // of that requirement; without one the message is unchanged.
  const owner = issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
  const wakeContext = { worktree: owner?.worktree, workspacePath: owner?.workspacePath }
  const message = buildWakeMessage(event, decision, targetKey, wakeContext)
  const doneKey = `wake:${message.id}`
  if (!await runtime.store.flush()) throw new Error(`cannot verify durable wake state: ${runtime.store.lastWriteError}`)
  const prior = runtime.store.get('meta', doneKey)?.value
  if (prior !== undefined && (prior.eventId !== event.id || (decision.mode === 'reuse' && prior.sessionId !== decision.sessionId))) {
    throw new Error(`wake identity collision or unverifiable legacy wake ${message.id}`)
  }
  if (prior?.delivered === true || (prior !== undefined && prior.phase === undefined)) {
    runtime.status.lastSkip = `${message.id} already delivered`
    return { delivered: false }
  }
  const sessionId = decision.mode === 'fresh'
    ? (prior?.sessionId ?? plannedSessionId)
    : decision.sessionId
  // The bot prompt opens the conversation once, not every wake. The decision is
  // made once, when the intent is written, and the intent then carries it: a
  // replay must rebuild byte-identical content even if the binding moved.
  let promptRole = null
  let promptText = ''
  if (prior !== undefined) {
    promptRole = prior.rolePrompt === true ? (prior.role ?? null) : null
    // The text is frozen in the intent with the decision: a replay must rebuild
    // byte-identical content even if the role prompt was edited or the role
    // was deleted between the intent and the retry. Legacy intents (written
    // before this field existed) fall back to the current role prompt.
    promptText = promptRole === null
      ? ''
      : (typeof prior.rolePromptText === 'string' ? prior.rolePromptText : rolePromptText(promptRole))
  } else {
    promptRole = freshPromptRole(plannedSessionId)
    promptText = promptRole === null ? '' : rolePromptText(promptRole)
  }
  // The progress section is frozen with the intent like the prompt decision:
  // the record may change before a replay, and the queued text must not.
  const progressNote = prior !== undefined ? (prior.progressNote ?? '') : progressNoteFor(event, progressIssue(event))
  if (progressNote !== '') message.text = wakeMessageText(event, decision, { ...wakeContext, progressNote })
  const prompt = promptText
  if (prompt !== '') message.text = `${prompt}\n\n${message.text}`
  const stillValid = () => {
    refreshProjects()
    const currentTask = event.payload?.taskId ? runtime.store.get('tasks', event.payload.taskId)?.task : undefined
    const currentIssueId = event.subject?.kind === 'issue' ? event.subject.id : event.payload?.issueId ?? currentTask?.issueId
    const currentIssue = currentIssueId === undefined ? undefined : runtime.store.get('issues', currentIssueId)?.issue
    if (currentIssueId !== undefined && (!currentIssue || !projectAvailable(currentIssue))) return false
    if (currentTask && !currentTask.localOnly && !projectAvailable(currentTask)) return false
    if (currentIssue?.state === 'closed') return false
    if (issueLeadTarget && (currentIssue?.leadSessionId !== decision.sessionId || !isLocalOrigin(currentIssue?.sessionOrigin))) return false
    if (event.type === 'issue.started') return currentIssue?.state === 'in_progress' && currentIssue.leadSessionId === event.payload?.sessionId && isLocalOrigin(currentIssue.sessionOrigin)
    if (event.type === 'task.dispatched') return currentTask?.state === 'queued' && currentTask.issueId === event.payload?.issueId && currentTask.mode === event.payload?.mode && currentTask.sessionId === event.payload?.sessionId && currentTask.prompt === event.payload?.prompt
    if (event.type === 'issue.recovery') return currentIssue?.state === 'in_progress' && currentIssue.leadSessionId === event.payload?.sessionId && isLocalOrigin(currentIssue.sessionOrigin)
    if (event.type === 'issue.review_requested') return reviewStillWanted(currentIssue, event)
    if (event.type === 'issue.mr_review_requested') return mrReviewStillWanted(currentIssue, event)
    if (event.type === 'issue.stage_advanced' || event.type === 'issue.stage_rejected') return stageWakeStillWanted(currentIssue, event)
    if (event.type === 'task.recovery') return currentTask?.state === 'queued' && currentTask.sessionId === event.payload?.wake?.sessionId && isLocalOrigin(currentTask.sessionOrigin)
    return true
  }
  let agent
  if (prior !== undefined) {
    if (prior.eventId !== event.id || prior.sessionId !== sessionId) throw new Error(`wake identity collision for ${message.id}`)
    if (!stillValid()) throw new Error(`project or recovery state unavailable before session access: ${event.id}`)
    agent = await reuseAgent(sessionId)
    if (!stillValid()) throw new Error(`project or recovery state unavailable after session access: ${event.id}`)
    await enforceRolePolicy(agent)
    if (!stillValid()) throw new Error(`project or recovery state unavailable before wake: ${event.id}`)
    const pending = agent.pending()
    const queued = pending.find(item => item.id === message.id)
    if (queued !== undefined) {
      if (queued.text !== message.text) throw new Error(`wake identity collision for ${message.id}`)
      if (agent.status() === 'idle') await wakePending(agent, doneKey, prior, stillValid)
    } else {
      const recorded = await agentRuntime.recordedMessage(sessionId, message.id)
      if (!recorded.available) throw new Error(`cannot verify wake ${message.id}: sessionQuery unavailable`)
      if (recorded.text !== message.text) throw new Error(`wake ${message.id} delivery uncertain; manual confirmation required`)
    }
    if (!await agentRuntime.flush(agent)) throw new Error(`cannot persist reconciled session wake ${message.id}`)
    if (promptRole !== null) markPrompted(agent.id, promptRole)
    runtime.store.put('meta', doneKey, { value: { ...prior, delivered: true } })
    if (!await runtime.store.flush()) throw new Error('cannot persist reconciled wake')
    return { delivered: true }
  }
  runtime.store.put('meta', doneKey, { value: { phase: 'intent', sessionId, eventId: event.id, rolePrompt: promptRole !== null, role: promptRole, ...(prompt === '' ? {} : { rolePromptText: prompt }), ...(progressNote === '' ? {} : { progressNote }) } })
  if (!await runtime.store.flush()) throw new Error('cannot persist wake intent; no session was started')
  if (!stillValid()) throw new Error(`project or recovery state unavailable before session access: ${event.id}`)
  agent = decision.mode === 'fresh'
    ? await createAgent(decision.preset, issueId, sessionId)
    : await reuseAgent(sessionId)
  if (!stillValid()) throw new Error(`project or recovery state unavailable after session access: ${event.id}`)

  await enforceRolePolicy(agent)
  if (!stillValid()) throw new Error(`project or recovery state unavailable before wake: ${event.id}`)
  // A comment or rejection resumes a session the requirement just retired.
  // Dropping the pending retirement is what keeps that conversation alive.
  retirement.keep(agent.id)
  agent.followup(message)
  // Claim the bot prompt as soon as the first wake is handed over. Waiting for
  // settle (up to wakeFlushTimeoutMs) let a second wake dispatched in the same
  // pump — issue.assigned then issue.started — see no marker and prepend the
  // whole prompt again. A crash before the flush is covered by the intent:
  // its frozen rolePrompt/rolePromptText rebuilds the same message on replay.
  if (promptRole !== null) markPrompted(agent.id, promptRole)
  // Capture the idle promise before the flush: a fast turn can finish early.
  //
  // Never wait for the whole turn here. This runs inside the pump, and the
  // turn it just started may call a workbench tool, whose `pumpNow()` needs
  // this same pump to finish — waiting deadlocked both until a restart. A
  // short bounded window is enough for the wake message to be spliced.
  const idle = agent.whenIdle()
  // The followup is already in the session's inbox. The bounded settle wait and
  // the delivery flush run as a separate phase so several wakes can overlap
  // without changing the order in which their followups were queued.
  const settle = async () => {
    await Promise.race([idle.catch(() => undefined), delay(config.wakeFlushTimeoutMs)])
    if (!await agentRuntime.flush(agent)) throw new Error(`cannot persist session wake ${message.id}`)
    runtime.store.put('meta', doneKey, { value: { at: Date.now(), sessionId: agent.id, eventId: event.id, delivered: true, rolePrompt: promptRole !== null, ...(progressNote === '' ? {} : { progressNote }) } })
    if (!await runtime.store.flush()) throw new Error('cannot persist wake delivery')
    runtime.status.lastWake = { eventId: event.id, sessionId: agent.id, mode: decision.mode }
  }
  return { delivered: true, settle }
}

  return { wake }
}
