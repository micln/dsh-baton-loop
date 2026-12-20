/**
 * Pump, dispatch and the wake concurrency window.
 *
 * The pump still handles events in sequence and awaits every wake's start
 * phase (durable intent, session access, `followup`) before moving on, so
 * followups keep event order and a start failure blocks later events. Only the
 * bounded settle phase — waiting for the turn to splice the message and
 * flushing it — runs in parallel, up to `maxConcurrentWakes` at a time. An
 * event stays unacked until its wake settles, and the bus advances its cursor
 * only through contiguous completions.
 */
import { decide, gate, decisionKey } from '../domain/policy.js'
import { reviewStillWanted } from './auto-review.js'
import { mrReviewStillWanted } from '../integrations/mr-link.js'
import { isSessionStartFailure } from './agent-sessions.js'

const SUBSCRIPTION_PROJECTION = 'projection'
const SUBSCRIPTION_DISPATCH = 'dispatch'

/**
 * Local producers whose events may carry a human actor. External ingress fixes
 * its source to `github`/`generic` (or something unknown), so a payload that
 * merely says `by: 'human'` can never claim the budget exemption.
 */
const HUMAN_WAKE_SOURCES = new Set(['comment', 'workbench', 'panel', 'tool', 'dispatch'])

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {Array<{start: number, end: number}>} deps.quietRanges parsed quiet hours.
 * @param {() => object[]} deps.loadRules stored wake rules.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the project is readable.
 * @param {(origin: unknown) => boolean} deps.isLocalOrigin whether a session origin is local.
 * @param {object} deps.stages stage runtime (`stale`, `sweep`).
 * @param {object} deps.retirement session retirement tracker.
 * @param {object} deps.worktrees worktree runtime.
 * @param {Function} deps.wake start one wake (returns `{ delivered, settle? }`).
 * @param {object} deps.notify outbound notifications.
 * @param {object} deps.autoReview auto review.
 * @param {object} deps.ciLink CI link.
 * @param {object} deps.mrLink MR link.
 * @param {Function} deps.pumpAssignments promotion step.
 * @param {Function} deps.pumpQueues promotion step.
 * @param {Function} deps.reconcileStalledIssues promotion step.
 * @param {Function} deps.reconcileStalledTasks promotion step.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 */
