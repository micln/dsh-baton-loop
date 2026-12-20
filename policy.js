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

/**
 * The subscription chain, in match order. This is the data the panel's
 * "event subscriptions" view renders; `decide()` below is the behaviour, and
 * the two must stay one story (same order, same targets).
 */
export const SUBSCRIPTION_CHAIN = Object.freeze([
  Object.freeze({ level: 'L-target', when: 'producer_wake', target: 'producer' }),
  Object.freeze({ level: 'L0', when: 'task_receipt', target: 'initiator' }),
  Object.freeze({ level: 'L1', when: 'task_subject', target: 'task' }),
  Object.freeze({ level: 'L2', when: 'issue_subject', target: 'issue' }),
  Object.freeze({ level: 'L3', when: 'stored_rule', target: 'rule' }),
  Object.freeze({ level: 'L4', when: 'nothing_matched', target: 'none' }),
])

/**
 * Events that are recorded but deliberately wake nobody, checked before the
 * chain. `when` holds exact payload fields; an empty object means "the type is
 * enough". The panel renders this table, so it must stay the implementation
 * rather than a copy of it.
 */
export const NO_WAKE_CASES = Object.freeze([
  Object.freeze({ id: 'relocated', type: 'issue.relocated', level: 'L2', when: Object.freeze({}), reason: 'project metadata change' }),
  Object.freeze({ id: 'text_edit', type: 'issue.updated', level: 'L2', when: Object.freeze({}), reason: 'requirement text edit' }),
  Object.freeze({ id: 'progress', type: 'issue.progress', level: 'L2', when: Object.freeze({}), reason: 'progress record update' }),
  Object.freeze({ id: 'accepted', type: 'issue.reviewed', level: 'L2', when: Object.freeze({ verdict: 'accept' }), reason: 'acceptance ends the work' }),
  Object.freeze({ id: 'automated_stop', type: 'issue.blocked', level: 'L2', when: Object.freeze({ automated: true }), reason: 'automatic stop ends the work' }),
  // The follower already retired on submit; a machine pre-review waits for a
  // human, and a skipped review is a notice for a human, not work for a session.
  Object.freeze({ id: 'machine_review', type: 'issue.machine_reviewed', level: 'L2', when: Object.freeze({}), reason: 'machine pre-review waits for a human' }),
  Object.freeze({ id: 'review_skipped', type: 'issue.review_skipped', level: 'L2', when: Object.freeze({}), reason: 'review not sent; a human decides' }),
  // Stages (stages.js): a handoff waits for the queue to open the next bot's
  // session, and a rejection past maxRounds is followed by an automatic block.
  Object.freeze({ id: 'stage_gate', type: 'issue.stage_gate', level: 'L2', when: Object.freeze({}), reason: 'stage waits for its gate' }),
  Object.freeze({ id: 'stage_handoff', type: 'issue.stage_advanced', level: 'L2', when: Object.freeze({ handoff: true }), reason: 'the queue opens the next stage session' }),
  Object.freeze({ id: 'stage_exhausted', type: 'issue.stage_rejected', level: 'L2', when: Object.freeze({ exhausted: true }), reason: 'stage rounds exhausted; a human decides' }),
  // CI linking (ci-link.js): a linked PR is bookkeeping, and a CI result wakes
  // the follower only when it is the first failure of a commit (`alert: true`,
  // computed by the producer); success, pending and repeats stay silent.
  Object.freeze({ id: 'linked', type: 'issue.linked', level: 'L2', when: Object.freeze({}), reason: 'link recorded' }),
  Object.freeze({ id: 'ci_quiet', type: 'issue.ci', level: 'L2', when: Object.freeze({}), unless: Object.freeze({ alert: true }), reason: 'CI passed, pending, or already reported' }),
])

/** The no-wake case one event matches, if any. */
export function noWakeCase(event) {
  for (const entry of NO_WAKE_CASES) {
    if (entry.type !== event.type) continue
    const payload = event.payload ?? {}
    if (entry.unless !== undefined && Object.entries(entry.unless).every(([key, value]) => payload[key] === value)) continue
    if (Object.entries(entry.when).every(([key, value]) => payload[key] === value)) return entry
  }
  return undefined
}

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
  if (when.partition !== undefined) {
    if (typeof when.partition !== 'string' || when.partition === '') return false
    if (when.partition.endsWith('*')) {
      if (!event.partition.startsWith(when.partition.slice(0, -1))) return false
    } else if (event.partition !== when.partition) return false
  }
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

  // Bookkeeping and end-of-work events never wake anyone: moving or editing a
  // requirement is a metadata change, acceptance retires its session, and an
  // automatic stop already said the work must not continue. A human block and a
  // rejection still wake the owner, because those are how work changes hands.
  const noWake = noWakeCase(event)
  if (noWake !== undefined) return { level: noWake.level, mode: 'none', reason: noWake.reason }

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
    // `then` is the stored form; `wake` is the documented config alias.
    const action = rule.then ?? rule.wake ?? {}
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
 *   `skipBudget` exempts a human-initiated wake from the per-issue wake
 *   budget only; every other gate still applies.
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
    skipBudget = false,
  } = context

  if (decision.mode === 'none') return { decision, suppressed: decision.reason === 'unrouted' ? 'unrouted' : 'self_trigger' }
  if (depth > maxDepth) return { decision, suppressed: 'depth' }
  if (inQuietHours(now, quietRanges)) return { decision, suppressed: 'quiet_hours' }
  if (!skipBudget && issueWakeCount >= perIssueWakeBudget) return { decision, suppressed: 'budget' }
  if (activeWakes >= maxConcurrentWakes) return { decision, suppressed: 'concurrency' }
  return { decision, suppressed: undefined }
}

/** Stable identity of one decision, used to dedupe replay and audit rows. */
export function decisionKey(eventSeq, subscriptionId) {
  // Host per-record keys must be path safe: no colons.
  return `${subscriptionId}-${eventSeq}`
}
