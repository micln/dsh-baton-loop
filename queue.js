/**
 * The requirement queue: auto-claim owner-less requirements, and start `ready`
 * ones as their assignee gets a free slot (one new session per requirement).
 *
 * Extracted from index.js; behaviour is unchanged.
 */

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {(input: object, expectedIssue?: object, expectedAutoAssignment?: string) => Promise<object>} deps.emit append one event.
 * @param {(type: string, subjectId: string) => string} deps.commandKey per-call dedupe key.
 * @param {() => (string|undefined)} deps.localSessionOrigin this machine's session origin marker.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the issue's project is readable.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(issue: object) => (object|null)} deps.autoAssignTarget role that claims an owner-less issue.
 * @param {(id: string) => (object|undefined)} deps.getRole one role.
 * @param {(sessionId: string, roleId: string) => unknown} deps.bindRole bind a session to a role.
 * @param {(sessionId: string) => string} deps.applyRolePolicy re-apply a bound role's tool policy.
 * @param {Function} deps.createAgent open a fresh wake session.
 */
export function createQueue({ runtime, config, trace, emit, commandKey, localSessionOrigin, refreshProjects, projectAvailable, knob, autoAssignTarget, getRole, bindRole, applyRolePolicy, createAgent }) {
/**
 * Start the requirements this agent may work on now: a requirement in `ready`
 * waits here until the agent has a free slot, which is what makes the queue
 * load-aware instead of first-come-first-served.
 *
 * Starting means exactly what the journey says: the requirement gets its own
 * session, created here, and the assignee is woken on it.
 */
async function startIssue(issue) {
  refreshProjects()
  const current = runtime.store.get('issues', issue.id)?.issue
  if (!projectAvailable(current) || current.state !== 'ready' || current.assignee !== issue.assignee || current.leadSessionId !== issue.leadSessionId || current.workspacePath !== issue.workspacePath) return
  const sessionOrigin = localSessionOrigin()
  if (!sessionOrigin) throw new Error(`cannot start ${issue.id}: local session origin unavailable`)
  // An assignee that names a role is not a preset: the session starts on the
  // default preset and the role supplies its prompt and tool policy instead.
  const roleAssignee = issue.assignee !== null && issue.assignee !== undefined && getRole(issue.assignee) !== undefined
  const agent = await createAgent(roleAssignee ? undefined : issue.assignee ?? undefined, issue.id)
  // An assignee naming a role also binds that session to it, so the prompt and
  // tool policy follow the requirement instead of the preset alone.
  if (roleAssignee) {
    bindRole(agent.id, issue.assignee)
    const policy = applyRolePolicy(agent.id)
    if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
  }
  if (!projectAvailable(issue)) throw new Error(`project unavailable before starting ${issue.id}`)
  const summary = `需求已分配给你：${issue.title}`
  await emit({
    source: 'workbench',
    type: 'issue.started',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: {
      issueId: issue.id,
      sessionId: agent.id,
      sessionOrigin,
      assignee: issue.assignee,
      phase: 'dev',
      summary,
      wake: { mode: 'reuse', sessionId: agent.id },
    },
  }, current)
  trace(`start ${issue.id} -> ${agent.id}`)
}

/** Top up every assignee's running set from its `ready` queue. */
/**
 * Give owner-less requirements to the default role.
 *
 * Without this a requirement sits in the pool forever: nothing assigns it, so
 * `pumpQueues()` never sees a `ready` item and no session is ever opened. The
 * board is supposed to run itself, so the first role claims what nobody claimed.
 */
async function pumpAssignments() {
  if (runtime.assignPumping === true) return
  runtime.assignPumping = true
  try {
    const issues = (runtime.store.entries('issues') ?? []).map(([, row]) => row.issue)
    for (const issue of issues) {
      if (!projectAvailable(issue)) continue
      // A project can pin its own default role, or opt out of auto-claiming.
      const target = autoAssignTarget(issue)
      if (target === null) continue
      // `open` is the legacy name for an unclaimed requirement: claim it too.
      // A human who picked "no agent" parked it on purpose: leave it alone.
      if ((issue.state !== 'pool' && issue.state !== 'open') || issue.assignee !== null) continue
      if (issue.autoAssign === false) continue
      await emit({
        source: 'workbench',
        type: 'issue.assigned',
        partition: `issue:${issue.id}`,
        subject: { kind: 'issue', id: issue.id },
        dedupeKey: commandKey('issue.assigned', issue.id),
        payload: {
          issueId: issue.id,
          assignee: target.id,
          by: 'workbench',
          bySessionId: 'workbench',
          summary: `没有人认领，自动指派给 ${target.name ?? target.id}`,
        },
      }, undefined, target.id)
    }
  } finally {
    runtime.assignPumping = false
  }
}

async function pumpQueues() {
  if (runtime.queuePumping === true) return
  runtime.queuePumping = true
  try {
    const issues = (runtime.store.entries('issues') ?? []).map(([, row]) => row.issue)
    const loads = new Map()
    for (const issue of issues) {
      if (!projectAvailable(issue) || issue.assignee === null || issue.state !== 'ready') continue
      const role = getRole(issue.assignee)
      const limit = role?.load ?? config.agentLoad[issue.assignee] ?? knob(issue, 'agentLoadDefault')
      const running = issues.filter(other => other.assignee === issue.assignee && other.state === 'in_progress').length
          + (loads.get(issue.assignee) ?? 0)
      if (running >= limit) { loads.set(issue.assignee, (loads.get(issue.assignee) ?? 0) + 0); continue }
      loads.set(issue.assignee, (loads.get(issue.assignee) ?? 0) + 1)
      await startIssue(issue)
    }
  } catch (error) {
    trace(`queue:error ${error?.message ?? error}`)
    runtime.status.lastError = `queue: ${error?.message ?? error}`
  } finally {
    runtime.queuePumping = false
  }
}

  return { startIssue, pumpAssignments, pumpQueues }
}
