/**
 * The requirement queue: auto-claim owner-less requirements, and start `ready`
 * ones as their assignee gets a free slot (one new session per requirement).
 *
 * Extracted from index.js; behaviour is unchanged.
 */

/**
 * True when `emit()` failed inside the project write, where files or the bus
 * event may already have landed and the project is quarantined for repair.
 * The session must be kept for inspection; retrying could create a second one.
 * The stable error code is authoritative; the message fallback accepts older
 * error objects from before the code existed.
 */
export function projectWriteAmbiguous(error) {
  if (error?.code === 'project_write_ambiguous') return true
  const message = String(error?.message ?? error)
  return message.startsWith('project write failed at ') && message.includes('earlier files may have committed')
}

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
 * @param {(sessionId: string) => Promise<string>} deps.applyRoleSkills apply the bound role's skill selection.
 * @param {Function} deps.createAgent open a fresh wake session.
 * @param {(sessionId: string) => Promise<boolean>} deps.discardAgent roll back a session createAgent returned.
 * @param {(issue: object) => Promise<object|undefined>} [deps.prepareWorktree] per-requirement worktree, see worktree.js.
 * @param {(issue: object) => object} [deps.stageStart] extra `issue.started` payload for a project with stages (stages.js); `{}` otherwise.
 * @param {(issue: object) => (object|null)} [deps.stageFirst] first-stage bot alignment for a project with stages (stages.js), or null.
 */
export function createQueue({ runtime, config, trace, emit, commandKey, localSessionOrigin, refreshProjects, projectAvailable, knob, autoAssignTarget, getRole, bindRole, applyRolePolicy, applyRoleSkills, createAgent, discardAgent, prepareWorktree, stageStart, stageFirst }) {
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
  // Optional per-requirement worktree (off by default); a git failure throws and
  // takes the start-retry path below like any other failed start.
  const worktree = prepareWorktree === undefined ? undefined : await prepareWorktree(current)
  const agent = await createAgent(roleAssignee ? undefined : issue.assignee ?? undefined, issue.id)
  try {
    // An assignee naming a role also binds that session to it, so the prompt and
    // tool policy follow the requirement instead of the preset alone.
    if (roleAssignee) {
      bindRole(agent.id, issue.assignee)
      const policy = applyRolePolicy(agent.id)
      if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
      const skills = await applyRoleSkills(agent.id)
      if (skills === 'failed' || skills === 'missing' || skills === 'no-agent') throw new Error(`cannot apply bot skill policy for ${agent.id}: ${skills}`)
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
        ...(worktree === undefined ? {} : { worktree }),
        // First stage (or the stage a handoff opened this session for) and its brief.
        ...(stageStart === undefined ? {} : stageStart(current)),
      },
    }, current)
  } catch (error) {
    // A conflict before the event was written (for example the requirement
    // changed while the session was being created) or a role failure means the
    // new session has no requirement pointing at it: undo it before retrying.
    // A partially committed project write is different: the project is
    // quarantined and the event/bus may already reference the session, so keep
    // it for inspection and let the retry path stop for a human instead.
    if (!projectWriteAmbiguous(error)) await rollbackStart(agent.id, roleAssignee)
    throw error
  }
  trace(`start ${issue.id} -> ${agent.id}`)
}

