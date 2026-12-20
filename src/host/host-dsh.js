/**
 * DSH adapter: the only host-side module that knows Cordis / DSH service
 * shapes. `createDshHost(ctx, { trace })` builds the port objects the rest of
 * the workbench receives; core modules never see `ctx`, a DSH agent handle, an
 * inbox message shape or a DSH event name.
 *
 * Port contract, semantics and what a replacement harness must provide:
 * `docs/contributing/ARCHITECTURE.md`. The shape is pinned by `port-contract.test.js`.
 */
import { toolNames, mcpServerNames } from '../tools/tool-catalog.js'

/** Placement of the bot prompt section: after deployment persona prefix (0), before plan policy (500). */
const ROLE_PROMPT_SECTION_ORDER = 450

/** Text of an inbox message's content blocks (DSH's lossless content array). */
function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('')
}

/** Port-level wake message → DSH's inbox message shape. */
function toInbox(message) {
  return { id: message.id, role: 'user', content: [{ type: 'text', text: message.text }], source: { kind: 'user' } }
}

/** The latest model selection recorded in session events, or null. */
function modelFromEvents(events) {
  for (let index = (events?.length ?? 0) - 1; index >= 0; index -= 1) {
    const item = events[index]
    const data = item?.type === 'model/selection' ? item.data
      : item?.type === 'request/header' ? item.data?.header?.config
        : undefined
    if (typeof data?.provider === 'string' && typeof data?.model === 'string') return { provider: data.provider, model: data.model }
  }
  return null
}

/**
 * @param ctx - the Cordis/DSH plugin context (the composition root's only input).
 * @param options.trace - debug sink; never throws.
 * @returns the host ports: agentRuntime, toolPolicy, workspaces, sessions,
 *          teams, models, storage, http, logger.
 */
