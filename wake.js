/**
 * Delivering one wake: dedupe against the durable intent, open or reuse the
 * target session, re-apply the role policy, then follow up with the message.
 * Never waits for the turn it started (a tool in that turn would deadlock the pump).
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { buildWakeMessage } from './wake-message.js'

/**
 * @param {object} deps
 * @param {object} deps.ctx plugin context (`get`, `sessions`).
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {{keep: Function}} deps.retirement session retirement tracker.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the issue's project is readable.
 * @param {(origin: unknown) => boolean} deps.isLocalOrigin whether a session origin is this machine.
 * @param {(sessionId: string) => (string|null)} deps.roleOf role bound to a session.
 * @param {(id: string) => (object|undefined)} deps.getRole one role.
 * @param {(sessionId: string) => string} deps.applyRolePolicy re-apply a bound role's tool policy.
 * @param {Function} deps.wakePending wake an agent that has queued messages.
 * @param {Function} deps.reuseAgent the live handle of an existing session.
 * @param {Function} deps.createAgent open a fresh wake session.
 */
export function createWake({ ctx, runtime, config, retirement, refreshProjects, projectAvailable, isLocalOrigin, roleOf, getRole, applyRolePolicy, wakePending, reuseAgent, createAgent }) {
/** Resolve after `ms`; bounds waits so a pump can never hang for good. */
function delay(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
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
  const message = buildWakeMessage(event, decision, targetKey)
  const boundRole = roleOf(plannedSessionId) ?? null
  const rolePrompt = boundRole === null ? undefined : getRole(boundRole)?.prompt
  if (typeof rolePrompt === 'string' && rolePrompt.trim() !== '') {
    message.content[0].text = `${rolePrompt.trim()}\n\n${message.content[0].text}`
  }
  const doneKey = `wake:${message.id}`
  if (!await runtime.store.flush()) throw new Error(`cannot verify durable wake state: ${runtime.store.lastWriteError}`)
  const prior = runtime.store.get('meta', doneKey)?.value
  if (prior !== undefined && (prior.eventId !== event.id || (decision.mode === 'reuse' && prior.sessionId !== decision.sessionId))) {
    throw new Error(`wake identity collision or unverifiable legacy wake ${message.id}`)
  }
  if (prior?.delivered === true || (prior !== undefined && prior.phase === undefined)) {
    runtime.status.lastSkip = `${message.id} already delivered`
    return
  }
  const sessionId = decision.mode === 'fresh'
    ? (prior?.sessionId ?? plannedSessionId)
    : decision.sessionId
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
    if (event.type === 'task.recovery') return currentTask?.state === 'queued' && currentTask.sessionId === event.payload?.wake?.sessionId && isLocalOrigin(currentTask.sessionOrigin)
    return true
  }
  let agent
  if (prior !== undefined) {
    if (prior.eventId !== event.id || prior.sessionId !== sessionId) throw new Error(`wake identity collision for ${message.id}`)
    if (!stillValid()) throw new Error(`project or recovery state unavailable before session access: ${event.id}`)
    agent = await reuseAgent(sessionId)
    if (!stillValid()) throw new Error(`project or recovery state unavailable after session access: ${event.id}`)
    const policy = applyRolePolicy(agent.id)
    if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
    if (!stillValid()) throw new Error(`project or recovery state unavailable before wake: ${event.id}`)
    const pending = [...(agent.inbox?.nextTurn ?? []), ...(agent.inbox?.nextStep ?? [])]
    const queued = pending.find(item => item.id === message.id)
    if (queued !== undefined) {
      if (JSON.stringify(queued.content) !== JSON.stringify(message.content)) throw new Error(`wake identity collision for ${message.id}`)
      if (agent.status === 'idle') await wakePending(agent, doneKey, prior, stillValid)
    } else {
      const query = ctx.get('sessionQuery')
      if (typeof query?.readSession !== 'function') throw new Error(`cannot verify wake ${message.id}: sessionQuery unavailable`)
      const { events } = await query.readSession(sessionId)
      const recorded = events.some(item => item.type === 'agent/inbox/spliced' && item.data?.inserted?.some(input => input.id === message.id && JSON.stringify(input.content) === JSON.stringify(message.content)))
      if (!recorded) throw new Error(`wake ${message.id} delivery uncertain; manual confirmation required`)
    }
    if (!await ctx.sessions.flush(agent.session)) throw new Error(`cannot persist reconciled session wake ${message.id}`)
    runtime.store.put('meta', doneKey, { value: { ...prior, delivered: true } })
    if (!await runtime.store.flush()) throw new Error('cannot persist reconciled wake')
    return
  }
  runtime.store.put('meta', doneKey, { value: { phase: 'intent', sessionId, eventId: event.id } })
  if (!await runtime.store.flush()) throw new Error('cannot persist wake intent; no session was started')
  if (!stillValid()) throw new Error(`project or recovery state unavailable before session access: ${event.id}`)
  agent = decision.mode === 'fresh'
    ? await createAgent(decision.preset, issueId, sessionId)
    : await reuseAgent(sessionId)
  if (!stillValid()) throw new Error(`project or recovery state unavailable after session access: ${event.id}`)

  const policy = applyRolePolicy(agent.id)
  if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
  if (!stillValid()) throw new Error(`project or recovery state unavailable before wake: ${event.id}`)
  // A comment or rejection resumes a session the requirement just retired.
  // Dropping the pending retirement is what keeps that conversation alive.
  retirement.keep(agent.id)
  agent.followup(message)
  // Capture the idle promise before the flush: a fast turn can finish early.
  //
  // Never wait for the whole turn here. This runs inside the pump, and the
  // turn it just started may call a workbench tool, whose `pumpNow()` needs
  // this same pump to finish — waiting deadlocked both until a restart. A
  // short bounded window is enough for the wake message to be spliced.
  const idle = agent.whenIdle()
  await Promise.race([idle.catch(() => undefined), delay(config.wakeFlushTimeoutMs)])
  if (!await ctx.sessions.flush(agent.session)) throw new Error(`cannot persist session wake ${message.id}`)
  runtime.store.put('meta', doneKey, { value: { at: Date.now(), sessionId: agent.id, eventId: event.id, delivered: true } })
  if (!await runtime.store.flush()) throw new Error('cannot persist wake delivery')
  runtime.status.lastWake = { eventId: event.id, sessionId: agent.id, mode: decision.mode }
}

  return { wake }
}
