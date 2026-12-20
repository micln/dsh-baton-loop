import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nodeTest from 'node:test'
import { apply, normalizeConfig } from '../../src/index.js'


/** In-memory domain table matching the host table API. */
function memoryTable() {
  const rows = new Map()
  return {
    rows,
    get: key => rows.get(key),
    put: (key, value) => { rows.set(key, value); return Promise.resolve() },
    delete: key => { const had = rows.delete(key); return Promise.resolve(had) },
    keys: () => rows.keys(),
    entries: () => rows.entries(),
    update: (key, fn) => { const next = fn(rows.get(key)); rows.set(key, next); return Promise.resolve(next) },
  }
}

/** Stand-in for `ctx.storageDomain`, keeping data across "restarts". */
export function memoryStorageDomain(backing = new Map()) {
  return {
    backing,
    async open(spec) {
      if (!backing.has(spec.name)) {
        const tables = new Map()
        for (const name of Object.keys(spec.tables)) tables.set(name, memoryTable())
        backing.set(spec.name, tables)
      }
      const tables = backing.get(spec.name)
      return { table: name => tables.get(name), close: () => Promise.resolve() }
    },
  }
}

/** One fake agent: records its wake messages and flips status like the real loop. */
export function fakeAgent(id, restrict, options = {}) {
  const agent = {
    id,
    status: 'idle',
    // `tools.restrict` is only legal on a scoped context, so the stub carries one.
    ctx: { tools: { restrict: filter => (restrict === undefined ? () => {} : restrict(filter)) } },
    received: [],
    session: { id, header: { cwd: currentFixture.root }, messages: [] },
    followup(message) {
      agent.received.push(message)
      agent.status = 'running'
      agent.session.messages.push(message)
      Promise.resolve().then(() => { agent.status = 'idle' })
    },
    whenIdle() {
      // `neverIdle` models a turn that keeps running: the pump must not wait for
      // it, or a tool call inside that turn deadlocks against the pump.
      return options.neverIdle === true ? new Promise(() => {}) : Promise.resolve()
    },
  }
  // Agent-scoped skill service for bot skill hiding (see bot-access.test.js).
  const scopedSkills = options.skillsService?.scoped?.(agent)
  if (scopedSkills !== undefined) agent.ctx.skills = scopedSkills
  // Agent-scoped system prompt service for bot prompts (see role-system-prompt.test.js).
  const scopedSystemPrompt = options.systemPromptService?.scoped?.(agent)
  if (scopedSystemPrompt !== undefined) agent.ctx.systemPrompt = scopedSystemPrompt
  return agent
}

