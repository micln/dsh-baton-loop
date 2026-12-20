/**
 * Liveness: keep "in progress" honest.
 *
 * A requirement (or a locally queued task) owns a concurrency slot. When its
 * original session went quiet, these sweeps wake that same session again —
 * never a replacement — within `reliveCooldownMs` / `reliveLimit`, and only for
 * sessions whose origin is this machine. Anything else is just reported.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { inQuietHours } from '../domain/policy.js'

/** A resume failure that says the recorded session itself does not exist. */
function isSessionMissing(error) {
  return String(error?.message ?? error).includes('session not found')
}

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (get/list/flush).
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {(input: object, expectedIssue?: object) => Promise<object>} deps.emit append one event.
 * @param {(type: string, subjectId: string) => string} deps.commandKey per-call dedupe key.
 * @param {(origin: unknown) => boolean} deps.isLocalOrigin whether a session origin is this machine.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the issue's project is readable.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(sessionId: string) => Promise<object>} deps.reuseAgent the live handle of an existing session.
 * @param {(sessionId: string) => string} deps.applyRolePolicy re-apply a bound role's tool policy.
 * @param {(sessionId: string) => Promise<string>} deps.applyRoleSkills apply the bound role's skill selection.
 * @param {Array<{start: number, end: number}>} [deps.quietRanges] parsed quiet hours (global, not a per-requirement knob).
 * @param {(issue: object) => Promise<boolean>} [deps.beforeRecovery] stage round limit (stages.js); false = blocked instead.
 */
