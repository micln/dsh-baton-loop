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

/**
 * @param {object} deps
 * @param {object} deps.ctx plugin context (`agents`, `sessions`).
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
 */
export function createLiveness({ ctx, runtime, config, trace, emit, commandKey, isLocalOrigin, refreshProjects, projectAvailable, knob, reuseAgent, applyRolePolicy }) {
/** Session ids the host is actually running right now. */
function liveSessionIds() {
  const live = new Set()
  try {
    for (const agent of ctx.agents?.list?.() ?? []) live.add(agent.id)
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
  const pending = [...(agent.inbox?.nextTurn ?? []), ...(agent.inbox?.nextStep ?? [])]
  if (pending.length === 0) return false
  if (mark?.pendingKick === true) throw new Error('待处理消息已尝试唤醒，结果不明，请人工处理')
  if (typeof agent.steer !== 'function') throw new Error('待处理消息无法唤醒：宿主缺少 steer，请人工处理')
  const policy = applyRolePolicy(agent.id)
  if (policy === 'failed' || policy === 'missing' || policy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${policy}`)
  runtime.store.put('meta', key, { value: { ...mark, pendingKick: true, at: Date.now() } })
  if (!await runtime.store.flush()) throw new Error('cannot persist pending wake intent')
  if (stillValid && !stillValid()) throw new Error('project or recovery state changed before pending wake; inspect intent')
  const latestPolicy = applyRolePolicy(agent.id)
  if (latestPolicy === 'failed' || latestPolicy === 'missing' || latestPolicy === 'no-agent') throw new Error(`cannot apply bot tool policy for ${agent.id}: ${latestPolicy}`)
  agent.steer({ id: `wb-recovery-${randomUUID()}`, role: 'user', content: [{ type: 'text', text: '请继续处理已排队的消息。' }], source: { kind: 'user' } })
  if (!await ctx.sessions.flush(agent.session)) throw new Error('无法确认恢复消息已持久化')
  return true
}

async function reconcileStalledIssues() {
  if (runtime.reliving === true || runtime.store === undefined) return
  runtime.reliving = true
  try {
    const live = liveSessionIds()
    const issues = (runtime.store.entries('issues') ?? []).map(([, row]) => row.issue)
    for (const issue of issues) {
      if (issue?.state !== 'in_progress' || !projectAvailable(issue)) continue
      if (!issue.sessionOrigin || !isLocalOrigin(issue.sessionOrigin)) { runtime.status.lastRelive = { issueId: issue.id, error: '会话来源不属于本机，请人工处理' }; continue }
      const lead = issue.leadSessionId
      if (typeof lead !== 'string' || lead === '') continue
      const candidate = ctx.agents.get(lead) ?? runtime.ownedAgents.get(lead)
      const cooldown = knob(issue, 'reliveCooldownMs')
      const limit = knob(issue, 'reliveLimit')
      if (live.has(lead) && (candidate?.status !== 'idle' || Date.now() - issue.updatedAt < Math.max(cooldown, 60000))) continue
      const key = `relive:${issue.id}`
      const stored = runtime.store.get('meta', key)?.value
      // A human (or the agent itself) unblocked a requirement that had already used
      // up its relive budget: give it a fresh budget instead of blocking it again on
      // the next sweep.
      if (stored?.gaveUp === true) {
        runtime.store.put('meta', key, { value: { attempts: 0, at: 0 } })
        continue
      }
      const mark = stored ?? { attempts: 0, at: 0 }
      // Do not relive a requirement that was touched moments ago: right after boot
      // the session may simply not be registered yet, and a fresh replacement would
      // orphan the session the workspace sweep is about to attach.
      if (Date.now() - mark.at < cooldown) continue
      if (typeof issue.updatedAt === 'number' && Date.now() - issue.updatedAt < Math.max(cooldown, 1)) continue
      if (mark.attempts >= limit) {
        runtime.status.lastRelive = { issueId: issue.id, action: 'stopped', error: `自动续跑已达 ${limit} 次，请人工处理` }
        continue
      }
      try {
        const agent = await reuseAgent(lead)
        const stillValid = () => {
          refreshProjects()
          const current = runtime.store.get('issues', issue.id)?.issue
          return projectAvailable(current) && current?.state === 'in_progress' && current.leadSessionId === lead && isLocalOrigin(current.sessionOrigin)
        }
        if (!stillValid() || agent.status !== 'idle') continue
        if (await wakePending(agent, key, mark, stillValid)) continue
      } catch (error) {
        runtime.store.put('meta', key, { value: { ...runtime.store.get('meta', key)?.value, attempts: mark.attempts + 1, at: Date.now() } })
        if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
        runtime.status.lastRelive = { issueId: issue.id, action: 'failed', error: error?.message ?? String(error) }
        trace(`relive:failed ${issue.id} ${error?.message ?? error}`)
        continue
      }
      runtime.store.put('meta', key, { value: { ...mark, at: Date.now() } })
      if (!await runtime.store.flush()) throw new Error('cannot persist recovery scheduling')
      await emit({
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
          by: 'workbench',
          bySessionId: 'workbench',
          summary: '在原跟进会话继续这条需求',
        },
      })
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
      if (Date.now() - (task.updatedAt ?? 0) < Math.max(cooldown, 60000)) continue
      if (Date.now() - mark.at < Math.max(cooldown, 60000)) continue
      if (mark.attempts >= config.reliveLimit) {
        runtime.status.lastTaskRecovery = { taskId: task.id, action: 'stopped', error: `自动续跑已达 ${config.reliveLimit} 次，请人工处理` }
        continue
      }
      try {
        const candidate = ctx.agents.get(task.sessionId) ?? runtime.ownedAgents.get(task.sessionId)
        if (live.has(task.sessionId) && candidate?.status !== 'idle') continue
        const agent = await reuseAgent(task.sessionId)
        if (agent.status !== 'idle') continue
        const stillValid = () => {
          const current = runtime.store.get('tasks', task.id)?.task
          return current?.state === 'queued' && current.sessionId === task.sessionId && isLocalOrigin(current.sessionOrigin)
        }
        if (await wakePending(agent, key, mark, stillValid)) continue
      } catch (error) {
        runtime.store.put('meta', key, { value: { ...runtime.store.get('meta', key)?.value, attempts: mark.attempts + 1, at: Date.now() } })
        if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
        runtime.status.lastTaskRecovery = { taskId: task.id, action: 'failed', error: error?.message ?? String(error) }
        continue
      }
      runtime.store.put('meta', key, { value: { ...mark, at: Date.now() } })
      if (!await runtime.store.flush()) throw new Error('cannot persist recovery scheduling')
      await emit({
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
      runtime.status.lastTaskRecovery = { taskId: task.id, action: 'rewake', attempt: mark.attempts + 1 }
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