/** Undo a freshly created session after a start failed before it was bound. */
async function rollbackStart(sessionId, roleAssignee) {
  if (roleAssignee) {
    try {
      bindRole(sessionId, null)
    } catch (error) {
      runtime.status.lastError = `rollback role ${sessionId}: ${error?.message ?? error}`
      trace(`start:rollback role failed ${sessionId} ${error?.message ?? error}`)
    }
  }
  try {
    await discardAgent(sessionId)
  } catch (error) {
    runtime.status.lastError = `rollback session ${sessionId}: ${error?.message ?? error}`
    trace(`start:rollback session failed ${sessionId} ${error?.message ?? error}`)
  }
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

/**
 * Machine-local start-retry state key for one requirement.
 *
 * Kept in `meta` (not in the shared project files): it describes this host's
 * attempts, not the requirement's business state.
 */
function startKey(issueId) {
  return `start:${issueId}`
}

/** Exponential backoff with a ceiling: base, 2×, 4× … never past the maximum. */
function startDelay(attempts) {
  const base = Math.max(0, config.startCooldownMs ?? 0)
  if (base === 0) return 0
  const ceiling = Math.max(base, config.startCooldownMaxMs ?? base)
  return Math.min(base * 2 ** Math.max(0, attempts - 1), ceiling)
}

/** What the panel shows while a requirement waits out a failed start attempt. */
function startStatus(issueId) {
  const value = runtime.store?.get('meta', startKey(issueId))?.value
  if (value === null || typeof value !== 'object') return null
  return {
    attempts: Number.isFinite(value.attempts) ? value.attempts : 0,
    // `error` is the raw failure (for example the preset name the host rejected).
    error: typeof value.error === 'string' ? value.error : null,
    at: Number.isFinite(value.at) ? value.at : 0,
    nextStartAt: Number.isFinite(value.nextStartAt) ? value.nextStartAt : 0,
    gaveUp: value.gaveUp === true,
  }
}

/**
 * Send the automated block for a requirement whose session could not be opened.
 *
 * The stable dedupe key comes from the attempt epoch (`at`), so re-sending after
 * a failed emit is swallowed by the bus when the first one landed and required
 * when it did not — the same pattern the liveness sweep uses for its stop.
 */
async function blockIssue(issueId, at, reason) {
  refreshProjects()
  const latest = runtime.store.get('issues', issueId)?.issue
  if (latest === undefined || latest.state !== 'ready' || !projectAvailable(latest)) return
  await emit({
    source: 'workbench',
    type: 'issue.blocked',
    partition: `issue:${issueId}`,
    dedupeKey: `start-gaveup:${issueId}:${at}`,
    subject: { kind: 'issue', id: issueId },
    // `automated` keeps the policy chain from waking a session that just failed.
    payload: { issueId, reason, automated: true, by: 'workbench', bySessionId: 'workbench' },
  })
}

/**
 * Record one failed start and wait before the next attempt.
 *
 * Without this an unstartable requirement (a wrong `wakePreset`, a missing
 * `agentPresets` service) was retried six times per pump and again on every
 * heartbeat: each attempt created a session and rolled it back, so the workspace
 * and the log churned while the panel showed a single transient error line.
 */
async function recordStartFailure(issue, error) {
  const issueId = issue.id
  const key = startKey(issueId)
  const stored = runtime.store.get('meta', key)?.value
  const attempts = (Number.isFinite(stored?.attempts) ? stored.attempts : 0) + 1
  const at = Date.now()
  const message = String(error?.message ?? error)
  const limit = Math.max(1, config.startRetryLimit ?? 1)
  if (attempts < limit) {
    runtime.store.put('meta', key, {
      value: { attempts, at, error: message, nextStartAt: at + startDelay(attempts), assignee: issue.assignee },
    })
    if (!await runtime.store.flush()) throw new Error(`cannot persist start failure for ${issueId}: ${runtime.store.lastWriteError}`)
    runtime.status.lastStartError = { issueId, error: message, attempts, at }
    trace(`start:failed ${issueId} attempts=${attempts} ${message}`)
    return
  }
  // Budget spent: record the intent first, then send the stop. A crash between
  // the two leaves a `gaveUp` marker the next pump re-sends (see pumpQueues).
  const reason = `启动会话连续失败 ${attempts} 次：${message}，需人工处理`
  runtime.store.put('meta', key, {
    value: { attempts, at, error: message, nextStartAt: 0, gaveUp: true, reason, assignee: issue.assignee },
  })
  if (!await runtime.store.flush()) throw new Error(`cannot persist start stop for ${issueId}: ${runtime.store.lastWriteError}`)
  runtime.status.lastStartError = { issueId, error: message, attempts, at, gaveUp: true, reason }
  trace(`start:failed ${issueId} attempts=${attempts} ${message}`)
  trace(`start:exhausted ${issueId} attempts=${attempts}`)
  await blockIssue(issueId, at, reason)
}

/**
 * Record a project-write failure whose outcome is unknown. The project is
 * quarantined, so this stops automatic retries and asks for manual inspection
 * instead of deleting a session that a partially written event may reference.
 */
async function recordStartInspection(issue, error) {
  const issueId = issue.id
  const key = startKey(issueId)
  const stored = runtime.store.get('meta', key)?.value
  const attempts = (Number.isFinite(stored?.attempts) ? stored.attempts : 0) + 1
  const at = Date.now()
  const message = String(error?.message ?? error)
  const reason = `启动会话时项目写入失败，状态不明确，需人工检查：${message}`
  runtime.store.put('meta', key, {
    value: { attempts, at, error: message, nextStartAt: 0, gaveUp: true, reason, assignee: issue.assignee },
  })
  if (!await runtime.store.flush()) throw new Error(`cannot persist start failure for ${issueId}: ${runtime.store.lastWriteError}`)
  runtime.status.lastStartError = { issueId, error: message, attempts, at, gaveUp: true, reason }
  trace(`start:quarantine ${issueId} attempts=${attempts} ${message}`)
  await blockIssue(issueId, at, reason)
}

/**
 * Start every queued requirement that has a free slot.
 *
 * `attempted` is shared by all passes of one pump (and by the drain that follows
 * it): a failed start must cost one create/rollback per pump, not one per pass.
 * The persisted cooldown in `meta` covers the heartbeats after that, so the
 * create count cannot grow with time while the preset stays broken.
 */
async function pumpQueues(attempted = new Set()) {
  if (runtime.queuePumping === true) return
  runtime.queuePumping = true
  try {
    const issues = (runtime.store.entries('issues') ?? []).map(([, row]) => row.issue)
    const loads = new Map()
    for (const issue of issues) {
      if (!projectAvailable(issue) || issue.assignee === null || issue.state !== 'ready') continue
      // A project's first stage names who runs it. Apply that before any session
      // is opened; later stages are handed off by `issue.stage_advanced`.
      const first = stageFirst === undefined ? null : stageFirst(issue)
      if (first !== null) {
        if (first.missing || first.disabled === true) {
          const reason = first.disabled === true
            ? `第一阶段「${first.label}」（${first.stage}）指定的机器人「${first.bot}」已被禁用，需人工处理`
            : `第一阶段「${first.label}」（${first.stage}）指定的机器人「${first.bot}」不存在，需人工处理`
          runtime.status.lastStagesError = `${issue.workspacePath}: ${reason}`
          trace(`stage:first-missing ${issue.id} ${first.bot}`)
          await blockIssue(issue.id, Date.now(), reason)
          continue
        }
        await emit({
          source: 'workbench',
          type: 'issue.assigned',
          partition: `issue:${issue.id}`,
          subject: { kind: 'issue', id: issue.id },
          dedupeKey: commandKey('issue.assigned', issue.id),
          payload: {
            issueId: issue.id,
            assignee: first.bot,
            by: 'workbench',
            bySessionId: 'workbench',
            summary: `第一阶段「${first.label}」由机器人 ${first.bot} 执行，自动指派`,
          },
        })
        continue
      }
      if (attempted.has(issue.id)) continue
      const key = startKey(issue.id)
      const stored = runtime.store.get('meta', key)?.value
      // A different owner is a different start: the cooldown belonged to the old
      // agent's preset, not to this requirement forever.
      if (stored !== undefined && stored !== null && stored.assignee !== issue.assignee) {
        runtime.store.del('meta', key)
        if (!await runtime.store.flush()) throw new Error(`cannot persist start retry reset for ${issue.id}`)
      } else if (stored?.gaveUp === true) {
        const unblocked = issue.blockedAt == null && typeof issue.updatedAt === 'number' && issue.updatedAt >= (stored.at ?? 0)
        if (!unblocked) {
          // The stop was recorded but may never have reached the bus. Re-sending
          // is free when it landed (stable dedupe key) and required when it did
          // not; otherwise the requirement would stay `ready` with nothing left
          // to try, which is the silent stall this path exists to end.
          if (issue.blockedAt == null) {
            const reason = typeof stored.reason === 'string'
              ? stored.reason
              : `启动会话连续失败 ${stored.attempts ?? 0} 次，需人工处理`
            trace(`start:exhausted retry ${issue.id} attempts=${stored.attempts ?? 0}`)
            await blockIssue(issue.id, stored.at ?? 0, reason)
          }
          continue
        }
        // A human unblocked it: the fix they made deserves a fresh budget.
        runtime.store.del('meta', key)
        if (!await runtime.store.flush()) throw new Error(`cannot persist start retry reset for ${issue.id}`)
        trace(`start:rebudget ${issue.id}`)
      } else if (Number.isFinite(stored?.nextStartAt) && stored.nextStartAt > Date.now()) {
        continue
      }
      const role = getRole(issue.assignee)
      // A disabled bot gets no new sessions: ready requirements assigned to it
      // wait until it is enabled again (in-progress sessions continue).
      if (role?.disabled === true) continue
      const limit = role?.load ?? config.agentLoad[issue.assignee] ?? knob(issue, 'agentLoadDefault')
      const running = issues.filter(other => other.assignee === issue.assignee && other.state === 'in_progress').length
          + (loads.get(issue.assignee) ?? 0)
      if (running >= limit) { loads.set(issue.assignee, (loads.get(issue.assignee) ?? 0) + 0); continue }
      loads.set(issue.assignee, (loads.get(issue.assignee) ?? 0) + 1)
      attempted.add(issue.id)
      try {
        await startIssue(issue)
        // A successful start clears the failure budget, including the panel text.
        if (runtime.store.get('meta', key) !== undefined) {
          runtime.store.del('meta', key)
          if (!await runtime.store.flush()) throw new Error(`cannot persist start retry reset for ${issue.id}`)
        }
      } catch (error) {
        // One broken requirement must not block the rest of the queue; each gets
        // its own backoff and the counts stay per requirement.
        runtime.status.lastError = `queue: ${error?.message ?? error}`
        if (projectWriteAmbiguous(error)) await recordStartInspection(issue, error)
        else await recordStartFailure(issue, error)
      }
    }
  } catch (error) {
    trace(`queue:error ${error?.message ?? error}`)
    runtime.status.lastError = `queue: ${error?.message ?? error}`
  } finally {
    runtime.queuePumping = false
  }
}

  return { startIssue, pumpAssignments, pumpQueues, startStatus }
}