/** A host context stub exposing exactly what index.js touches. */
export function fakeContext({ storage, agents = new Map(), createHook, workspaces, workspaceRegistry, hideCreated = false, neverIdle = false, resumable = new Set(), readSession, mountPreset, sessionFlush, resumeHook, webServer, restrictHook, skillsService, systemPromptService, mcpManager, toolDefinitions } = {}) {
  const tools = new Map()
  const restrictions = []
  const listeners = new Map()
  const created = new Set()
  const disposers = []
  // The host's handle is the only way to end its session: the agent leaves
  // `get()`/`list()`, `agent/disposed` fires, and the log on disk stays
  // resumable. A no-op dispose would leave a session "running" forever, which
  // is the panel contradiction being fixed.
  const handleOf = agent => ({
    agent,
    dispose: async () => {
      if (agents.get(agent.id) !== agent) return
      agents.delete(agent.id)
      resumable.add(agent.id)
      agent.status = 'ended'
      listeners.get('agent/disposed')?.({ agent })
    },
  })
  const ctx = {
    storageDomain: storage,
    agents: {
      // `hideCreated` reproduces the real host: a session made by `create()` is
      // not reachable through `get()`, and `resume()` refuses it because a live
      // write handle already owns it. Sessions that were already live stay visible.
      get: id => ((hideCreated && created.has(id)) || resumable.has(id) ? undefined : agents.get(id)),
      async resume({ resumeSessionId, setup, agentOptions }) {
        resumeHook?.({ resumeSessionId, agentOptions })
        // A persisted session that is not running: resumable, invisible to
        // get()/list(). Checked first: the host released the write handle, so the
        // "already owned" guard below no longer applies.
        if (resumable.has(resumeSessionId)) {
          resumable.delete(resumeSessionId)
          const revived = fakeAgent(resumeSessionId, filter => {
            restrictions.push(filter)
            restrictHook?.(filter, resumeSessionId)
            return () => {}
          }, { skillsService, systemPromptService })
          await setup?.(revived.ctx, revived)
          agents.set(resumeSessionId, revived)
          return handleOf(revived)
        }
        if (hideCreated && created.has(resumeSessionId)) throw new Error(`session "${resumeSessionId}" is already owned by an active write handle`)
        const agent = agents.get(resumeSessionId)
        if (agent === undefined) throw new Error(`cannot resume ${resumeSessionId}: session not found`)
        return handleOf(agent)
      },
      async create(options) {
        if (typeof createHook === 'function') createHook(options)
        created.add(options.sessionId)
        const agent = fakeAgent(options.sessionId, filter => {
          restrictions.push(filter)
          restrictHook?.(filter, options.sessionId)
          return () => {}
        }, { neverIdle, skillsService, systemPromptService })
        agents.set(options.sessionId, agent)
        return handleOf(agent)
      },
      list: () => [...agents.values()],
    },
    sessions: { flush: sessionFlush ?? (() => Promise.resolve(true)) },
    tools: {
      register: definition => { tools.set(definition.name, definition) },
      // DSH 0.3's registry read (the 0.2 `definitions()` spelling is gone).
      getAll: () => (Array.isArray(toolDefinitions) ? toolDefinitions : [...tools.values()])
        .map(definition => typeof definition === 'string' ? { name: definition } : definition),
      restrict: filter => {
        restrictions.push(filter)
        return () => {}
      },
    },
    effect: fn => { disposers.push(fn()) },
    provide: () => {},
    set: () => {},
    plugin: async () => ({ dispose: async () => {} }),
    // Optional host services: the model selector resolves a default so a fresh
    // session gets provider/model; the web surfaces stay absent like headless.
    get: name => {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test', model: 'test-1' }) }
      if (name === 'agentPresets') {
        // One knob drives both mounting paths: `select` while a fresh session is
        // still blank, `mount` when a persisted one is resumed.
        const mountPresetComposition = mountPreset ?? (async () => {})
        return { mount: mountPresetComposition, select: mountPresetComposition, list: async () => [{ id: 'standard', name: 'Standard' }, { id: 'mini', name: 'Mini' }] }
      }
      if (name === 'webServer') return webServer
      if (name === 'skills') return skillsService
      if (name === 'systemPrompt') return systemPromptService
      if (name === 'mcpManager') return mcpManager
      if (name === 'sessionQuery') return { readSession: readSession ?? (async id => ({ session: { id, agentPreset: 'standard' }, events: [] })) }
      if (name === 'workspaceRegistry') {
        if (workspaceRegistry !== undefined) return workspaceRegistry
        if (workspaces !== undefined) return { list: () => workspaces }
      }
      return undefined
    },
    on: (name, handler) => { listeners.set(name, handler) },
    // `ctx.inject` is how the plugin waits for services that start after it; the
    // stub fires the callback immediately when every dependency already resolves.
    inject: (deps, callback) => {
      const missing = deps.filter(name => ctx.get(name) === undefined)
      if (missing.length !== 0) return { dispose: () => {} }
      callback({ ...ctx, workbenchScope: true })
      return { dispose: () => {} }
    },
    logger: { error: () => {}, info: () => {}, warn: () => {} },
  }
  return { ctx, tools, agents, restrictions, async dispose() {
    for (const dispose of disposers.splice(0).reverse()) await dispose?.()
  } }
}

/**
 * Stand-in for `ctx.workspaceRegistry`.
 *
 * `create(path)` resolves the workspace over that directory (idempotent, like the
 * host), and `attachSession()` records the membership the sidebar groups by.
 */
