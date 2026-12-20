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
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { homedir, hostname, userInfo } from 'node:os'
import { acquireDomainOwner } from './storage/domain-owner.js'
import { createStrictStorageDomain } from './storage/strict-storage.js'
import { Bus, eventIdOf, normalizeEvent, fallbackDedupeKey } from './domain/bus.js'
import { openStore, Mutex, WORKBENCH_DOMAIN } from './storage/store.js'
import { parseQuietHours } from './domain/policy.js'
import { foldIssue, foldTask, commentTail, canTransition, ISSUE_STATES, ISSUE_TRANSITIONS } from './domain/issue.js'
import { createWorkspaceSync } from './runtime/workspace-sync.js'
import { createRoles } from './runtime/roles.js'
import { mcpServerOfTool } from './tools/tool-catalog.js'
import { createDshHost } from './host/host-dsh.js'
import { createLiveness } from './runtime/liveness.js'
import { createProjects } from './runtime/projects.js'
import { createAgentSessions } from './runtime/agent-sessions.js'
import { createWake } from './runtime/wake.js'
import { wakeMessageText, buildWakeMessage } from './runtime/wake-message.js'
import { createIngressHttp } from './integrations/ingress-http.js'
import { createNotify } from './integrations/notify.js'
import { createAutoReview, sessionModelKey } from './runtime/auto-review.js'
import { createCiLink } from './integrations/ci-link.js'
import { createMrLink } from './integrations/mr-link.js'
import { createMrWatch } from './integrations/mr-watch.js'
import { createEmitSerial } from './runtime/emit-event.js'
import { createQueue } from './runtime/queue.js'
import { createQueries } from './api/queries.js'
import { createCommands } from './api/commands-api.js'
import { createSettingsApi } from './api/settings-api.js'
import { DEFAULTS, normalizeConfig } from './host/plugin-config.js'
import { restartHost } from './host/restart.js'
import { createRetirement } from './runtime/session-retire.js'
import { createWorktrees } from './integrations/worktree.js'
import { createStages } from './runtime/stages.js'
import { createDispatchLoop } from './runtime/dispatch-loop.js'
import { appendFileSync } from 'node:fs'
import { loadWorkbenchService } from './host/service.js'
import { buildTools, registerTools } from './tools/tools.js'
import { createMcpHttp } from './integrations/mcp-http.js'
import { AUTO_ASSIGN_NONE } from './storage/settings.js'

/** Loader name. */
export const name = 'workbench'

/**
 * Hard dependencies only. `webServer` / `webhookRuntime` / `typert` are
 * optional by design: the plugin must be installable into any profile at any
 * time (see the design doc §10.4), so optional services are read with
 * `ctx.get()` and their absence disables a feature, not the plugin.
 */
export const inject = ['agents', 'sessions', 'tools', 'storageDomain']

const SUBSCRIPTION_PROJECTION = 'projection'
const SUBSCRIPTION_DISPATCH = 'dispatch'

/** Package version for the MCP serverInfo; never fatal. */
const PACKAGE_VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0' } catch { return '0.0.0' }
})()

/** Temporary boot tracing, enabled only with WB_DEBUG=1. */
function trace(message) {
  if (process.env.WB_DEBUG !== '1') return
  try { appendFileSync('/tmp/wb-workbench-debug.log', `${new Date().toISOString()} ${message}\n`) } catch {}
}

/**
 * The default backend is the host's `baton` storage domain, whose files live
 * under `$DSH_HOME/storages`. Guard that shared machine-local state with the
 * same cross-process owner lock the strict backend uses, so two DSH profiles
 * (desktop + web) cannot both drive the same log and claim leases.
 */
function defaultDomainLockPath() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  const parent = join(home, 'storages')
  mkdirSync(parent, { recursive: true })
  return join(realpathSync(parent), `${WORKBENCH_DOMAIN.name}.lock`)
}

