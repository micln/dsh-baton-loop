/**
 * workbench — a thin orchestration layer over DSH primitives: a durable event
 * bus, GitHub-style issues with a comment stream, and explicit wake decisions.
 *
 * Two stages, never one:
 *   1. ingress normalizes an outside event into one bus event (no waking here);
 *   2. a subscription decides, per event, whether and where to wake a session.
 *
 * Everything host-specific is here; the rules live in bus.js / policy.js /
 * issue.js and are unit-tested without a host.
 *
 * @module dsh-workbench
 */

import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { hostname, userInfo } from 'node:os'
import { acquireDomainOwner } from './domain-owner.js'
import { createStrictStorageDomain } from './strict-storage.js'
import { Bus, eventIdOf, normalizeEvent, fallbackDedupeKey } from './bus.js'
import { openStore, Mutex } from './store.js'
import { decide, gate, parseQuietHours, decisionKey } from './policy.js'
import { foldIssue, foldTask, commentTail, canTransition, ISSUE_STATES, ISSUE_TRANSITIONS } from './issue.js'
import { createWorkspaceSync } from './workspace-sync.js'
import { createRoles } from './roles.js'
import { createLiveness } from './liveness.js'
import { createProjects } from './projects.js'
import { createAgentSessions } from './agent-sessions.js'
import { createWake } from './wake.js'
import { wakeMessageText, buildWakeMessage } from './wake-message.js'
import { createIngressHttp } from './ingress-http.js'
import { createNotify } from './notify.js'
import { createAutoReview, reviewStillWanted, sessionModelKey } from './auto-review.js'
import { createCiLink } from './ci-link.js'
import { createMrLink, mrReviewStillWanted } from './mr-link.js'
import { createMrWatch } from './mr-watch.js'
import { createEmitSerial } from './emit-event.js'
import { createQueue } from './queue.js'
import { createQueries } from './queries.js'
import { createCommands } from './commands-api.js'
import { createSettingsApi } from './settings-api.js'
import { DEFAULTS, normalizeConfig } from './plugin-config.js'
import { restartHost } from './restart.js'
import { createRetirement } from './session-retire.js'
import { createWorktrees } from './worktree.js'
import { createStages } from './stages.js'
import { appendFileSync } from 'node:fs'
import { loadWorkbenchService } from './service.js'
import { registerTools } from './tools.js'
import { AUTO_ASSIGN_NONE } from './settings.js'

/** Loader name. */
export const name = 'workbench'

/**
 * Hard dependencies only. `webServer` / `webhookRuntime` / `typert` are
 * optional by design: the plugin must be installable into any profile at any
 * time (see the design doc §10.4), so optional services are read with
 * `ctx.get()` and their absence disables a feature, not the plugin.
 */
export const inject = ['agents', 'sessions', 'tools', 'storageDomain']

/** How many drain passes one pump may run before it yields to the next tick. */
const PUMP_PASSES = 6



const SUBSCRIPTION_PROJECTION = 'projection'
const SUBSCRIPTION_DISPATCH = 'dispatch'

/** Temporary boot tracing, enabled only with WB_DEBUG=1. */
function trace(message) {
  if (process.env.WB_DEBUG !== '1') return
  try { appendFileSync('/tmp/wb-workbench-debug.log', `${new Date().toISOString()} ${message}\n`) } catch {}
}