export function createDispatchLoop({
  runtime, config, trace, quietRanges, loadRules, knob, projectAvailable, isLocalOrigin, refreshProjects,
  stages, retirement, worktrees, wake, notify, autoReview, ciLink, mrLink,
  pumpAssignments, pumpQueues, reconcileStalledIssues, reconcileStalledTasks,
  emit,
}) {
  /** How many drain passes one pump may run before it yields to the next tick. */
  const PUMP_PASSES = 6
  /** Settle jobs whose followup has been queued but whose delivery is not flushed yet. */
  const inflight = new Set()
  /** `subscription:seq` pairs whose settle job is still running. */
  const pendingSeqs = new Set()
  /** Pump continuations waiting for a wake slot to free. */
  let slotWaiters = []
  /** Set when a background settle failure needs the retry timer instead of more events. */
  let failurePending = false
  /** Ask for one more pump when the current one is already on its way out. */
  let pumpAgain = false
  /** Set by cancelWaiters() during teardown so no drain waits on a hung wake. */
  let cancelled = false
  let resolveCancelSignal
  const cancelSignal = new Promise(resolve => { resolveCancelSignal = resolve })

  function humanWakeOf(event) {
    if (!HUMAN_WAKE_SOURCES.has(event.source)) return false
    // `by` and `comment.actor` are free-form payload fields a raw emitter can
    // set. Only the command paths that actually spoke for a local human stamp
    // `bySessionId: 'human'`; the raw tool overwrites any caller-supplied value
    // with the calling session/external actor.
    return event.payload?.bySessionId === 'human'
  }

  function reserveSlot() {
    runtime.activeWakes += 1
    let released = false
    return {
      release() {
        if (released) return
        released = true
        runtime.activeWakes -= 1
        // One release may unblock the pump waiting on concurrency; it re-checks
        // the gate before reserving again.
        const waiters = slotWaiters
        slotWaiters = []
        for (const resolve of waiters) resolve()
      },
    }
  }

  /** Resolve once at least one wake slot is free (or the plugin is disposed). */
  function waitForSlot() {
    if (cancelled || runtime.disposed || runtime.activeWakes < config.maxConcurrentWakes) return Promise.resolve()
    return new Promise(resolve => { slotWaiters.push(resolve) })
  }

  /**
   * Release every pump waiting for a wake slot and stop waiting on hung settle
   * flushes. Called from stop() before teardown drains the pump.
   */
  function cancelWaiters() {
    if (cancelled) return
    cancelled = true
    const waiters = slotWaiters
    slotWaiters = []
    for (const resolve of waiters) resolve()
    resolveCancelSignal()
  }

  /** Wait for active settles, but never block teardown after cancellation. */
  async function settleInflight() {
    while (inflight.size > 0 && !cancelled && !runtime.disposed) {
      await Promise.race([Promise.allSettled([...inflight]), cancelSignal])
    }
  }

  /** Coalesce pump requests: one microtask per burst, but never lose a request. */
  function schedulePump() {
    if (runtime.disposed) return
    if (runtime.pumpPromise !== undefined) { pumpAgain = true; return }
    if (runtime.timer !== undefined) return
    runtime.pumpPromise = Promise.resolve()
      .then(() => pump())
      .catch(error => { runtime.status.lastPumpError = String(error?.message ?? error) })
      .finally(() => {
        runtime.pumpPromise = undefined
        if (pumpAgain) {
          pumpAgain = false
          if (runtime.timer === undefined) schedulePump()
        }
      })
  }

  /** A gate that must wait rather than drop; retry on a timer. */
  function scheduleRetry() {
    if (runtime.disposed || runtime.timer !== undefined) return
    runtime.timer = setTimeout(() => {
      runtime.timer = undefined
      schedulePump()
    }, config.retryDelayMs)
    runtime.timer.unref?.()
  }

  function spendBudget(issueId) {
    const key = `budget:${issueId}`
    const current = runtime.store.get('meta', key)?.value ?? 0
    runtime.store.put('meta', key, { value: current + 1 })
  }

  function isFinished(subscriptionId, seq) {
    if (runtime.bus?.isCompleted?.(subscriptionId, seq) === true) return true
    return pendingSeqs.has(`${subscriptionId}:${seq}`)
  }

  /** Whether either subscription still has an event needing work. */
  function hasUnprocessedEvents() {
    if (runtime.bus === undefined) return false
    const batchLimit = Math.max(50, Number(config.maxConcurrentWakes) + 1 || 50)
    return [SUBSCRIPTION_PROJECTION, SUBSCRIPTION_DISPATCH].some(subscriptionId => {
      const cursor = runtime.bus.cursorOf(subscriptionId)
      const batch = runtime.bus.since(cursor, batchLimit)
      return batch.some(event => !isFinished(subscriptionId, event.seq))
    })
  }

  /** A background settle failure goes through the same dead-letter/retry path. */
  function recordJobFailure(subscriptionId, event, error) {
    trace(`handleOne:error ${subscriptionId}#${event.seq}: ${error?.message ?? error}`)
    let failure
    try {
      failure = runtime.bus.fail(subscriptionId, event.seq, error?.message ?? error)
    } catch (failError) {
      trace(`handleOne:fail-error ${subscriptionId}#${event.seq}: ${failError?.message ?? failError}`)
    }
    runtime.status.lastError = `${subscriptionId}#${event.seq}: ${error?.message ?? error}`
    if (failure?.dead === true) return
    failurePending = true
    scheduleRetry()
  }

  function launchJob(subscriptionId, event, outcome) {
    const pendingKey = `${subscriptionId}:${event.seq}`
    pendingSeqs.add(pendingKey)
    let job
    job = outcome.completion.then(
      result => {
        if (result?.delivered === true && result.issueId !== undefined && result.humanWake !== true) spendBudget(result.issueId)
        try {
          runtime.bus.ack(subscriptionId, event.seq)
          if (subscriptionId === SUBSCRIPTION_DISPATCH) { retirement.settle(event); worktrees.settle(event) }
        } catch (error) {
          recordJobFailure(subscriptionId, event, error)
        }
      },
      error => { recordJobFailure(subscriptionId, event, error) },
    ).catch(error => {
      trace(`launch:finalize ${subscriptionId}#${event.seq}: ${error?.message ?? error}`)
    }).finally(() => {
      pendingSeqs.delete(pendingKey)
      inflight.delete(job)
      outcome.slot?.release()
      schedulePump()
    })
    inflight.add(job)
  }

  /**
   * Handle one (subscription, event) pair.
   * @returns 'done' when handled now, 'launched' when the wake settles in the
   *   background, 'retry' when the event must wait for the retry timer, or
   *   'concurrency' when a wake slot is full.
   */
  async function handleOne(subscriptionId, event) {
    runtime.domainOwner.verify()
    if (!runtime.bus.claim(subscriptionId, event.seq)) return 'retry'
    try {
      if (event.seq <= (runtime.cutoffSeq ?? 0)) { runtime.bus.ack(subscriptionId, event.seq); return 'done' }
      if (subscriptionId === SUBSCRIPTION_PROJECTION) {
        // Project files are authoritative; projection only re-reads them.
        runtime.bus.ack(subscriptionId, event.seq)
        return 'done'
      }
      const outcome = await dispatch(event)
      if (outcome.status === 'retry' || outcome.status === 'concurrency') {
        runtime.store.del('claims', `${subscriptionId}-${event.seq}`)
        return outcome.status
      }
      if (outcome.status === 'launched') {
        launchJob(subscriptionId, event, outcome)
        return 'launched'
      }
      try {
        if (outcome.delivered === true && outcome.issueId !== undefined && outcome.humanWake !== true) spendBudget(outcome.issueId)
        runtime.bus.ack(subscriptionId, event.seq)
        retirement.settle(event); worktrees.settle(event)
      } finally {
        outcome.slot?.release()
      }
      return 'done'
    } catch (error) {
      trace(`handleOne:error ${subscriptionId}#${event.seq}: ${error?.message ?? error}`)
      let failure
      try {
        failure = runtime.bus.fail(subscriptionId, event.seq, error?.message ?? error)
      } catch (failError) {
        trace(`handleOne:fail-error ${subscriptionId}#${event.seq}: ${failError?.message ?? failError}`)
        throw failError
      }
      runtime.status.lastError = `${subscriptionId}#${event.seq}: ${error?.message ?? error}`
      return failure.dead ? 'done' : 'retry'
    }
  }

  /**
   * Decide and, when allowed, start one wake. The gate check and the slot
   * reservation happen in the same synchronous segment; the wake's start phase
   * is awaited here and its settle phase is handed to the caller.
   */
  async function dispatch(event) {
    trace(`dispatch:enter ${event.id} ${event.type}`)
    if (event.suppressed !== undefined) return { status: 'done' }
    const task = event.payload?.taskId ? runtime.store.get('tasks', event.payload.taskId)?.task : undefined
    const issueId = event.subject?.kind === 'issue' ? event.subject.id : event.payload?.issueId ?? task?.issueId
    const issue = issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
    if (issueId !== undefined) {
      if (!issue) {
        const owner = runtime.store.get('meta', `eventProject:${event.id}`)?.value
        const project = owner && [...runtime.projects.values()].find(item => owner.workspaceId != null ? item.workspace.id === owner.workspaceId : item.workspace.path === owner.path)
        // A missing record is a deletion only after its owning project scanned successfully.
        if (!project || project.error) return { status: 'retry' }
        return { status: 'done' }
      }
      if (!projectAvailable(issue)) { runtime.status.lastProjectError = `project unavailable for pending event ${event.id}`; return { status: 'retry' } }
    } else if (task && !task.localOnly && !projectAvailable(task)) {
      return { status: 'retry' }
    }
    // A queued event describes an earlier snapshot, not authority to start work.
    // In particular, an explicit wake must not bypass a later close or reassignment.
    if (issue?.state === 'closed') return { status: 'done' }
    if (event.type === 'issue.started' && (issue?.state !== 'in_progress' || issue.leadSessionId !== event.payload?.sessionId || !isLocalOrigin(issue.sessionOrigin))) return { status: 'done' }
    if (event.type === 'task.dispatched' && (!task || task.state !== 'queued' || task.issueId !== event.payload?.issueId || task.mode !== event.payload?.mode || task.sessionId !== event.payload?.sessionId || task.prompt !== event.payload?.prompt)) return { status: 'done' }
    if (event.type === 'issue.recovery' && (issue?.state !== 'in_progress' || issue.leadSessionId !== event.payload?.sessionId)) return { status: 'done' }
    if ((event.type === 'issue.review_requested' && !reviewStillWanted(issue, event)) || stages.stale(event, issue)) return { status: 'done' }
    if (event.type === 'issue.mr_review_requested' && !mrReviewStillWanted(issue, event)) return { status: 'done' }
    const decision = decide(event, {
      rules: loadRules(),
      tasks: id => (id === undefined ? undefined : runtime.store.get('tasks', id)?.task),
      issues: id => (id === undefined ? undefined : runtime.store.get('issues', id)?.issue),
    })
    // A human acting on the requirement must never be silenced by the wake
    // budget: comments, verdicts and assignments are exempt from that gate only
    // (and still never spend the budget). External producers are not human
    // actions even when a payload claims `by: 'human'`.
    const humanWake = humanWakeOf(event)
    const verdict = gate(decision, {
      depth: event.depth,
      // Depth and budget can be tuned per project: one noisy repository should
      // not have to change the budget of every other one.
      maxDepth: knob(issue, 'maxDepth'),
      quietRanges,
      now: Date.now(),
      issueWakeCount: issueId === undefined ? 0 : (runtime.store.get('meta', `budget:${issueId}`)?.value ?? 0),
      perIssueWakeBudget: knob(issue, 'perIssueWakeBudget'),
      activeWakes: runtime.activeWakes,
      maxConcurrentWakes: config.maxConcurrentWakes,
      skipBudget: humanWake,
    })
    // Synchronous reservation: nothing may await between the gate read and
    // this increment, or two dispatches could both pass the concurrency gate.
    const slot = verdict.suppressed === undefined ? reserveSlot() : undefined

    const record = {
      eventId: event.id,
      seq: event.seq,
      type: event.type,
      level: decision.level,
      mode: decision.mode,
      sessionId: decision.sessionId,
      preset: decision.preset,
      reason: verdict.suppressed === undefined ? decision.reason : `${decision.reason} (suppressed: ${verdict.suppressed})`,
      suppressed: verdict.suppressed,
      decidedAt: Date.now(),
    }
    trace(`dispatch:decide ${event.id} level=${decision.level} mode=${decision.mode} suppressed=${verdict.suppressed}`)
    runtime.store.put('decisions', decisionKey(event.seq, SUBSCRIPTION_DISPATCH), { decision: record })
    try {
      notify.onEvent(event, issue); await autoReview.onEvent(event, issue); await ciLink.onEvent(event); await mrLink.onEvent(event) // before the gates: they hold wakes, not notices

      if (verdict.suppressed === 'concurrency') return { status: 'concurrency' }
      if (verdict.suppressed !== undefined) return { status: 'done' }

      if (event.type === 'issue.recovery' || event.type === 'task.recovery') {
        const key = event.type === 'issue.recovery' ? `relive:${issueId}` : `relive-task:${event.payload.taskId}`
        const mark = runtime.store.get('meta', key)?.value ?? { attempts: 0 }
        if (mark.eventId !== event.id) {
          runtime.store.put('meta', key, { value: { ...mark, attempts: mark.attempts + 1, at: Date.now(), eventId: event.id } })
          if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
        }
      }
      const issueLeadTarget = event.subject?.kind === 'issue' && decision.mode === 'reuse' &&
        (decision.level === 'L2' || decision.level === 'L-target') && decision.sessionId === issue?.leadSessionId
      const started = await wake(event, decision, issueId, issueLeadTarget)
      if (started.settle !== undefined) {
        const completion = Promise.resolve().then(() => started.settle()).then(() => ({ delivered: started.delivered, issueId, humanWake }))
        return { status: 'launched', completion, slot }
      }
      return { status: 'done', slot, delivered: started.delivered === true, issueId, humanWake }
    } catch (error) {
      slot?.release()
      // A fresh wake whose session could not be created (or whose preset mount
      // failed and rolled the session back) delivered nothing: projecting
      // `task.failed` lets the dispatcher know instead of retrying to a dead
      // letter while the task stays queued for ever. Errors whose delivery is
      // uncertain keep the retry path so a possibly running session is safe.
      if (event.type === 'task.dispatched' && isSessionStartFailure(error)) {
        const reason = `无法启动派发任务的会话: ${error?.message ?? error}`
        try {
          await emit({
            source: 'workbench',
            type: 'task.failed',
            partition: `task:${event.payload.taskId}`,
            dedupeKey: `task-dispatch-failed:${event.id}`,
            subject: { kind: 'task', id: event.payload.taskId },
            payload: {
              taskId: event.payload.taskId,
              issueId: event.payload.issueId ?? task?.issueId,
              summary: reason,
              notify: true,
              automated: true,
              by: 'workbench',
              bySessionId: 'workbench',
            },
          })
          runtime.status.lastError = `dispatch#${event.seq}: ${reason}`
          trace(`dispatch:task-failed ${event.id} ${reason}`)
          return { status: 'done' }
        } catch (reportError) {
          // Reporting failed too: fall back to the original retry path.
          trace(`dispatch:task-failed-error ${event.id}: ${reportError?.message ?? reportError}`)
        }
      }
      throw error
    }
  }

  /** Process one subscription in order, waiting for a slot when it is full. */
  async function processSubscription(subscriptionId) {
    const batchLimit = Math.max(50, Number(config.maxConcurrentWakes) + 1 || 50)
    let progressed = true
    while (progressed && !runtime.disposed && !failurePending) {
      progressed = false
      const cursor = runtime.bus.cursorOf(subscriptionId)
      const batch = runtime.bus.since(cursor, batchLimit)
      for (const event of batch) {
        if (runtime.disposed || failurePending) break
        if (isFinished(subscriptionId, event.seq)) continue
        let handled = await handleOne(subscriptionId, event)
        while (handled === 'concurrency' && !runtime.disposed && !failurePending) {
          if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
          await waitForSlot()
          if (runtime.disposed || failurePending) break
          handled = await handleOne(subscriptionId, event)
        }
        if (runtime.disposed) return 'ok'
        if (failurePending) {
          if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
          scheduleRetry()
          return 'blocked'
        }
        if (handled === 'retry') {
          if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
          scheduleRetry()
          return 'blocked'
        }
        if (handled === 'concurrency') continue
        progressed = true
      }
    }
    return 'ok'
  }

  /**
   * One pump: each subscription catches up from its cursor in batches. Wakes
   * start in order and settle concurrently; the pump may return while some are
   * still settling, but never before their events are acked or failed.
   */
  async function pump() {
    if (runtime.disposed || runtime.store === undefined) return
    failurePending = false
    refreshProjects()
    // Shared by every pass: a requirement whose start failed must cost one
    // create/rollback per pump, not one per pass.
    const attempted = new Set()
    for (let pass = 0; pass < PUMP_PASSES && !runtime.disposed; pass += 1) {
      let blocked = false
      for (const subscriptionId of [SUBSCRIPTION_PROJECTION, SUBSCRIPTION_DISPATCH]) {
        if (runtime.disposed || failurePending) break
        if (await processSubscription(subscriptionId) === 'blocked') { blocked = true; break }
        // Persist before the next subscription reads these projections: a wake
        // decision must never see an issue state that a crash would lose.
        const ok = await runtime.store.flush()
        trace(`pump:flush ${subscriptionId} ok=${ok} err=${runtime.store.lastWriteError?.message ?? 'none'}`)
        if (!ok) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
      }
      if (runtime.disposed) return
      if (blocked || failurePending) {
        if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
        if (failurePending) scheduleRetry()
        return
      }
      // Promotions happen after the batch, never inside it: starting a requirement
      // emits new events, and the next pass consumes them in order.
      if (runtime.suppressPromotions === 0) {
        await pumpAssignments()
        if (!runtime.disposed) await pumpQueues(attempted)
        if (!runtime.disposed) { await reconcileStalledIssues(); await stages.sweep() }
        if (!runtime.disposed) await reconcileStalledTasks()
      }
      if (runtime.disposed) return
      if (failurePending) {
        if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
        scheduleRetry()
        return
      }
      if (!hasUnprocessedEvents()) return
    }
  }

  /**
   * Drain: keep pumping and wait for every in-flight wake settle, then flush.
   * `promote: false` forbids this drain from claiming/starting/reviving work.
   */
  async function pumpNow(options = {}) {
    const quiet = options.promote === false
    if (quiet) runtime.suppressPromotions += 1
    try {
      // Keep the historical drain shape: a pumpNow gives the pump several
      // passes even when the first one created no event, because promotions can
      // advance state silently (for example resetting a relive budget before the
      // next sweep emits a recovery).
      for (let guard = 0; guard < 20; guard += 1) {
        if (runtime.disposed) break
        schedulePump()
        const inFlightPump = runtime.pumpPromise
        if (inFlightPump === undefined) {
          if (inflight.size > 0) { await settleInflight(); continue }
          break
        }
        await inFlightPump
        if (inflight.size > 0) await settleInflight()
      }
      // Beyond the fixed idle passes, wait for any remaining wake settles and
      // events they might have unblocked, but only while there is real work.
      for (let guard = 0; guard < 80; guard += 1) {
        if (runtime.disposed || runtime.timer !== undefined) break
        if (runtime.pumpPromise !== undefined) { await runtime.pumpPromise; continue }
        if (inflight.size > 0) { await settleInflight(); continue }
        if (!hasUnprocessedEvents()) break
        schedulePump()
      }
      // A normal drain waits every in-flight wake before returning; teardown
      // cancellation stops this wait so a hung settle flush cannot wedge stop.
      await settleInflight()
      if (!quiet && !runtime.disposed && runtime.timer === undefined && !hasUnprocessedEvents()) await pumpQueues()
      const flushed = await runtime.store.flush()
      trace(`flush ok=${flushed} err=${runtime.store.lastWriteError?.message ?? 'none'}`)
    } finally {
      if (quiet) runtime.suppressPromotions -= 1
    }
  }

  /** Wait until no wake settle is running; used by plugin teardown. */
  async function whenIdle() {
    await settleInflight()
  }

  return {
    schedulePump,
    pumpNow,
    pump,
    dispatch,
    hasUnprocessedEvents,
    whenIdle,
    cancelWaiters,
  }
}