export function apply(ctx, rawConfig, testBackend) {
  trace('apply:enter')
  const config = normalizeConfig(rawConfig)
  const host = createDshHost(ctx, { trace })
  const quietRanges = parseQuietHours(config.quietHours)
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

  /** Set once the dispatch loop is assembled below. */
  let pumpLoop
  /** Stable entry point for modules assembled before the loop exists. */
  function schedulePump() { pumpLoop?.schedulePump() }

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
    workspaces: host.workspaces, sessions: host.sessions, runtime, config, trace,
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

  const {
    describeWorkspaceById, describeWorkspace, listRegistryWorkspaces, resolveWorkspace, settingsWorkspace,
    projectDirectoryExists, refreshProjects, prepareProjectWrite, projectAvailable, knownWorkspacePaths,
    refreshProjectSettings, settingsFor, knob,
  } = createProjects({ workspaces: host.workspaces, runtime, config, trace, currentRegistry })
  // Optional per-requirement git worktree (off by default): worktree.js, docs/guides/WORKTREE.md.
  const worktrees = createWorktrees({
    runtime, config, knob, trace,
    readIssue: id => runtime.store?.get('issues', id)?.issue,
    tracked: () => retirement.tracked(),
    exec: testBackend?.exec,
    cliExec: testBackend?.cliExec,
    linkIssue: input => api.linkIssue(input),
  })

  /** Role id that claims owner-less requirements of this project, or null. */
  function autoAssignTarget(issue) {
    const value = settingsFor(issue).autoAssignRole ?? autoAssignValue()
    if (value === AUTO_ASSIGN_NONE) return null
    const configured = typeof value === 'string' && value !== '' ? getRole(value) : undefined
    if (configured !== undefined && configured.disabled !== true) return configured
    // A disabled bot may still be named by an old assignment or the settings
    // dropdown; automatic claiming falls through to the first enabled bot
    // (steward) instead of routing work to a bot the user turned off.
    return listRoles().find(role => role.disabled !== true) ?? null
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

  const { listRoles, getRole, saveRole, seedRoles, deleteRole, roleOf, bindRole, applyRolePolicy, applyRoleSkills, releaseRolePolicies } = createRoles({
    // Read through the config object: applyGlobalSettings() folds the stored
    // Settings value into it after boot, and a bot saved later must see the
    // current default instead of the value frozen at construction time.
    agentRuntime: host.agentRuntime, toolPolicy: host.toolPolicy, runtime, config, trace, schedulePump, defaultLoad: () => config.agentLoadDefault,
    // Project bots live in <workspace>/.baton/bots.json: resolve a panel
    // workspace key to its directory, and re-read after a project-file write.
    refreshProjects, workspaceFor: settingsWorkspace,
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

  const { reuseAgent, agentOptionsFor, createAgent, mountPreset, discardAgent } = createAgentSessions({
    agentRuntime: host.agentRuntime, models: host.models, getRole, roleOf, runtime, config, trace, retirement, knob, workspaceSync,
  })

  /**
   * The Workspace registry as the host currently exposes it, without requiring
   * any particular method: reading (list) and writing (create) have different
   * availability, and a profile may expose a read-only surface.
   */
  function currentRegistry() {
    // `ctx.get` is asked first: an injected scope captured at boot reports
    // "domain is closed" once the app re-composes the registry.
    return host.workspaces.current()
  }

  // Per-project multi-stage requirements (.baton/stages.json): stages.js, docs/guides/STAGES.md.
  const stages = runtime.stages = createStages({
    runtime, trace, emit, knob, getRole, bindRole, projectAvailable, refreshProjects, quietRanges, internal: () => internalApi,
    settingsWorkspace, prepareProjectWrite, schedulePump,
  })
  const { pumpAssignments, pumpQueues, startStatus } = createQueue({
    runtime, config, trace, emit, commandKey, localSessionOrigin, refreshProjects, projectAvailable, knob,
    autoAssignTarget, getRole, bindRole, applyRolePolicy, applyRoleSkills, createAgent, discardAgent, prepareWorktree: worktrees.prepare, stageStart: stages.startPayload,
    stageFirst: stages.startStage,
  })
  const { wakePending, reconcileStalledIssues, reconcileStalledTasks } = createLiveness({
    agentRuntime: host.agentRuntime, runtime, config, trace, emit, commandKey, isLocalOrigin, refreshProjects, projectAvailable, knob, reuseAgent, applyRolePolicy, applyRoleSkills, quietRanges, beforeRecovery: stages.beforeRecovery,
  })
  const { wake } = createWake({
    agentRuntime: host.agentRuntime, runtime, config, retirement, refreshProjects, projectAvailable, isLocalOrigin,
    roleOf, getRole, applyRolePolicy, applyRoleSkills, wakePending, reuseAgent, createAgent,
  })

  const { setupIngress } = createIngressHttp({ http: host.http, runtime, config, trace, emit })
  const notify = runtime.notify = createNotify({ runtime, config, trace })
  const autoReview = runtime.autoReview = createAutoReview({ agentRuntime: host.agentRuntime, models: host.models, runtime, trace, emit, knob, getRole, bindRole, agentOptionsFor })
  const ciLink = runtime.ciLink = createCiLink({ runtime, trace, emit }) // external.received → issue.linked / issue.ci
  const mrLink = runtime.mrLink = createMrLink({
    runtime, trace, emit, knob, getRole, bindRole, reviewerModel: autoReview.reviewerModel,
    ignoreAuthors: Array.isArray(config.ingress?.github?.ignoreAuthors) ? config.ingress.github.ignoreAuthors : [],
  }) // external.received → issue.commented / issue.mr_review_requested
  const mrWatch = runtime.mrWatch = createMrWatch({ runtime, config, trace, emit, knob, exec: testBackend?.cliExec })

  pumpLoop = createDispatchLoop({
    runtime, config, trace, quietRanges, loadRules, knob, projectAvailable, isLocalOrigin, refreshProjects,
    stages, retirement, worktrees, wake, notify, autoReview, ciLink, mrLink,
    pumpAssignments, pumpQueues, reconcileStalledIssues, reconcileStalledTasks, emit,
  })

  const queries = createQueries({
    agentRuntime: host.agentRuntime, teams: host.teams, runtime, refreshProjects, listRegistryWorkspaces, describeWorkspace, roleOf, startStatus,
    stagesForWorkspace: stages.stagesForWorkspace, stagesInfoForWorkspace: stages.stagesInfoForWorkspace,
    worktreeModeForWorkspace: path => knob({ workspacePath: path }, 'worktreeMode'),
  })
  const settingsApi = createSettingsApi({
    agentRuntime: host.agentRuntime, runtime, config, trace, schedulePump, pumpNow: () => api.pumpNow(),
    refreshProjects, refreshProjectSettings, settingsWorkspace, projectDirectoryExists, prepareProjectWrite,
    listRoles, workspaceOptions: () => queries.workspaceOptions(),
  })
  const { GLOBAL_SETTINGS_KEY, autoAssignValue, applyGlobalSettings, restartSweep } = settingsApi

  /**
   * Host agent preset ids, for validating `baton_task_dispatch({ preset })`.
   * `null` means the roster is unavailable — the host exposes no
   * `agentPresets.list()` (headless, cropped) or the call failed — and the
   * dispatch then keeps its old behaviour: a failed capability probe must never
   * become a new failure.
   */
  async function hostPresetIds() {
    const list = await host.agentRuntime.presets()
    if (!Array.isArray(list)) return null
    return list.map(item => item?.id).filter(id => typeof id === 'string' && id !== '')
  }

  const commands = createCommands({
    runtime, config, emit, commandKey, getRole, listRoles, listPresets: hostPresetIds, bindRole,
    resolveWorkspace, describeWorkspace, internal: () => internalApi, knob, stageGate: stages,
  })

  /** Tool names the bot's sessions can see: global view plus the wake preset scope. */
  function botToolNames() {
    return host.toolPolicy.catalogNames(typeof config.wakePreset === 'string' && config.wakePreset !== '' ? config.wakePreset : undefined)
  }

  const api = {
    emit,
    /** Tool names a role may put in its allow/deny list (live host registry). */
    async tools() {
      return botToolNames()
    },
    /** MCP server names a bot may be limited to (mcpManager + mcp__ tool namespaces). */
    async mcpServers() {
      const names = new Set(host.toolPolicy.mcpServers())
      try {
        for (const tool of await botToolNames()) {
          const server = mcpServerOfTool(tool, [...names])
          if (server !== null) names.add(server)
        }
      } catch (error) {
        trace(`mcpServers:preset scope failed ${error?.message ?? error}`)
      }
      return [...names].sort()
    },
    /**
     * Skills a bot may be limited to, as the panel lists them. Presets own
     * local skill discovery on 0.3, so read through a retained wake-preset
     * scope when the host offers one; on 0.2 the global layer is enough.
     */
    async skills() {
      const cwds = new Set()
      // config.cwd is optional (a profile may omit it); the workbench then
      // works in the host's own cwd. Without this fallback the catalog was
      // empty on boot because runtime.projects is only filled once issues load.
      const configuredCwd = typeof config.cwd === 'string' && config.cwd !== '' ? config.cwd : process.cwd()
      if (configuredCwd !== '') cwds.add(configuredCwd)
      for (const cwd of runtime.projects?.keys?.() ?? []) if (typeof cwd === 'string' && cwd !== '') cwds.add(cwd)
      return host.toolPolicy.skillCatalog([...cwds], typeof config.wakePreset === 'string' && config.wakePreset !== '' ? config.wakePreset : undefined)
    },
    /** Provider/model catalog for the role's model picker; [] when llm is absent. */
    async models() {
      if (!host.models.available()) return []
      const rows = []
      for (const provider of host.models.providers()) {
        for (const model of await host.models.list(provider.id)) {
          rows.push({ provider: provider.id, model: model.id, name: model.name })
        }
      }
      return rows
    },
    listRoles,
    saveRole,
    deleteRole,
    bindRole,
    applyRolePolicy,
    applyRoleSkills,
    roleOf,
    /**
     * Drain: keep pumping until no pump is in flight and writes are flushed.
     * `promote: false` forbids this drain from claiming/starting/reviving work:
     * a comment must stay a comment, never a hidden `issue.started`.
     */
    pumpNow: options => pumpLoop.pumpNow(options),
    config,
    getStore: () => runtime.store,
    getIssue(id) {
      refreshProjects()
      return runtime.store?.get('issues', id)?.issue
    },
    settings: settingsApi.settings,
    saveSettings: settingsApi.saveSettings,
    worktreeStatus: issueId => worktrees.status(issueId),
    worktreeAction: (issueId, action) => worktrees.action(issueId, action),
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
    pumpLoop?.cancelWaiters?.()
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
        await pumpLoop?.whenIdle?.()
        if (runtime.pumpPromise !== undefined) await Promise.allSettled([runtime.pumpPromise])
        if (runtime.store && !await runtime.store.flush()) throw new Error(`cannot flush before project owner release: ${runtime.store.lastWriteError}`)
        releaseRolePolicies()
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
        runtime.domainOwner = acquireDomainOwner(config.domainLockPath ?? defaultDomainLockPath())
        runtime.store = await openStore(host.storage)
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
      runtime.bus = new Bus(runtime.store, { maxDepth: config.maxDepth, owner: `workbench-${process.pid}-${randomUUID()}` })
      runtime.bus.repair()
      if (!await runtime.store.flush()) throw new Error(`cannot persist event log repair: ${runtime.store.lastWriteError}`)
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
      host.agentRuntime.onDisposed((agent) => {
        if (runtime.ownedAgents.get(agent?.id) === agent) runtime.ownedAgents.delete(agent.id)
        if (runtime.roleApplies.get(agent?.id)?.agent === agent) runtime.roleApplies.delete(agent.id)
        retirement.untrack(agent?.id)
      })
      host.agentRuntime.onCreated((agent) => {
        const sessionId = agent?.id
        if (typeof sessionId !== 'string') return
        try {
          applyRolePolicy(sessionId)
        } catch (error) {
          trace(`role hook failed ${String(error?.message ?? error)}`)
        }
        // Skill hides are async (discovery reads providers); the wake path
        // awaits this again before the model step, so this only shortens the
        // window for sessions opened and woken by something outside Baton.
        void applyRoleSkills(sessionId)
      })
      // Reapply persisted bindings to sessions that were already alive when the
      // plugin loaded (hot reload / disable then re-enable). The old instance
      // released its in-memory effects on unload, so restore them here.
      for (const agent of host.agentRuntime.list()) {
        const sessionId = agent?.id
        if (typeof sessionId !== 'string' || roleOf(sessionId) === null) continue
        const policy = applyRolePolicy(sessionId)
        if (policy === 'failed') trace(`role boot reapply failed ${sessionId}`)
        void applyRoleSkills(sessionId)
      }
      setupIngress()
      trace('boot:ingress')
      const definitions = buildTools(api)
      runtime.status.tools = registerTools(host.toolPolicy, api, definitions)
      createMcpHttp({ http: host.http, runtime, config, trace, definitions, version: PACKAGE_VERSION }).setupMcp()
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
      host.logger.error(`workbench: cannot open its store: ${runtime.status.bootError}`)
      stop()
      try { await finish() } catch (cleanupError) {
        runtime.status.cleanupError = String(cleanupError?.message ?? cleanupError)
        host.logger.error(`workbench: cleanup failed: ${runtime.status.cleanupError}`)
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
