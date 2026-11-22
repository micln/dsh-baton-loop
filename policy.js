/**
 * Wake policy: the deterministic half of the two-stage design.
 *
 * Ingress never wakes anything (stage 1 stores an event); this module decides
 * whether an event wakes a session, which one, and records why (stage 2). The
 * chain is a fixed priority list — first match wins, no scoring, no model.
 *
 * @module dsh-workbench/policy
 */

/** Decision levels, highest priority first. */
export const LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3', 'L4'])

/** Parse `"23:30-08:00"` into minutes of day; invalid ranges are dropped. */
export function parseQuietHours(ranges) {
  const out = []
  for (const raw of ranges ?? []) {
    const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(raw).trim())
    if (match === null) continue
    const start = Number(match[1]) * 60 + Number(match[2])
    const end = Number(match[3]) * 60 + Number(match[4])
    if (start === end) out.push({ start: 0, end: 1440 })
    else out.push({ start, end })
  }
  return out
}

/** Whether one instant falls inside any quiet range (wrapping midnight works). */
export function inQuietHours(ts, ranges) {
  for (const range of ranges) {
    const date = new Date(ts)
    const minutes = date.getHours() * 60 + date.getMinutes()
    if (range.start < range.end) {
      if (minutes >= range.start && minutes < range.end) return true
    } else if (minutes >= range.start || minutes < range.end) return true
  }
  return false
}

/** Match one rule's `when` clause against an event. Every present field must match. */
export function ruleMatches(rule, event) {
  const when = rule.when ?? {}
  if (when.type !== undefined && when.type !== event.type) return false
  if (when.typePrefix !== undefined && !event.type.startsWith(when.typePrefix)) return false
  if (when.source !== undefined && when.source !== event.source) return false
  if (when.partitionPrefix !== undefined && !event.partition.startsWith(when.partitionPrefix)) return false
  if (when.subjectKind !== undefined && event.subject?.kind !== when.subjectKind) return false
  if (when.label !== undefined) {
    const labels = event.payload?.labels ?? event.payload?.label
    if (Array.isArray(labels)) {
      if (!labels.includes(when.label)) return false
    } else if (labels !== when.label) return false
  }
  return true
}

/**
 * Decide what one event should wake, without side effects.
 *
 * Priority chain (first match wins):
 *   L0 completion receipt  -> the session that dispatched the task
 *   L1 task thread         -> the task's own session
 *   L2 issue primary       -> the issue's main session
 *   L3 rules               -> stored data, editable at runtime
 *   L4 unrouted            -> nobody; the event waits in the queue
 *
 * @param event - bus event.
 * @param context - rules, task lookup, issue lookup (all optional-safe).
 * @returns decision record (never throws on missing data).
 */