export function createLiveness({ agentRuntime, runtime, config, trace, emit, commandKey, isLocalOrigin, refreshProjects, projectAvailable, knob, reuseAgent, applyRolePolicy, applyRoleSkills, quietRanges = [], beforeRecovery }) {
/** Session ids the host is actually running right now. */
function liveSessionIds() {
  const live = new Set()
  try {
    for (const agent of agentRuntime.list()) live.add(agent.id)
  } catch (error) {
    trace(`liveness:list failed ${error?.message ?? error}`)
  }
  for (const sessionId of runtime.ownedAgents.keys()) live.add(sessionId)
  return live
}

/**
 * Keep "in progress" honest.
 *
 * A requirement in progress owns a concurrency slot. If its follower session
 * died (turn ended, process restarted, host dropped it), nothing is working on
 * the requirement while the panel still shows 进行中. Recovery uses the original
 * session only; after `reliveLimit` attempts it stops and requests human review.
 */
async function wakePending(agent, key, mark, stillValid) {
  const pending = agent.pending()
  if (pending.length === 0) return false
  if (mark?.pendingKick === true) throw new Error('待处理消息已尝试唤醒，结果不明，请人工处理')
  if (typeof agent.steer !== 'function') throw new Error('待处理消息无法唤醒：宿主缺少 steer，请人工处理')
  const policy = applyRolePolicy(agent.id)
  if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
  const skills = await applyRoleSkills(agent.id)
  if (skills === 'failed' || skills === 'missing' || skills === 'no-agent') throw new Error(`cannot apply bot skill policy for ${agent.id}: ${skills}`)
  runtime.store.put('meta', key, { value: { ...mark, pendingKick: true, at: Date.now() } })
  if (!await runtime.store.flush()) throw new Error('cannot persist pending wake intent')
  if (stillValid && !stillValid()) throw new Error('project or recovery state changed before pending wake; inspect intent')
  const latestPolicy = applyRolePolicy(agent.id)
  if (latestPolicy === 'failed' || latestPolicy === 'missing' || latestPolicy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${latestPolicy}`)
  const latestSkills = await applyRoleSkills(agent.id)
  if (latestSkills === 'failed' || latestSkills === 'missing' || latestSkills === 'no-agent') throw new Error(`cannot apply bot skill policy for ${agent.id}: ${latestSkills}`)
  agent.steer({ id: `wb-recovery-${randomUUID()}`, text: '请继续处理已排队的消息。' })
  if (!await agentRuntime.flush(agent)) throw new Error('无法确认恢复消息已持久化')
  return true
}

/**
 * Send the automated stop for a requirement that spent its relive budget.
 *
 * The dedupe key comes from the budget epoch (`stored.at`) instead of a fresh
 * uuid, so re-sending the same stop after a failed attempt is recognised as the
 * same intent and swallowed by the bus instead of appending a second
 * `issue.blocked`. A genuine second exhaustion starts a new epoch and therefore
 * gets its own event.
 */
async function stopIssue(issue, stored, reason) {
  return emit({
    source: 'workbench',
    type: 'issue.blocked',
    partition: `issue:${issue.id}`,
    dedupeKey: `relive-gaveup:${issue.id}:${stored?.at ?? 0}`,
    subject: { kind: 'issue', id: issue.id },
    // `automated` is the difference between this and a human blocking a
    // requirement: the policy chain must not wake the session that just failed.
    payload: { issueId: issue.id, reason, automated: true, by: 'workbench', bySessionId: 'workbench' },
  })
}

/**
 * Send the automated stop for a task that spent its recovery budget.
 *
 * `task.failed` is the report: it folds the task to `failed` and the policy chain
 * returns it to the dispatcher (L0), which is exactly the hand-off a human needs
 * — nothing is suppressed here on purpose. When the task belongs to a
 * requirement that is still in progress, the requirement is blocked in the same
 * breath, or the panel would keep showing work that nobody is doing.
 *
 * Both dedupe keys come from the budget epoch (`stored.at`) instead of a fresh
 * uuid, so re-sending the same stop after a partial failure is recognised as the
 * same intent and swallowed by the bus instead of appending a second report.
 */
async function stopTask(task, stored, reason, issueReason) {
  const at = stored?.at ?? 0
  const limit = config.maxTaskAttempts
  await emit({
    source: 'workbench',
    type: 'task.failed',
    partition: `task:${task.id}`,
    dedupeKey: `task-gaveup:${task.id}:${at}`,
    subject: { kind: 'task', id: task.id },
    payload: {
      taskId: task.id,
      issueId: task.issueId,
      summary: reason,
      automated: true,
      by: 'workbench',
      bySessionId: 'workbench',
    },
  })
  const issue = typeof task.issueId === 'string' && task.issueId !== ''
    ? runtime.store.get('issues', task.issueId)?.issue
    : undefined
  if (issue?.state !== 'in_progress') return
  await emit({
    source: 'workbench',
    type: 'issue.blocked',
    partition: `issue:${issue.id}`,
    dedupeKey: `task-gaveup-issue:${task.id}:${at}`,
    subject: { kind: 'issue', id: issue.id },
    payload: {
      issueId: issue.id,
      reason: issueReason ?? `子任务 ${task.id} 自动续跑已达 ${limit} 次，需人工处理`,
      automated: true,
      by: 'workbench',
      bySessionId: 'workbench',
    },
  })
}

async function reconcileStalledIssues() {
  if (runtime.reliving === true || runtime.store === undefined) return
  // Quiet hours suspend the sweep as a whole. Letting the dispatch gate drop the
  // wake instead would still spend an attempt (and eventually block the
  // requirement as "woken too often") although no wake ever happened; the old
  // behaviour was to stay quiet and try again after the window.
  if (inQuietHours(Date.now(), quietRanges)) {
    runtime.status.lastRelive = { action: 'quiet-hours' }
    trace('relive:quiet-hours')
    return
  }
  runtime.reliving = true
  try {
    const live = liveSessionIds()
    const issues = (runtime.store.entries('issues') ?? []).map(([, row]) => row.issue)
    for (const issue of issues) {
      if (issue?.state !== 'in_progress' || !projectAvailable(issue)) continue
      if (!issue.sessionOrigin || !isLocalOrigin(issue.sessionOrigin)) { runtime.status.lastRelive = { issueId: issue.id, error: '会话来源不属于本机，请人工处理' }; continue }
      const lead = issue.leadSessionId
      if (typeof lead !== 'string' || lead === '') continue
      const candidate = agentRuntime.get(lead) ?? runtime.ownedAgents.get(lead)
      const cooldown = knob(issue, 'reliveCooldownMs')
      const limit = knob(issue, 'reliveLimit')
      if (live.has(lead) && (candidate?.status() !== 'idle' || Date.now() - issue.updatedAt < Math.max(cooldown, 60000))) continue
      const key = `relive:${issue.id}`
      const stored = runtime.store.get('meta', key)?.value
      // The budget ran out and the stop was recorded: stay stopped until a human
      // acts. `issue.unblocked` clears `blockedAt` and bumps `updatedAt`, which is
      // the only thing allowed to hand out a fresh budget — re-budgeting while the
      // block is still in flight is exactly the "wake again every minute" loop.
      if (stored?.gaveUp === true) {
        const unblocked = issue.blockedAt == null && typeof issue.updatedAt === 'number' && issue.updatedAt >= (stored.at ?? 0)
        if (!unblocked) {
          // The stop was recorded but may never have reached the bus (the emit
          // threw, or the process died right after the write). `issue.blocked`
          // carries a stable dedupe key, so re-sending is free when it did land
          // and required when it did not — otherwise the requirement would sit
          // "in progress" with nobody working on it, which is the silent stall
          // this sweep exists to end.
          if (issue.blockedAt == null) {
            const reason = `自动续跑已达 ${limit} 次，需人工处理`
            runtime.status.lastRelive = { issueId: issue.id, action: 'stopped', error: reason }
            trace(`relive:exhausted retry ${issue.id} attempts=${stored.attempts ?? 0}`)
            await stopIssue(issue, stored, reason)
          }
          continue
        }
        runtime.store.put('meta', key, { value: { attempts: 0, at: 0 } })
        if (!await runtime.store.flush()) throw new Error('cannot persist relive budget reset')
        runtime.status.lastRelive = { issueId: issue.id, action: 'rebudget', attempt: 0 }
        trace(`relive:rebudget ${issue.id}`)
        continue
      }
      // The dispatcher's per-requirement wake budget gates every wake before it
      // touches a session; once spent, `issue.recovery` is dropped as `budget`
      // and no wake happens. Emitting it anyway only spends the relive budget
      // and ends with an "auto-retried N times" block that hides the real cause
      // (the user sees 进行中 + an idle session while nothing is woken). Stop
      // visibly instead, with the budget itself as the reason.
      const wakeBudget = knob(issue, 'perIssueWakeBudget')
      const spent = runtime.store.get('meta', `budget:${issue.id}`)?.value ?? 0
      if (spent >= wakeBudget) {
        const at = Date.now()
        const reason = `唤醒预算已用尽（${wakeBudget} 次），需人工处理`
        runtime.store.put('meta', key, { value: { ...(stored ?? { attempts: 0 }), gaveUp: true, at } })
        if (!await runtime.store.flush()) throw new Error('cannot persist wake budget exhaustion')
        runtime.status.lastRelive = { issueId: issue.id, action: 'stopped', error: reason }
        trace(`relive:budget-spent ${issue.id} spent=${spent}`)
        await stopIssue(issue, { ...(stored ?? {}), gaveUp: true, at }, reason)
        continue
      }
      const mark = stored ?? { attempts: 0, at: 0 }
      // Do not relive a requirement that was touched moments ago: right after boot
      // the session may simply not be registered yet, and a fresh replacement would
      // orphan the session the workspace sweep is about to attach.
      if (Date.now() - mark.at < cooldown) continue
      if (typeof issue.updatedAt === 'number' && Date.now() - issue.updatedAt < Math.max(cooldown, 1)) continue
      if (mark.attempts >= limit) {
        // Stop holding the slot. Reporting the stop only in `status` left the
        // requirement "in progress" for ever: nothing else ever revisits it, so the
        // concurrency slot stayed taken and the panel showed work that nobody did.
        const reason = `自动续跑已达 ${limit} 次，需人工处理`
        const at = Date.now()
        // Record the intent first, then send it: a crash between the two leaves a
        // `gaveUp` marker the next sweep picks up and re-sends (see above), while
        // the opposite order would rely on reading the event back to know the
        // budget was spent.
        runtime.store.put('meta', key, { value: { ...mark, gaveUp: true, at } })
        if (!await runtime.store.flush()) throw new Error('cannot persist relive budget exhaustion')
        runtime.status.lastRelive = { issueId: issue.id, action: 'stopped', error: reason }
        trace(`relive:exhausted ${issue.id} attempts=${mark.attempts}`)
        await stopIssue(issue, { ...mark, gaveUp: true, at }, reason)
        continue
      }
      // A continuation is one more stage round: past `maxRounds` it escalates.
      if (beforeRecovery !== undefined && !await beforeRecovery(issue)) continue
      try {
        const agent = await reuseAgent(lead)
        const stillValid = () => {
          refreshProjects()
          const current = runtime.store.get('issues', issue.id)?.issue
          return projectAvailable(current) && current?.state === 'in_progress' && current.leadSessionId === lead && isLocalOrigin(current.sessionOrigin)
        }
        if (!stillValid() || agent.status() !== 'idle') continue
        if (await wakePending(agent, key, mark, stillValid)) continue
      } catch (error) {
        runtime.store.put('meta', key, { value: { ...runtime.store.get('meta', key)?.value, attempts: mark.attempts + 1, at: Date.now() } })
        if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
        runtime.status.lastRelive = { issueId: issue.id, action: 'failed', error: error?.message ?? String(error) }
        trace(`relive:failed ${issue.id} ${error?.message ?? error}`)
        continue
      }
      const result = await emit({
        source: 'workbench',
        type: 'issue.recovery',
        partition: `issue:${issue.id}`,
        dedupeKey: commandKey('issue.recovery', issue.id),
        subject: { kind: 'issue', id: issue.id },
        payload: {
          issueId: issue.id,
          sessionId: lead,
          wake: { mode: 'reuse', sessionId: lead },
          assignee: issue.assignee ?? undefined,
          phase: issue.phase ?? 'dev',
          ...(typeof issue.stage === 'string' ? { stage: issue.stage } : {}),
          by: 'workbench',
          bySessionId: 'workbench',
          summary: '在原跟进会话继续这条需求',
        },
      })
      // The sweep owns this count, not the dispatcher: only this side knows a wake
      // was actually requested. Stamping the event id makes the dispatcher's
      // idempotent bump a no-op for this event instead of a second attempt.
      runtime.store.put('meta', key, { value: { ...mark, attempts: mark.attempts + 1, at: Date.now(), eventId: result?.event?.id ?? null } })
      if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
      runtime.status.lastRelive = { issueId: issue.id, action: 'rewake', attempt: mark.attempts + 1 }
      trace(`relive:rewake ${issue.id} session=${lead} attempt=${mark.attempts + 1}`)
    }
    await runtime.store.flush()
  } catch (error) {
    trace(`relive:error ${error?.message ?? error}`)
    runtime.status.lastReliveError = String(error?.message ?? error)
  } finally {
    runtime.reliving = false
  }
}

/**
 * Local-only tasks (no project issue) whose session this machine owns: wake the
 * original session once per cooldown. Anything without a trusted local origin
 * is only reported.
 */
async function reconcileStalledTasks() {
  if (runtime.relivingTasks === true || runtime.store === undefined) return
  runtime.relivingTasks = true
  try {
    const live = liveSessionIds()
    const limit = config.maxTaskAttempts
    // Quiet hours do not spend a task's recovery budget: the dispatch gate would
    // drop the wake anyway, and counting it would eventually fail a task that was
    // never actually retried. The event is still emitted so the suppressed
    // decision stays visible in the panel's history.
    const quiet = inQuietHours(Date.now(), quietRanges)
    for (const [, row] of runtime.store.entries('tasks')) {
      const task = row.task
      if (task?.state !== 'queued' || typeof task.sessionId !== 'string' || task.sessionId === '') continue
      if (!isLocalOrigin(task.sessionOrigin)) {
        runtime.status.lastTaskRecovery = { taskId: task.id, error: '会话来源不属于本机，请人工处理' }
        continue
      }
      const cooldown = config.reliveCooldownMs
      const key = `relive-task:${task.id}`
      const mark = runtime.store.get('meta', key)?.value ?? { attempts: 0, at: 0 }
      const reason = `自动续跑已达 ${limit} 次，需人工处理`
      // The budget ran out and the stop was recorded: stay stopped. The task is
      // still `queued` only when the stop never reached the bus (the emit threw,
      // or the process died right after the write), because `task.failed` folds
      // the task to `failed` in the same breath. Both stop events carry stable
      // dedupe keys, so re-sending is free when they did land and required when
      // they did not — otherwise the task would sit queued with nobody on it.
      if (mark?.gaveUp === true) {
        const stopReason = typeof mark.stopReason === 'string' && mark.stopReason !== '' ? mark.stopReason : reason
        const issueReason = typeof mark.issueReason === 'string' && mark.issueReason !== '' ? mark.issueReason : undefined
        runtime.status.lastTaskRecovery = { taskId: task.id, action: 'stopped', error: stopReason }
        trace(`relive-task:exhausted retry ${task.id} attempts=${mark.attempts ?? 0}`)
        await stopTask(task, mark, stopReason, issueReason)
        continue
      }
      if (Date.now() - (task.updatedAt ?? 0) < Math.max(cooldown, 60000)) continue
      if (Date.now() - mark.at < Math.max(cooldown, 60000)) continue
      if (mark.attempts >= limit) {
        const at = Date.now()
        // Record the intent first, then send it: a crash between the two leaves
        // a `gaveUp` marker the next sweep re-sends, while the opposite order
        // would rely on reading the event back to know the budget was spent.
        runtime.store.put('meta', key, { value: { ...mark, gaveUp: true, at } })
        if (!await runtime.store.flush()) throw new Error('cannot persist task recovery exhaustion')
        runtime.status.lastTaskRecovery = { taskId: task.id, action: 'stopped', error: reason }
        trace(`relive-task:exhausted ${task.id} attempts=${mark.attempts}`)
        await stopTask(task, { ...mark, gaveUp: true, at }, reason)
        continue
      }
      try {
        const candidate = agentRuntime.get(task.sessionId) ?? runtime.ownedAgents.get(task.sessionId)
        if (live.has(task.sessionId) && candidate?.status() !== 'idle') continue
        const agent = await reuseAgent(task.sessionId)
        if (agent.status() !== 'idle') continue
        const stillValid = () => {
          const current = runtime.store.get('tasks', task.id)?.task
          return current?.state === 'queued' && current.sessionId === task.sessionId && isLocalOrigin(current.sessionOrigin)
        }
        if (await wakePending(agent, key, mark, stillValid)) continue
      } catch (error) {
        if (isSessionMissing(error)) {
          // The recorded session really is gone (host `resume` reports it as
          // missing, not merely busy or unavailable): retrying the sweep would
          // only burn `maxTaskAttempts` on a session that can never be resumed.
          // Stop on the first sweep and let a human dispatch the task again.
          const at = Date.now()
          const stopReason = `原会话 ${task.sessionId} 不存在，需人工重新派发`
          const issueReason = `子任务 ${task.id} 的原会话不存在，需人工重新派发`
          const stopped = { ...mark, gaveUp: true, at }
          runtime.store.put('meta', key, { value: { ...stopped, missingSession: true, stopReason, issueReason } })
          if (!await runtime.store.flush()) throw new Error('cannot persist task recovery stop')
          runtime.status.lastTaskRecovery = { taskId: task.id, action: 'stopped', error: stopReason }
          trace(`relive-task:missing-session ${task.id} session=${task.sessionId}`)
          await stopTask(task, stopped, stopReason, issueReason)
          continue
        }
        runtime.store.put('meta', key, { value: { ...runtime.store.get('meta', key)?.value, attempts: mark.attempts + 1, at: Date.now() } })
        if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
        runtime.status.lastTaskRecovery = { taskId: task.id, action: 'failed', error: error?.message ?? String(error) }
        continue
      }
      // The sweep owns this count, not the dispatcher: only this side knows a
      // wake was actually requested, and a `task.recovery` dropped by a gate
      // (quiet hours, budget, concurrency) never reached the dispatcher's bump —
      // counting it there left the task rewaking for ever. Stamping the event id
      // makes the dispatcher's idempotent bump a no-op for this event instead of
      // a second attempt.
      const result = await emit({
        source: 'workbench',
        type: 'task.recovery',
        partition: `task:${task.id}`,
        dedupeKey: commandKey('task.recovery', task.id),
        subject: { kind: 'task', id: task.id },
        payload: {
          taskId: task.id,
          wake: { mode: 'reuse', sessionId: task.sessionId },
          by: 'workbench',
          bySessionId: 'workbench',
          summary: '在原会话继续这个任务',
        },
      })
      const counted = quiet ? mark.attempts : mark.attempts + 1
      runtime.store.put('meta', key, { value: { ...mark, attempts: counted, at: Date.now(), eventId: result?.event?.id ?? null } })
      if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
      runtime.status.lastTaskRecovery = { taskId: task.id, action: 'rewake', attempt: counted }
    }
    await runtime.store.flush()
  } catch (error) {
    runtime.status.lastTaskRecoveryError = String(error?.message ?? error)
  } finally {
    runtime.relivingTasks = false
  }
}

  return { liveSessionIds, wakePending, reconcileStalledIssues, reconcileStalledTasks }
}