export function fakeWorkspaceRegistry(path = currentFixture.root) {
  const attached = []
  const detached = []
  const workspace = {
    path,
    title: 'wb',
    sessionIds: [],
    async attachSession(sessionId) {
      if (!workspace.sessionIds.includes(sessionId)) {
        workspace.sessionIds.push(sessionId)
        attached.push(sessionId)
      }
    },
    async detachSession(sessionId) {
      const index = workspace.sessionIds.indexOf(sessionId)
      if (index !== -1) {
        workspace.sessionIds.splice(index, 1)
        detached.push(sessionId)
      }
    },
  }
  return {
    attached,
    detached,
    workspace,
    registry: {
      list: () => [workspace],
      async create() { return workspace },
    },
  }
}

let currentFixture
export const fixture = () => currentFixture
export function test(name, fn) {
  return nodeTest(name, async t => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-plugin-test-')))
    mkdirSync(join(root, '.baton'))
    const fixture = { root, harnesses: [], gates: [] }
    currentFixture = fixture
    t.after(async () => {
      for (const gate of fixture.gates) gate.resolve()
      for (const harness of fixture.harnesses.reverse()) await harness.dispose()
      rmSync(root, { recursive: true, force: true })
      if (currentFixture === fixture) currentFixture = undefined
    })
    await fn(t)
  })
}

/** Boot the plugin and wait until its store is open. */
export async function boot(options = {}) {
  const fixture = currentFixture
  const harness = fakeContext({ ...options, storage: options.storage ?? memoryStorageDomain() })
  fixture.harnesses.push(harness)
  // Auto-assignment is on in production (unowned requirements are claimed by the
  // default role); tests that inspect the pool themselves opt out, and the
  // auto-assignment test turns it back on explicitly.
  // Tests drive the pump by hand: no heartbeat, no auto-assignment unless asked.
  const config = { autoAssignRole: null, reliveSweepMs: 0, cwd: fixture.root, ...(options.config ?? {}), domainLockPath: join(fixture.root, `domain-${fixture.harnesses.length}.lock`) }
  for (const path of [config.cwd, ...(options.workspaces ?? []).map(workspace => workspace.path)]) {
    mkdirSync(join(path, '.baton'), { recursive: true })
  }
  const api = apply(harness.ctx, normalizeConfig(config), { storageDomain: harness.ctx.storageDomain, exec: options.exec, cliExec: options.cliExec })
  for (let attempt = 0; attempt < 200 && api.runtime.status.ready !== true; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  assert.equal(api.runtime.status.ready, true, `plugin did not boot: ${api.runtime.status.bootError}`)
  assert.ok([...api.runtime.projects.values()].every(project => project.files && !project.error), `project setup failed: ${api.runtime.status.lastProjectError}`)
  return { ...harness, api: { ...api.api, emit: api.emit, runtime: api.runtime, config: api.config } }
}

/** Run one tool by name the way the tool runtime would. */
export async function callTool(tools, name, args, agent) {
  const definition = tools.get(name)
  assert.ok(definition !== undefined, `tool ${name} must be registered`)
  return definition.execute(args, { agent, signal: new AbortController().signal })
}

export function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  const gate = { promise, resolve }
  currentFixture.gates.push(gate)
  return gate
}

export function exclusiveStorage({ openGate, writeGate, badTable = false } = {}) {
  const base = memoryStorageDomain()
  let active = false
  let closed = 0
  let pauseWrites = false
  return {
    get active() { return active },
    get closed() { return closed },
    pauseWrites() { pauseWrites = true },
    async open(spec) {
      if (active) throw new Error('already open')
      active = true
      if (openGate) await openGate.promise
      const domain = await base.open(spec)
      return {
        table(name) {
          if (badTable) throw new Error('bad table')
          const table = domain.table(name)
          return { ...table, async put(key, value) {
            if (writeGate && pauseWrites) await writeGate.promise
            assert.equal(active, true, 'write must finish before close')
            return table.put(key, value)
          } }
        },
        async close() { active = false; closed += 1 },
      }
    },
  }
}

export const MAIN = 'session-main'
export const createdIds = []