export function decide(event, context) {
  const { rules = [], tasks = () => undefined, issues = () => undefined } = context
  const eventSession = event.sourceSessionId ?? event.payload?.bySessionId

  // L-target: the producer named the destination itself, so no rule is consulted.
  // This is the escape hatch that keeps the chain from needing a rule per case.
  const explicit = event.payload?.wake
  if (typeof explicit === 'object' && explicit !== null) {
    if (explicit.mode === 'fresh') {
      return { level: 'L-target', mode: 'fresh', preset: explicit.preset, reason: 'producer named a fresh session' }
    }
    if (typeof explicit.sessionId === 'string' && explicit.sessionId !== '') {
      if (explicit.sessionId === eventSession) {
        return { level: 'L-target', mode: 'none', reason: 'producer named the producing session' }
      }
      return { level: 'L-target', mode: 'reuse', sessionId: explicit.sessionId, reason: 'producer named a session' }
    }
  }

  // Moving a requirement between projects is bookkeeping: waking anyone for it
  // would restart work for a metadata edit.
  if (event.type === 'issue.relocated') {
    return { level: 'L2', mode: 'none', reason: 'project metadata change' }
  }

  // Editing a requirement's text is bookkeeping, like relocating it: waking a
  // session for a typo fix would restart work for a metadata change.
  if (event.type === 'issue.updated') {
    return { level: 'L2', mode: 'none', reason: 'requirement text edit' }
  }

  // Acceptance ends the work: the follower session is retired right after this
  // event, so waking it only burns one interrupted turn. A rejection still
  // wakes it, because that is how the work continues.
  if (event.type === 'issue.reviewed' && event.payload?.verdict === 'accept') {
    return { level: 'L2', mode: 'none', reason: 'acceptance ends the work' }
  }

  // An automatic stop is the end of the line, not a request for more work: the
  // sweep already woke this session `reliveLimit` times without progress, so
  // waking it again would re-open the requirement it just stopped and burn a turn
  // for nothing. A human blocking a requirement still wakes its owner.
  if (event.type === 'issue.blocked' && event.payload?.automated === true) {
    return { level: 'L2', mode: 'none', reason: 'automatic stop ends the work' }
  }

  if (event.type === 'task.completed' || event.type === 'task.failed') {
    const task = tasks(event.payload?.taskId)
    const initiator = task?.initiator?.sessionId
    if (event.payload?.notify !== false && typeof initiator === 'string' && initiator !== '') {
      return { level: 'L0', mode: 'reuse', sessionId: initiator, reason: 'task completion returns to the initiator' }
    }
  }

  if (event.subject?.kind === 'task') {
    const task = tasks(event.subject.id)
    if (typeof task?.sessionId === 'string' && task.sessionId !== '') {
      // A worker must not wake itself: that is an infinite loop, not a wake.
      if (task.sessionId === eventSession) {
        return { level: 'L1', mode: 'none', reason: 'self trigger on task thread' }
      }
      return { level: 'L1', mode: 'reuse', sessionId: task.sessionId, reason: 'task thread subscription' }
    }
  }

  if (event.subject?.kind === 'issue') {
    const issue = issues(event.subject.id)
    if (issue !== undefined && issue.state === 'closed') {
      return { level: 'L2', mode: 'none', reason: 'issue is closed' }
    }
    // The follower session that owns the requirement now is the better address
    // than the session that happened to create the requirement.
    const target = typeof issue?.leadSessionId === 'string' && issue.leadSessionId !== ''
      ? issue.leadSessionId
      : issue?.mainSessionId
    if (typeof target === 'string' && target !== '') {
      if (target === eventSession) {
        return { level: 'L2', mode: 'none', reason: 'self trigger on issue session' }
      }
      return { level: 'L2', mode: 'reuse', sessionId: target, reason: 'issue follower session' }
    }
  }

  for (const rule of rules) {
    if (rule.disabled === true) continue
    if (!ruleMatches(rule, event)) continue
    const action = rule.then ?? {}
    if (action.mode === 'fresh') {
      return {
        level: 'L3',
        mode: 'fresh',
        preset: action.preset,
        reason: `rule ${rule.id}`,
        ruleId: rule.id,
      }
    }
    if (typeof action.sessionId === 'string' && action.sessionId !== '') {
      if (action.sessionId === eventSession) {
        return { level: 'L3', mode: 'none', reason: `rule ${rule.id}: self trigger` }
      }
      return {
        level: 'L3',
        mode: 'reuse',
        sessionId: action.sessionId,
        reason: `rule ${rule.id}`,
        ruleId: rule.id,
      }
    }
  }

  return { level: 'L4', mode: 'none', reason: 'unrouted' }
}

/**
 * Apply the cost gates that sit between a decision and a wake.
 * Order matters: cheap structural checks before anything that touches state.
 * @param decision - output of {@link decide}.
 * @param context - depth, budget, concurrency, quiet hours, clock.
 * @returns the decision plus a suppression reason when it must not wake.
 */
export function gate(decision, context) {
  const {
    depth = 0,
    maxDepth = 3,
    quietRanges = [],
    now = Date.now(),
    issueWakeCount = 0,
    perIssueWakeBudget = 20,
    activeWakes = 0,
    maxConcurrentWakes = 3,
  } = context

  if (decision.mode === 'none') return { decision, suppressed: decision.reason === 'unrouted' ? 'unrouted' : 'self_trigger' }
  if (depth > maxDepth) return { decision, suppressed: 'depth' }
  if (inQuietHours(now, quietRanges)) return { decision, suppressed: 'quiet_hours' }
  if (issueWakeCount >= perIssueWakeBudget) return { decision, suppressed: 'budget' }
  if (activeWakes >= maxConcurrentWakes) return { decision, suppressed: 'concurrency' }
  return { decision, suppressed: undefined }
}

/** Stable identity of one decision, used to dedupe replay and audit rows. */
export function decisionKey(eventSeq, subscriptionId) {
  // Host per-record keys must be path safe: no colons.
  return `${subscriptionId}-${eventSeq}`
}