export function createDshHost(ctx, { trace = () => {} } = {}) {
  /** Optional services are read with `ctx.get()`; a missing one disables a feature. */
  const get = name => { try { return ctx.get(name) } catch { return undefined } }
  const logger = {
    warn: message => { try { ctx.logger?.warn?.(message) } catch { /* logging must never throw */ } },
    error: message => { try { ctx.logger?.error?.(message) } catch { /* logging must never throw */ } },
  }

  // ---- agent handles (port objects over opaque host agents) -----------------
  const rawByHandle = new WeakMap()
  const handleByRaw = new WeakMap()

  function cwdOf(raw) {
    try {
      const cwd = get('workingDirectory')?.get?.(raw?.session)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch { /* fall back to the header */ }
    const header = raw?.session?.header
    if (typeof header?.cwd === 'string' && header.cwd !== '') return header.cwd
    if (typeof raw?.session?.cwd === 'string' && raw.session.cwd !== '') return raw.session.cwd
    return undefined
  }

  function pendingOf(raw) {
    return [...(raw?.inbox?.nextTurn ?? []), ...(raw?.inbox?.nextStep ?? [])]
      .map(item => ({ id: item.id, text: textOfContent(item.content) }))
  }

  function handleOf(raw) {
    if (raw === undefined || raw === null) return undefined
    const cached = handleByRaw.get(raw)
    if (cached !== undefined) return cached
    const handle = {
      id: raw.id,
      status: () => raw.status ?? null,
      whenIdle: () => raw.whenIdle(),
      pending: () => pendingOf(raw),
      followup: message => raw.followup(toInbox(message)),
      restrictTools: filter => raw.ctx.tools.restrict(filter),
      cwd: () => cwdOf(raw),
      info: () => {
        const header = raw.session?.header ?? {}
        return { preset: header.agentPreset ?? null, cwd: header.cwd ?? null }
      },
      /** Live next-step model choice, or null. */
      model: () => {
        try {
          const live = raw.model?.current?.()
          if (typeof live?.provider === 'string' && typeof live?.model === 'string') return { provider: live.provider, model: live.model }
        } catch { /* unreadable model state falls through */ }
        return null
      },
      /** Model from the session's creation options, or null. */
      creationModel: () => {
        const options = raw.options
        return typeof options?.provider === 'string' && typeof options?.model === 'string'
          ? { provider: options.provider, model: options.model } : null
      },
      /** Whether the session has the host services the skill policy needs. */
      skillsAvailable: () => {
        const service = get('skills')
        const scoped = typeof raw.ctx?.get === 'function' ? raw.ctx.get('skills') : raw.ctx?.skills
        return service !== undefined && typeof service.list === 'function' && typeof service.register === 'function'
          && scoped !== undefined && typeof scoped.register === 'function'
      },
      /** Skill catalog as this session's scope sees it; null when unavailable. */
      listSkills: cwd => {
        const service = get('skills')
        if (service === undefined || typeof service.list !== 'function') return Promise.resolve(null)
        return service.list({ cwd, scope: raw })
      },
      /** Register one shadow stub in the agent's scope; returns its disposer. */
      hideSkill: stub => {
        const scoped = typeof raw.ctx?.get === 'function' ? raw.ctx.get('skills') : raw.ctx?.skills
        if (scoped === undefined || typeof scoped.register !== 'function') throw new Error('agent-scoped skills service unavailable')
        return scoped.register(stub)
      },
      /** Whether this session's own scope exposes the system prompt service. */
      systemPromptAvailable: () => {
        const scoped = typeof raw.ctx?.get === 'function' ? raw.ctx.get('systemPrompt') : raw.ctx?.systemPrompt
        return typeof scoped?.section === 'function'
      },
      /**
       * Register one prompt section in the agent's scope; returns its disposer.
       * The name is unique to this plugin and replacing it requires disposing
       * the old section first (one layer rejects duplicate names).
       */
      applySystemPromptSection: (name, text) => {
        const scoped = typeof raw.ctx?.get === 'function' ? raw.ctx.get('systemPrompt') : raw.ctx?.systemPrompt
        if (scoped === undefined || typeof scoped.section !== 'function') throw new Error('agent-scoped systemPrompt service unavailable')
        if (typeof name !== 'string' || name === '') throw new Error('prompt section name is required')
        return scoped.section({
          name,
          order: ROLE_PROMPT_SECTION_ORDER,
          text: typeof text === 'string' ? text : String(text ?? ''),
        })
      },
    }
    handle.steer = message => {
      if (typeof raw.steer !== 'function') throw new Error('待处理消息无法唤醒：宿主缺少 steer，请人工处理')
      raw.steer(toInbox(message))
    }
    rawByHandle.set(handle, raw)
    handleByRaw.set(raw, handle)
    return handle
  }

  /** A session handle: the port agent plus the one way to end it. */
  function sessionHandle(rawHandle) {
    return { agent: handleOf(rawHandle.agent), dispose: () => rawHandle.dispose() }
  }

  // ---- agent runtime ---------------------------------------------------------
  const agentRuntime = {
    /** Live session handle, or undefined. */
    get(sessionId) {
      try { return handleOf(ctx.agents?.get?.(sessionId)) } catch (error) { trace(`host:agents.get ${error?.message ?? error}`); return undefined }
    },
    list() {
      try { return (ctx.agents?.list?.() ?? []).map(handleOf) } catch (error) { trace(`host:agents.list ${error?.message ?? error}`); return [] }
    },
    /** Create a session; returns `{ agent, dispose }` (dispose ends the session). */
    async create({ sessionId, meta, agentOptions }) {
      return sessionHandle(await ctx.agents.create({ sessionId, meta, agentOptions }))
    },
    /**
     * Resume a persisted session without stealing a live write handle. The
     * preset is discovered from the session itself and mounted in the setup
     * callback, which is the host-specific half of resuming.
     */
    async resume({ sessionId, agentOptions }) {
      const presets = get('agentPresets')
      const query = get('sessionQuery')
      if (typeof presets?.mount !== 'function' || typeof query?.readSession !== 'function') {
        throw new Error(`cannot resume ${sessionId}: agentPresets.mount or sessionQuery unavailable`)
      }
      const { session, events } = await query.readSession(sessionId)
      if (session?.id !== sessionId) throw new Error(`cannot resume ${sessionId}: session not found`)
      let preset = session.agentPreset
      for (const event of events ?? []) if (event.type === 'agent-preset/selected') preset = event.data.agentPreset
      if (typeof preset !== 'string' || preset === '') throw new Error(`cannot resume ${sessionId}: recorded preset missing`)
      const handle = await ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions,
        setup: async agentCtx => { await presets.mount(agentCtx, preset) },
      })
      return sessionHandle(handle)
    },
    /** Select the preset on a fresh session (mounts its tool composition). */
    async selectPreset(agent, preset) {
      const presets = get('agentPresets')
      if (presets === undefined || typeof presets.select !== 'function') throw new Error('cannot create session: agentPresets.select unavailable')
      await presets.select(rawByHandle.get(agent), preset)
    },
    /** Model a session this plugin opens gets from the harness default, or undefined. */
    defaultModel() {
      return get('agentDefaultModel')?.currentSelection?.()
    },
    /** Model selection recorded in a session's event log, or null. */
    async sessionModel(sessionId) {
      const query = get('sessionQuery')
      if (typeof query?.readSession !== 'function') return null
      const { events } = await query.readSession(sessionId)
      return modelFromEvents(events ?? [])
    },
    /**
     * Was `messageId` spliced into this session? Returns
     * `{ available, text }`: `available:false` = no way to read the log;
     * `text:undefined` = the id was never recorded.
     */
    async recordedMessage(sessionId, messageId) {
      const query = get('sessionQuery')
      if (typeof query?.readSession !== 'function') return { available: false, text: undefined }
      const { events } = await query.readSession(sessionId)
      for (const item of events ?? []) {
        if (item?.type !== 'agent/inbox/spliced') continue
        for (const input of item.data?.inserted ?? []) {
          if (input?.id === messageId) return { available: true, text: textOfContent(input.content) }
        }
      }
      return { available: true, text: undefined }
    },
    /** Persist the session's inbox; false = not persisted. */
    async flush(agent) {
      return ctx.sessions.flush(rawByHandle.get(agent)?.session)
    },
    /** Preset roster, or null when the host exposes none (or the call failed). */
    async presets() {
      const presets = get('agentPresets')
      if (presets === undefined || typeof presets.list !== 'function') return null
      try {
        const list = await presets.list()
        return Array.isArray(list) ? list : null
      } catch (error) {
        trace(`presets:list failed ${error?.message ?? error}`)
        return null
      }
    },
    /**
     * Run `fn(scopeKey)` with the retained wake-preset scope (DSH 0.3 mounts a
     * preset's local tools/skills inside it). Hosts without `acquireScope` just
     * call `fn(undefined)`.
     */
    async withPresetScope(preset, fn) {
      let handle
      try {
        const presets = get('agentPresets')
        if (typeof presets?.acquireScope === 'function') {
          handle = await presets.acquireScope(typeof preset === 'string' && preset !== '' ? preset : undefined)
        }
        return await fn(handle?.key)
      } finally {
        try { await handle?.[Symbol.asyncDispose]?.() } catch (error) { trace(`preset scope dispose failed ${error?.message ?? error}`) }
      }
    },
    /** Session lifecycle hooks for sessions opened by anything, not just us. */
    onCreated(callback) { ctx.on('agent/created', payload => { if (payload?.agent !== undefined) callback(handleOf(payload.agent)) }) },
    onDisposed(callback) { ctx.on('agent/disposed', payload => { if (payload?.agent !== undefined) callback(handleOf(payload.agent)) }) },
    /**
     * Whether the host exposes agent-scoped system prompt sections at all.
     * The wake path uses this to skip the legacy first-wake prompt prefix;
     * per-session availability is still `agent.systemPromptAvailable()`.
     */
    supportsScopedSystemPrompt() {
      return typeof get('systemPrompt')?.section === 'function'
    },
  }

  // ---- tool policy / catalogs -------------------------------------------------
  const toolPolicy = {
    register(definition) { ctx.tools.register(definition) },
    /** Global tool names (no preset scope). */
    names() { return toolNames(ctx.tools) },
    mcpServers() { return mcpServerNames(get('mcpManager'), ctx.tools) },
    /** Tool names a bot's sessions can see: global + wake-preset scope. */
    async catalogNames(preset) {
      const names = new Set(toolNames(ctx.tools))
      try {
        await agentRuntime.withPresetScope(preset, async scope => {
          if (scope === undefined || typeof ctx.tools?.getAll !== 'function') return
          for (const definition of ctx.tools.getAll(scope) ?? []) {
            if (typeof definition?.name === 'string' && definition.name !== '') names.add(definition.name)
          }
        })
      } catch (error) {
        trace(`tools:preset scope failed ${error?.message ?? error}`)
      }
      return [...names].sort()
    },
    /**
     * Skills a bot may be limited to, as the panel lists them: merged over
     * every known cwd, deduped by name, sorted.
     */
    async skillCatalog(cwds, preset) {
      const service = get('skills')
      if (service === undefined || typeof service.list !== 'function') return []
      const byName = new Map()
      try {
        await agentRuntime.withPresetScope(preset, async scope => {
          for (const cwd of cwds) {
            let list
            try {
              list = await service.list({ cwd, ...(scope === undefined ? {} : { scope }) })
            } catch (error) {
              trace(`skills:list failed ${error?.message ?? error}`)
              continue
            }
            for (const skill of Array.isArray(list) ? list : []) {
              const name = skill?.name
              if (typeof name !== 'string' || name === '' || byName.has(name)) continue
              byName.set(name, { name, description: typeof skill.description === 'string' ? skill.description : '' })
            }
          }
        })
      } catch (error) {
        trace(`skills:list failed ${error?.message ?? error}`)
      }
      return [...byName.values()].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    },
  }

  // ---- workspaces -------------------------------------------------------------
  let injectedRegistry
  const workspaces = {
    /** The live registry: `ctx.get` first, then the scope injected at boot. */
    current() {
      const direct = get('workspaceRegistry')
      if (direct !== undefined && typeof direct.list === 'function') return direct
      return injectedRegistry
    },
    /** Resolves the registry when it appears after this plugin; wraps ctx.inject/effect. */
    onAvailable(callback) {
      try {
        ctx.inject(['workspaceRegistry'], scope => {
          injectedRegistry = scope.workspaceRegistry
          scope.effect(() => () => { injectedRegistry = undefined })
          callback()
        })
      } catch (error) {
        trace(`workspaces:inject failed ${error?.message ?? error}`)
      }
    },
  }

  // ---- session store (for workspace membership) ------------------------------
  const sessions = {
    /** Live sessions as `{ id, cwd }` rows. */
    live() {
      try {
        const service = get('sessions')
        const list = typeof service?.list === 'function' ? service.list() : []
        return list.map(session => ({ id: session?.id ?? session?.header?.id, cwd: session?.header?.cwd }))
      } catch (error) {
        trace(`sessions:list failed ${error?.message ?? error}`)
        return []
      }
    },
    /** Persisted session headers `{ id, cwd, createdAt }`, newest metadata only. */
    async stored() {
      const persistence = get('sessionPersistence')
      if (typeof persistence?.list !== 'function') return []
      try {
        const snapshots = await persistence.list()
        return (snapshots ?? []).map(snapshot => ({
          id: snapshot?.header?.id, cwd: snapshot?.header?.cwd, createdAt: snapshot?.header?.createdAt ?? 0,
        }))
      } catch (error) {
        trace(`sessions:stored failed ${error?.message ?? error}`)
        return []
      }
    },
  }

  // ---- agent teams (optional board data) --------------------------------------
  const teams = {
    isEnabled(agent) {
      const service = get('agentTeams')
      if (service === undefined) return undefined
      return service.isEnabled(rawByHandle.get(agent))
    },
    /** Task rows of one lead session, or undefined when teams are unavailable. */
    listTasks(agent) {
      const service = get('agentTeams')
      if (service === undefined) return undefined
      return service.listTasks(rawByHandle.get(agent)).map(task => ({
        id: task.id,
        subject: task.subject,
        status: task.status,
        owner: task.ownerName ?? task.ownerId ?? null,
        ready: task.ready,
        blockedBy: task.blockedBy.length,
      }))
    },
  }

  // ---- model catalog -----------------------------------------------------------
  const models = {
    /** Whether the host exposes a model catalog at all. */
    available() {
      const llm = get('llm')
      return typeof llm?.listProviders === 'function' && typeof llm?.listModels === 'function'
    },
    /** Provider rows `{ id, name }`; [] when unavailable. */
    providers() {
      const llm = get('llm')
      if (typeof llm?.listProviders !== 'function') return []
      try { return [...llm.listProviders()] } catch (error) { trace(`llm:providers failed ${error?.message ?? error}`); return [] }
    },
    /** Model rows `{ id, name }` of one provider; [] on failure. */
    async list(providerId) {
      const llm = get('llm')
      if (typeof llm?.listModels !== 'function') return []
      try {
        const rows = await llm.listModels(providerId)
        return (Array.isArray(rows) ? rows : []).map(model => ({ id: model.id, name: model.name ?? model.id }))
      } catch (error) {
        trace(`llm:listModels ${providerId} failed ${error?.message ?? error}`)
        return []
      }
    },
  }

  // ---- HTTP ingress -------------------------------------------------------------
  const http = {
    /** Whether the host exposes a web server that can take routes. */
    available() { return get('webServer') !== undefined },
    /** Register a standard Node req/res route; returns false when no web server exists. */
    register(route) {
      const webServer = get('webServer')
      if (webServer === undefined) return false
      const dispose = webServer.register(route)
      try { ctx.effect(() => () => dispose()) } catch { /* effect is a lifecycle nicety */ }
      return true
    },
  }

  return {
    agentRuntime,
    toolPolicy,
    workspaces,
    sessions,
    teams,
    models,
    http,
    logger,
    /** The host storage-service port; `openStore` consumes its `open(spec)` method. */
    storage: ctx.storageDomain,
  }
}