export function apply(ctx, rawConfig, testBackend) {
  trace('apply:enter')
  const config = normalizeConfig(rawConfig)
  const quietRanges = parseQuietHours(config.quietHours)
  const mutex = new Mutex()
  const emitMutex = new Mutex()

  /** Mutable runtime state; all of it is reconstructible from the store. */
  const runtime = {
    roleApplies: new Map(),
    // Session handles this plugin created (requirement sessions + fresh wakes).
    ownedAgents: new Map(),
    store: undefined,
    bus: undefined,
    activeWakes: 0,
    // While > 0, pumps skip promotions (auto-claim, queue starts, liveness):
    // writing a comment must never start a session as a side effect.
    suppressPromotions: 0,
    timer: undefined,
    disposed: false,
    pumpPromise: undefined,
    // Project settings read from `<workspace>/.agents/baton-loop.json`, keyed by
    // workspace path. Refreshed at boot, after a save, and when the panel asks.
    projectSettings: new Map(),
    settingsRevisions: new Map(),
    projects: new Map(),
    projectOwners: new Map(),
    records: { issues: new Map(), tasks: new Map() },
    invalidRecords: { issues: new Set(), tasks: new Set() },
    status: { ingress: {}, service: false },
    // Restarting from the panel is opt-in and reads `config.devMode`: the profile
    // entry can set it, and the settings tab flips the same key live (it is a
    // global settings field, so `applyGlobalSettings` writes it). Guessing from
    // the module path put the button on ordinary instances — every local install
    // is a `link:`, so that is not what "development mode" can mean.
    restarting: false,
  }

  const retirement = createRetirement({
    trace,
    readIssue: issueId => runtime.store?.get('issues', issueId)?.issue,
    onRetire: ({ sessionId, issueId, at }) => {
      runtime.ownedAgents.delete(sessionId)
      runtime.status.lastRetire = { sessionId, issueId, at }
      try { runtime.store?.del('meta', sessionModelKey(sessionId)) } catch { /* best effort */ }
      void worktrees.cleanup(issueId)
    },
    onError: ({ sessionId, error }) => {
      runtime.status.lastRetireError = `retire ${sessionId}: ${error?.message ?? error}`
    },
  })

  const workspaceSync = createWorkspaceSync({
    ctx, runtime, config, trace,
    issues: () => (runtime.store?.entries('issues') ?? []).map(([, row]) => row.issue),
    // Another machine's session can never be validated against a local workspace.
    issueEligible: issue => issue?.leadSessionId != null && typeof issue.sessionOrigin === 'string' && isLocalOrigin(issue.sessionOrigin),
  })

  /**
   * Dedupe key for a command from a human (panel button, HTTP ingress, tool).
   *
   * `fallbackDedupeKey` hashes the payload, so two *deliberate* repeats of the
   * same command (unblock a requirement that got blocked again, re-assign to the
   * same agent) hashed to the same key and the second one was swallowed as a
   * duplicate: the click looked like a no-op and nothing was logged. Command
   * identity is the invocation, not the payload.
   */
  function commandKey(type, subjectId) {
    return `c:${type}:${subjectId}:${randomUUID()}`
  }

  function localSessionOrigin() {
    try { return `${userInfo().username}@${hostname()}#DSH` } catch { runtime.status.lastProjectError = '无法确定会话来源'; return null }
  }

  function isLocalOrigin(origin) {
    const local = localSessionOrigin()
    return typeof local === 'string' && local !== '' && origin === local
  }

  /** Persist shared state first; a partial write is quarantined for manual repair. */
  async function emit(input, expectedIssue, expectedAutoAssignment) {
    return emitMutex.run(() => emitSerial(input, expectedIssue, expectedAutoAssignment))
  }

  /** Coalesce pump requests: one microtask per burst. */
  function schedulePump() {
    if (runtime.disposed || runtime.pumpPromise !== undefined || runtime.timer !== undefined) return
    runtime.pumpPromise = Promise.resolve()
      .then(() => pump())
      .catch(error => { runtime.status.lastPumpError = String(error?.message ?? error) })
      .finally(() => { runtime.pumpPromise = undefined })
  }

  /**
   * One pump: each subscription catches up from its cursor, serially.
   *
   * It drains in passes rather than once, because the tail of a pass *creates*
   * events (starting a queued requirement emits `issue.started`). `emit` cannot
   * schedule another pump while this one is running, so a single pass used to
   * leave those events unprojected and unwoken until some unrelated event
   * happened to arrive — the requirement sat in "进行中" with nobody on it.
   */
  async function pump() {
    if (runtime.disposed || runtime.store === undefined) return
    refreshProjects()
    // Shared by every pass: a requirement whose start failed must cost one
    // create/rollback per pump, not one per pass (`startCooldownMs: 0` retries
    // on the next pump instead of spinning inside this one).
    const attempted = new Set()
    for (let pass = 0; pass < PUMP_PASSES && !runtime.disposed; pass += 1) {
      const blocked = await mutex.run(async () => {
        for (const subscriptionId of [SUBSCRIPTION_PROJECTION, SUBSCRIPTION_DISPATCH]) {
          let progressed = true
          while (progressed && !runtime.disposed) {
            progressed = false
            const cursor = runtime.bus.cursorOf(subscriptionId)
            const batch = runtime.bus.since(cursor, 50)
            for (const event of batch) {
              if (runtime.disposed) break
              const handled = await handleOne(subscriptionId, event)
              if (handled === 'retry') {
                if (!await runtime.store.flush()) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
                scheduleRetry()
                return true
              }
              progressed = true
            }
          }
          // Persist before the next subscription reads these projections: a wake
          // decision must never see an issue state that a crash would lose.
          const ok = await runtime.store.flush()
          trace(`pump:flush ${subscriptionId} ok=${ok} err=${runtime.store.lastWriteError?.message ?? 'none'}`)
          if (!ok) throw new Error(`workbench storage flush failed: ${runtime.store.lastWriteError}`)
        }
      })
      if (blocked) return
      // Promotions happen after the batch, never inside it: starting a requirement
      // emits new events, and the next pass consumes them in order.
      if (!runtime.disposed && runtime.suppressPromotions === 0) {
        await pumpAssignments()
        if (!runtime.disposed) await pumpQueues(attempted)
        if (!runtime.disposed) { await reconcileStalledIssues(); await stages.sweep() }
        if (!runtime.disposed) await reconcileStalledTasks()
      }
      if (runtime.disposed || !hasUnprocessedEvents()) return
    }
  }

  /** Whether either subscription still has events waiting. */
  function hasUnprocessedEvents() {
    if (runtime.bus === undefined) return false
    return [SUBSCRIPTION_PROJECTION, SUBSCRIPTION_DISPATCH]
      .some(subscriptionId => {
        const cursor = runtime.bus.cursorOf(subscriptionId)
        return typeof runtime.bus.hasAfter === 'function'
          ? runtime.bus.hasAfter(cursor)
          : runtime.bus.since(cursor, 1).length > 0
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

  /**
   * Handle one (subscription, event) pair.
   * @returns 'done' when the cursor may advance, 'retry' when it must wait.
   */
  async function handleOne(subscriptionId, event) {
    runtime.domainOwner.verify()
    if (!runtime.bus.claim(subscriptionId, event.seq)) return 'retry'
    try {
      if (event.seq <= (runtime.cutoffSeq ?? 0)) { runtime.bus.ack(subscriptionId, event.seq); return 'done' }
      if (subscriptionId === SUBSCRIPTION_PROJECTION) { /* project files are authoritative */ }
      else {
        const outcome = await dispatch(event)
        if (outcome === 'retry') {
          runtime.store.del('claims', `${subscriptionId}-${event.seq}`)
          return 'retry'
        }
      }
      runtime.bus.ack(subscriptionId, event.seq)
      // Dispatch only: projection sees the same event, and the retirement is a
      // session action, not a state projection.
      if (subscriptionId === SUBSCRIPTION_DISPATCH) { retirement.settle(event); worktrees.settle(event) }
      return 'done'
    } catch (error) {
      trace(`handleOne:error ${subscriptionId}#${event.seq}: ${error?.message ?? error}`)
      const failure = runtime.bus.fail(subscriptionId, event.seq, error?.message ?? error)
      runtime.status.lastError = `${subscriptionId}#${event.seq}: ${error?.message ?? error}`
      return failure.dead ? 'done' : 'retry'
    }
  }

  const {
    describeWorkspaceById, describeWorkspace, listRegistryWorkspaces, resolveWorkspace, settingsWorkspace,
    projectDirectoryExists, refreshProjects, prepareProjectWrite, projectAvailable, knownWorkspacePaths,
    refreshProjectSettings, settingsFor, knob,
  } = createProjects({ ctx, runtime, config, trace, currentRegistry })
  // Optional per-requirement git worktree (off by default): worktree.js, docs/WORKTREE.md.
  const worktrees = createWorktrees({ runtime, config, knob, trace, readIssue: id => runtime.store?.get('issues', id)?.issue, tracked: () => retirement.tracked(), exec: testBackend?.exec })

  /** Role id that claims owner-less requirements of this project, or null. */
  function autoAssignTarget(issue) {
    const value = settingsFor(issue).autoAssignRole ?? autoAssignValue()
    if (value === AUTO_ASSIGN_NONE) return null
    return getRole(value) ?? listRoles()[0] ?? null
  }

  /** Fold one event into the issue/task snapshots. */
  function applyProjection(event) {
    const payload = event.payload ?? {}
    if (event.type.startsWith('issue.')) {
      const issueId = payload.issueId
      if (typeof issueId !== 'string') return
      const current = runtime.store.get('issues', issueId)?.issue
      const next = foldIssue(current, event)
      if (next === undefined || next === current) return
      if (event.type === 'issue.created' && next.workspacePath === null) {
        Object.assign(next, describeWorkspace(payload.cwd))
      }
      runtime.store.put('issues', issueId, { issue: next })
      return
    }
    if (event.type.startsWith('task.')) {
      const taskId = payload.taskId
      if (typeof taskId !== 'string') return
      const current = runtime.store.get('tasks', taskId)?.task
      const next = foldTask(current, event)
      if (next !== undefined && next !== current) runtime.store.put('tasks', taskId, { task: next })
    }
  }

  /** Decide and, when allowed, wake. Returns 'retry' when a gate is saturated. */
  async function dispatch(event) {
    trace(`dispatch:enter ${event.id} ${event.type}`)
    if (event.suppressed !== undefined) return 'done'
    const task = event.payload?.taskId ? runtime.store.get('tasks', event.payload.taskId)?.task : undefined
    const issueId = event.subject?.kind === 'issue' ? event.subject.id : event.payload?.issueId ?? task?.issueId
    const issue = issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
    if (issueId !== undefined) {
      if (!issue) {
        const owner = runtime.store.get('meta', `eventProject:${event.id}`)?.value
        const project = owner && [...runtime.projects.values()].find(item => owner.workspaceId != null ? item.workspace.id === owner.workspaceId : item.workspace.path === owner.path)
        // A missing record is a deletion only after its owning project scanned successfully.
        if (!project || project.error) return 'retry'
        return 'done'
      }
      if (!projectAvailable(issue)) { runtime.status.lastProjectError = `project unavailable for pending event ${event.id}`; return 'retry' }
    } else if (task && !task.localOnly && !projectAvailable(task)) {
      return 'retry'
    }
    // A queued event describes an earlier snapshot, not authority to start work.
    // In particular, an explicit wake must not bypass a later close or reassignment.
    if (issue?.state === 'closed') return 'done'
    if (event.type === 'issue.started' && (issue?.state !== 'in_progress' || issue.leadSessionId !== event.payload?.sessionId || !isLocalOrigin(issue.sessionOrigin))) return 'done'
    if (event.type === 'task.dispatched' && (!task || task.state !== 'queued' || task.issueId !== event.payload?.issueId || task.mode !== event.payload?.mode || task.sessionId !== event.payload?.sessionId || task.prompt !== event.payload?.prompt)) return 'done'
    if (event.type === 'issue.recovery' && (issue?.state !== 'in_progress' || issue.leadSessionId !== event.payload?.sessionId)) return 'done'
    if ((event.type === 'issue.review_requested' && !reviewStillWanted(issue, event)) || stages.stale(event, issue)) return 'done'
    if (event.type === 'issue.mr_review_requested' && !mrReviewStillWanted(issue, event)) return 'done'
    const decision = decide(event, {
      rules: loadRules(),
      tasks: id => (id === undefined ? undefined : runtime.store.get('tasks', id)?.task),
      issues: id => (id === undefined ? undefined : runtime.store.get('issues', id)?.issue),
    })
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
    })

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

    notify.onEvent(event, issue); await autoReview.onEvent(event, issue); await ciLink.onEvent(event); await mrLink.onEvent(event) // before the gates: they hold wakes, not notices

    if (verdict.suppressed === 'concurrency') return 'retry'
    if (verdict.suppressed !== undefined) return 'done'

    if (event.type === 'issue.recovery' || event.type === 'task.recovery') {
      const key = event.type === 'issue.recovery' ? `relive:${issueId}` : `relive-task:${event.payload.taskId}`
      const mark = runtime.store.get('meta', key)?.value ?? { attempts: 0 }
      if (mark.eventId !== event.id) {
        runtime.store.put('meta', key, { value: { ...mark, attempts: mark.attempts + 1, at: Date.now(), eventId: event.id } })
        if (!await runtime.store.flush()) throw new Error('cannot persist recovery attempt')
      }
    }
    runtime.activeWakes += 1
    try {
      const issueLeadTarget = event.subject?.kind === 'issue' && decision.mode === 'reuse' &&
        (decision.level === 'L2' || decision.level === 'L-target') && decision.sessionId === issue?.leadSessionId
      await wake(event, decision, issueId, issueLeadTarget)
      // The budget throttles autonomous wakes (agent loops, recovery sweeps).
      // A human acting on the requirement must never be silenced by it: panel
      // comments, verdicts and assignments are not counted. Comments carry the
      // actor inside `payload.comment` instead of `payload.by`.
      const externalWake = typeof event.payload?.bySessionId === 'string' && event.payload.bySessionId.startsWith('external:')
      const humanWake = !externalWake && (event.payload?.by === 'human'
        || event.payload?.bySessionId === 'human'
        || event.payload?.comment?.actor === 'human')
      if (issueId !== undefined && !humanWake) {
        const key = `budget:${issueId}`
        const current = runtime.store.get('meta', key)?.value ?? 0
        runtime.store.put('meta', key, { value: current + 1 })
      }
    } finally {
      runtime.activeWakes -= 1
    }
    return 'done'
  }

  const { listRoles, getRole, saveRole, seedRoles, deleteRole, roleOf, bindRole, applyRolePolicy } = createRoles({
    // Read through the config object: applyGlobalSettings() folds the stored
    // Settings value into it after boot, and a bot saved later must see the
    // current default instead of the value frozen at construction time.
    ctx, runtime, trace, schedulePump, defaultLoad: () => config.agentLoadDefault,
  })

  const emitSerial = createEmitSerial({ runtime, config, localSessionOrigin, refreshProjects, projectAvailable, prepareProjectWrite, autoAssignTarget, schedulePump })

  /** Rules from the store, seeded once from config. */
  function loadRules() {
    if (runtime.rulesCache !== undefined) return runtime.rulesCache
    let rows = runtime.store.entries('rules')
      .filter(([, row]) => row.rule !== undefined)
      .map(([, row]) => row.rule)
    if (rows.length === 0 && config.rulesSeed.length > 0) {
      rows = config.rulesSeed.map((rule, index) => ({ id: rule.id ?? `seed-${index}`, ...rule }))
      for (const rule of rows) runtime.store.put('rules', rule.id, { rule })
    }
    runtime.rulesCache = rows
    return rows
  }

  const { reuseAgent, agentOptionsFor, createAgent, mountPreset } = createAgentSessions({
    ctx, runtime, config, trace, retirement, knob, workspaceSync,
  })

  /**
   * The Workspace registry as the host currently exposes it, without requiring
   * any particular method: reading (list) and writing (create) have different
   * availability, and a profile may expose a read-only surface.
   */
  function currentRegistry() {
    // `ctx.get` is asked first: an injected scope captured at boot reports
    // "domain is closed" once the app re-composes the registry.
    const direct = ctx.get('workspaceRegistry')
    if (direct !== undefined && typeof direct.list === 'function') return direct
    return runtime.workspaceRegistry
  }

  // Per-project multi-stage requirements (.baton/stages.json): stages.js, docs/STAGES.md.
  const stages = runtime.stages = createStages({ runtime, trace, emit, knob, getRole, bindRole, projectAvailable, refreshProjects, quietRanges, internal: () => internalApi })
  const { pumpAssignments, pumpQueues, startStatus } = createQueue({
    runtime, config, trace, emit, commandKey, localSessionOrigin, refreshProjects, projectAvailable, knob,
    autoAssignTarget, getRole, bindRole, applyRolePolicy, createAgent, prepareWorktree: worktrees.prepare, stageStart: stages.startPayload,
  })
  const { wakePending, reconcileStalledIssues, reconcileStalledTasks } = createLiveness({
    ctx, runtime, config, trace, emit, commandKey, isLocalOrigin, refreshProjects, projectAvailable, knob, reuseAgent, applyRolePolicy, quietRanges, beforeRecovery: stages.beforeRecovery,
  })
  const { wake } = createWake({
    ctx, runtime, config, retirement, refreshProjects, projectAvailable, isLocalOrigin,
    roleOf, getRole, applyRolePolicy, wakePending, reuseAgent, createAgent,
  })

  const { setupIngress } = createIngressHttp({ ctx, runtime, config, trace, emit })
  const notify = runtime.notify = createNotify({ runtime, config, trace })
  const autoReview = runtime.autoReview = createAutoReview({ ctx, runtime, trace, emit, knob, getRole, bindRole, agentOptionsFor })
  const ciLink = runtime.ciLink = createCiLink({ runtime, trace, emit }) // external.received → issue.linked / issue.ci
  const mrLink = runtime.mrLink = createMrLink({
    runtime, trace, emit, knob, getRole, bindRole, reviewerModel: autoReview.reviewerModel,
    ignoreAuthors: Array.isArray(config.ingress?.github?.ignoreAuthors) ? config.ingress.github.ignoreAuthors : [],
  }) // external.received → issue.commented / issue.mr_review_requested
  const mrWatch = runtime.mrWatch = createMrWatch({ runtime, config, trace, emit, knob, exec: testBackend?.cliExec })

  const queries = createQueries({ ctx, runtime, refreshProjects, listRegistryWorkspaces, describeWorkspace, roleOf, startStatus, stagesForWorkspace: stages.stagesForWorkspace })
  const settingsApi = createSettingsApi({
    ctx, runtime, config, trace, schedulePump, pumpNow: () => api.pumpNow(),
    refreshProjects, refreshProjectSettings, settingsWorkspace, projectDirectoryExists, prepareProjectWrite,
    listRoles, workspaceOptions: () => queries.workspaceOptions(),
  })
  const { GLOBAL_SETTINGS_KEY, autoAssignValue, applyGlobalSettings, restartSweep } = settingsApi

  /**
   * Host agent preset ids, for validating `wb_task_dispatch({ preset })`.
   * `null` means the roster is unavailable — the host exposes no
   * `agentPresets.list()` (headless, cropped) or the call failed — and the
   * dispatch then keeps its old behaviour: a failed capability probe must never
   * become a new failure.
   */
  async function hostPresetIds() {
    const presets = ctx.get('agentPresets')
    if (presets === undefined || typeof presets.list !== 'function') return null
    try {
      const list = await presets.list()
      if (!Array.isArray(list)) return null
      return list.map(item => item?.id).filter(id => typeof id === 'string' && id !== '')
    } catch (error) {
      trace(`presets:list failed ${error?.message ?? error}`)
      return null
    }
  }

  const commands = createCommands({
    runtime, config, emit, commandKey, getRole, listRoles, listPresets: hostPresetIds, bindRole,
    resolveWorkspace, describeWorkspace, internal: () => internalApi, knob, stageGate: stages,
  })

  const api = {
    emit,
    /**
     * Tool names a role may put in its allow/deny list. Read from the live
     * registry so the panel never offers a name `tools.restrict()` would reject.
     */
    tools() {
      try {
        const definitions = ctx.tools?.definitions?.() ?? []
        return definitions.map(definition => definition.name).filter(name => typeof name === 'string').sort()
      } catch (error) {
        trace(`tools:list failed ${error?.message ?? error}`)
        return []
      }
    },
    /** Provider/model catalog for the role's model picker; [] when llm is absent. */
    async models() {
      const llm = ctx.get('llm')
      if (llm === undefined) return []
      const rows = []
      for (const provider of llm.listProviders()) {
        try {
          for (const model of await llm.listModels(provider.id)) {
            rows.push({ provider: provider.id, model: model.id, name: model.name ?? model.id })
          }
        } catch (error) {
          trace(`models:${provider.id} failed ${error?.message ?? error}`)
        }
      }
      return rows
    },
    listRoles,
    saveRole,
    deleteRole,
    bindRole,
    applyRolePolicy,
    roleOf,
    /**
     * Drain: keep pumping until no pump is in flight and writes are flushed.
     * `promote: false` forbids this drain from claiming/starting/reviving work:
     * a comment must stay a comment, never a hidden `issue.started`.
     */
    async pumpNow(options = {}) {
      const quiet = options.promote === false
      if (quiet) runtime.suppressPromotions += 1
      try {
        for (let guard = 0; guard < 20; guard += 1) {
          schedulePump()
          const inFlight = runtime.pumpPromise
          if (inFlight === undefined) break
          await inFlight
        }
        if (!quiet && !runtime.disposed && runtime.timer === undefined && !hasUnprocessedEvents()) await pumpQueues()
        const flushed = await runtime.store.flush()
        trace(`flush ok=${flushed} err=${runtime.store.lastWriteError?.message ?? 'none'}`)
      } finally {
        if (quiet) runtime.suppressPromotions -= 1
      }
    },
    config,
    getStore: () => runtime.store,
    getIssue(id) {
      refreshProjects()
      return runtime.store?.get('issues', id)?.issue
    },
    settings: settingsApi.settings,
    saveSettings: settingsApi.saveSettings,
    ...queries,
    ...commands,
    ...stages.api,
    describeWorkspace,
    describeWorkspaceById,
    status() {
      return { ...runtime.status, dev: config.devMode === true }
    },

    /**
     * Restart the host process so host-half edits (`wire.js`, `index.js`) load.
     *
     * A terminal-launched `dsh web` has no supervisor, and the old process
     * cannot hand its listening socket over, so this spawns a small detached
     * shim that waits for the port to stop answering and then relaunches this
     * exact command line, and only then exits. stdout/stderr are not inherited:
     * a relaunched process cannot write to a pipe that closes with its parent.
     *
     * @param port - port the panel was served from; the shim waits for it.
     * @returns whether a restart was started, plus why not when refused.
     */
    restartHost: port => restartHost({ config, runtime }, port),
    /** Record that a human (not a model) wrote something. */
    humanActor: 'human',
  }

  // Keep externally initiated operations alive until teardown can safely close the store.
  const operations = new Set()
  const internalApi = { ...api }
  for (const [key, value] of Object.entries(api)) {
    if (typeof value !== 'function') continue
    api[key] = (...args) => {
      if (runtime.disposed) throw new Error('workbench is disposed')
      runtime.domainOwner.verify()
      const result = value(...args)
      if (result === null || typeof result?.then !== 'function') return result
      const pending = Promise.resolve(result).finally(() => operations.delete(pending))
      operations.add(pending)
      return pending
    }
  }

  function stop() {
    runtime.disposed = true
    runtime.status.ready = false
    if (runtime.timer !== undefined) clearTimeout(runtime.timer)
    if (runtime.sweep !== undefined) clearInterval(runtime.sweep)
    mrWatch?.stop()
    workspaceSync.stop()
  }

  let closing
  function finish() {
    if (closing === undefined) {
      closing = (async () => {
        try { await runtime.mrWatch?.whenIdle?.() } catch (error) { trace(`mr-watch:whenIdle ${error?.message ?? error}`) }
        await Promise.allSettled([...operations, runtime.pumpPromise, runtime.reconcilePromise].filter(Boolean))
        if (runtime.store && !await runtime.store.flush()) throw new Error(`cannot flush before project owner release: ${runtime.store.lastWriteError}`)
        const errors = []
        for (const files of runtime.projectOwners.values()) {
          try { files.releaseProjectOwner() } catch (error) { errors.push(error?.message ?? String(error)) }
        }
        runtime.projectOwners.clear()
        // Keep the domain lock when project ownership could not be safely released.
        if (errors.length) throw new Error(`project owner release failed: ${errors.join('; ')}`)
        await runtime.store?.close()
        runtime.domainOwner?.release?.()
      })()
    }
    return closing
  }

  /** Mount the Remote surface when this host has the typert loader. */
  async function mountService() {
    const Service = await loadWorkbenchService(api)
    if (runtime.disposed) return
    if (Service === undefined) {
      runtime.status.service = false
      return
    }
    try {
      await ctx.plugin(Service)
      runtime.status.service = true
    } catch (error) {
      runtime.status.service = false
      runtime.status.serviceError = String(error?.message ?? error)
    }
  }

  // Register before opening: unload can happen while the host is still opening it.
  let bootPromise
  ctx.effect(() => async () => {
    stop()
    await bootPromise
    await finish()
  })

  // ---- boot ----
  bootPromise = Promise.resolve().then(async () => {
    if (runtime.disposed) return
    try {
      trace(`services ${JSON.stringify(Object.fromEntries(['agentPresets','llm','agentDefaultModel','workspaceRegistry','workspaceController','sessions'].map(name => [name, ctx.get(name) !== undefined])))}`)
      trace('boot:open-store')
      if (testBackend !== undefined) {
        if (!testBackend?.storageDomain) throw new Error('explicit test storageDomain is required')
        runtime.domainOwner = acquireDomainOwner(config.domainLockPath)
        runtime.store = await openStore(testBackend.storageDomain)
      } else if (typeof config.strictStoragePath !== 'string' || config.strictStoragePath === '') {
        // Default: the host's own `baton` storage domain holds machine-local state
        // (bus log, cursors, bots, settings). Project business data lives in
        // `<project>/.baton/` and is protected by its own project owner lock.
        runtime.store = await openStore(ctx.storageDomain)
        runtime.domainOwner = { verify: () => true, release: () => {} }
      } else {
        const checkImportIntent = () => {
          try { lstatSync(`${config.strictStoragePath}.strict-import-intent.json`) } catch (error) {
            if (error?.code === 'ENOENT') return
            throw error
          }
          throw new Error('strict storage import intent exists; inspect and recover before starting')
        }
        checkImportIntent()
        runtime.store = await openStore(createStrictStorageDomain(config.strictStoragePath))
        checkImportIntent()
        // The strict domain owns and verifies its own owner.lock; never acquire a second lock.
        runtime.domainOwner = { verify: () => runtime.store.table('meta').get('__workbench_owner_probe__') }
      }
      if (runtime.disposed) return
      trace('boot:store-open')
      if (runtime.store.get('meta', 'projectStorageMigration') !== undefined) throw new Error('offline project migration is incomplete; inspect and recover before starting')
      if (runtime.store.entries('meta').some(([, row]) => row?.value?.kind === 'projectWrite')) throw new Error('incomplete project write requires manual inspection and recovery before starting')
      let marker = runtime.store.get('meta', 'projectStorageV1')?.value
      if (marker === undefined) {
        const legacy = ['log', 'issues', 'tasks', 'dead', 'cursors', 'dedupe', 'claims'].some(table => runtime.store.entries(table).length > 0) || (runtime.store.get('meta', 'seq')?.value ?? 0) !== 0
        if (legacy) throw new Error('legacy storage requires offline migration before project storage can start')
        marker = { version: 1, legacyCutover: true, cutoffSeq: 0 }
        runtime.store.put('meta', 'projectStorageV1', { value: marker })
        if (!await runtime.store.flush()) throw new Error(`cannot persist project storage marker: ${runtime.store.lastWriteError}`)
      }
      if (marker?.version !== 1 || marker.legacyCutover !== true || !Number.isSafeInteger(marker.cutoffSeq) || marker.cutoffSeq < 0) throw new Error('invalid project storage cutover marker')
      runtime.cutoffSeq = marker.cutoffSeq
      runtime.bus = new Bus(runtime.store, { maxDepth: config.maxDepth, owner: 'workbench' })
      seedRoles()
      // Stored settings outlive the profile config and must be live before the
      // first pump reads a budget or a queue limit.
      applyGlobalSettings(runtime.store.get('meta', GLOBAL_SETTINGS_KEY)?.value ?? {})
      refreshProjectSettings()
      // Heartbeat for the liveness sweep: a stalled requirement (follower session
      // ended) produces no events of its own, so nothing would ever pump again and
      // the board would look frozen. The settings tab can move or turn it off, so
      // it starts through the same function that re-arms it later.
      restartSweep()
      // A bound session must get its tool policy as soon as it exists: hosts
      // restart drop restrictions, and a session may be woken by anything.
      ctx.on('agent/disposed', (payload) => {
        const agent = payload?.agent
        if (runtime.ownedAgents.get(agent?.id) === agent) runtime.ownedAgents.delete(agent.id)
        if (runtime.roleApplies.get(agent?.id)?.agent === agent) runtime.roleApplies.delete(agent.id)
        retirement.untrack(agent?.id)
      })
      ctx.on('agent/created', (payload) => {
        const sessionId = payload?.agent?.id
        if (typeof sessionId !== 'string') return
        try {
          applyRolePolicy(sessionId)
        } catch (error) {
          trace(`role hook failed ${String(error?.message ?? error)}`)
        }
      })
      setupIngress()
      trace('boot:ingress')
      runtime.status.tools = registerTools(ctx, api)
      trace('boot:tools')
      await mountService()
      if (runtime.disposed) return
      trace('boot:service')
      // Sessions this app opens must appear under the Workspace of their
      // directory; the host never attaches one on its own. The boot delay lets
      // the app finish composing the registry first.
      workspaceSync.start()
      // Catch-up only: a fresh install must not replay history into wakes.
      schedulePump()
      runtime.status.ready = true
      mrWatch.start()
      trace(`boot:ready ${JSON.stringify(runtime.status)}`)
    } catch (error) {
      runtime.status.bootError = String(error?.message ?? error)
      ctx.logger?.error?.(`workbench: cannot open its store: ${runtime.status.bootError}`)
      stop()
      try { await finish() } catch (cleanupError) {
        runtime.status.cleanupError = String(cleanupError?.message ?? cleanupError)
        ctx.logger?.error?.(`workbench: cleanup failed: ${runtime.status.cleanupError}`)
      }
    }
  })

  /** Read-only status, exported so a probe plugin or the UI can assert readiness. */
  ctx.provide('workbenchStatus')
  ctx.set('workbenchStatus', {
    get() {
      return {
        ...runtime.status,
        cursor: runtime.bus === undefined ? {} : {
          projection: runtime.bus.cursorOf(SUBSCRIPTION_PROJECTION),
          dispatch: runtime.bus.cursorOf(SUBSCRIPTION_DISPATCH),
        },
        deadLetters: runtime.bus === undefined ? [] : runtime.bus.deadLetters(),
        roles: runtime.store === undefined ? [] : listRoles().map(role => ({ id: role.id, name: role.name, allow: role.allow.length, deny: role.deny.length })),
        lastWriteError: runtime.store?.lastWriteError === undefined ? null : String(runtime.store.lastWriteError.message ?? runtime.store.lastWriteError),
      }
    },
  })

  return { emit: api.emit, api, runtime, config }
}

export { normalizeConfig, wakeMessageText, buildWakeMessage }
export { eventIdOf, commentTail, canTransition, ISSUE_STATES, ISSUE_TRANSITIONS }
