/**
 * A pure in-memory implementation of the host ports.
 *
 * It exists to prove the ports are implementation-neutral: `port-contract.test.js`
 * runs the same semantic suite against this host and against `host-dsh.js`
 * (over a fake DSH context). It imports no DSH service and no workbench core
 * module; everything here follows docs/contributing/ARCHITECTURE.md §2 only.
 */
import { mcpServerNames } from '../tools/tool-catalog.js'

export function createMemoryHost(options = {}) {
  const defaultModel = options.defaultModel ?? { provider: 'memory', model: 'memory-1' }
  const presetsList = options.presets ?? [
    { id: 'standard', name: 'Standard' },
    { id: 'mini', name: 'Mini' },
  ]
  const live = new Map() // sessionId → state (currently alive)
  const stored = new Map() // sessionId → persisted state
  const definitions = new Map()
  const createdListeners = []
  const disposedListeners = []
  let registry = options.workspaces
  let webServer = options.webServer
  let providers = options.models // undefined = no model catalog
  // Whether the fake host exposes agent-scoped system prompt sections.
  const systemPromptEnabled = options.systemPrompt !== false
  const ROLE_PROMPT_SECTION_ORDER = 450

  function textOf(message) {
    return typeof message.text === 'string' ? message.text : ''
  }

  function splice(state) {
    for (const message of state.pending.splice(0)) {
      state.events.push({
        type: 'agent/inbox/spliced',
        data: { inserted: [{ id: message.id, content: [{ type: 'text', text: message.text }] }] },
      })
    }
    state.status = 'idle'
  }

  function stateOf(sessionId, { preset = null, cwd = options.cwd ?? '/memory', agentOptions = defaultModel } = {}) {
    return {
      id: sessionId,
      preset,
      cwd,
      status: 'idle',
      pending: [],
      events: agentOptions?.provider && agentOptions?.model
        ? [{ type: 'model/selection', data: { provider: agentOptions.provider, model: agentOptions.model } }]
        : [],
      selection: agentOptions?.provider && agentOptions?.model ? { ...agentOptions } : null,
      options: agentOptions ?? null,
      restrictions: [],
      skillStubs: new Set(),
      sections: new Map(),
      handle: undefined,
    }
  }

  function handleOf(state) {
    if (state.handle !== undefined) return state.handle
    const handle = {
      id: state.id,
      status: () => state.status,
      whenIdle: () => { splice(state); return Promise.resolve() },
      pending: () => state.pending.map(message => ({ id: message.id, text: message.text })),
      followup: message => {
        state.pending.push({ id: message.id, text: textOf(message) })
        state.status = 'running'
      },
      steer: message => {
        state.pending.push({ id: message.id, text: textOf(message) })
        state.status = 'running'
      },
      restrictTools: filter => {
        state.restrictions.push(filter)
        return () => {
          const index = state.restrictions.indexOf(filter)
          if (index !== -1) state.restrictions.splice(index, 1)
        }
      },
      cwd: () => state.cwd,
      info: () => ({ preset: state.preset, cwd: state.cwd }),
      model: () => state.selection === null ? null : { ...state.selection },
      creationModel: () => state.options?.provider && state.options?.model
        ? { provider: state.options.provider, model: state.options.model } : null,
      skillsAvailable: () => Array.isArray(options.skills),
      listSkills: async () => (Array.isArray(options.skills) ? options.skills.map(skill => ({ ...skill })) : null),
      hideSkill: stub => {
        state.skillStubs.add(stub.name)
        return () => { state.skillStubs.delete(stub.name) }
      },
      systemPromptAvailable: () => systemPromptEnabled,
      applySystemPromptSection: (name, text) => {
        if (!systemPromptEnabled) throw new Error('agent-scoped systemPrompt service unavailable')
        if (typeof name !== 'string' || name === '') throw new Error('prompt section name is required')
        if (state.sections.has(name)) throw new Error(`prompt section "${name}" already registered in this scope`)
        const section = { name, order: ROLE_PROMPT_SECTION_ORDER, text: typeof text === 'string' ? text : String(text ?? '') }
        state.sections.set(name, section)
        let disposed = false
        return () => {
          if (disposed) return
          disposed = true
          if (state.sections.get(name) === section) state.sections.delete(name)
        }
      },
    }
    state.handle = handle
    return handle
  }

  function invoke(listeners, payload) {
    for (const listener of [...listeners]) listener(payload)
  }

  async function create({ sessionId, meta = {}, agentOptions }) {
    if (live.has(sessionId)) throw new Error(`session "${sessionId}" already exists`)
    const state = stateOf(sessionId, {
      preset: meta.agentPreset ?? null,
      cwd: meta.cwd ?? options.cwd ?? '/memory',
      agentOptions: agentOptions ?? defaultModel,
    })
    live.set(sessionId, state)
    stored.set(sessionId, state)
    const handle = handleOf(state)
    invoke(createdListeners, handle)
    return {
      agent: handle,
      dispose: async () => {
        if (!live.has(sessionId)) return
        live.delete(sessionId)
        state.sections.clear()
        state.status = 'ended'
        invoke(disposedListeners, handle)
      },
    }
  }

  const agentRuntime = {
    get: sessionId => { const state = live.get(sessionId); return state === undefined ? undefined : handleOf(state) },
    list: () => [...live.values()].map(handleOf),
    create,
    async resume({ sessionId, agentOptions }) {
      if (live.has(sessionId)) throw new Error(`session "${sessionId}" is still live`)
      const state = stored.get(sessionId)
      if (state === undefined) throw new Error(`cannot resume ${sessionId}: session not found`)
      if (agentOptions !== undefined) state.options = agentOptions
      state.status = 'idle'
      state.sections.clear()
      live.set(sessionId, state)
      const handle = handleOf(state)
      invoke(createdListeners, handle)
      return {
        agent: handle,
        dispose: async () => {
          if (!live.has(sessionId)) return
          live.delete(sessionId)
          state.sections.clear()
          state.status = 'ended'
          invoke(disposedListeners, handle)
        },
      }
    },
    async selectPreset(agent, preset) {
      const state = live.get(agent.id)
      if (state === undefined) throw new Error(`no live session ${agent.id}`)
      state.preset = preset
    },
    defaultModel: () => defaultModel ?? undefined,
    async sessionModel(sessionId) {
      const state = live.get(sessionId) ?? stored.get(sessionId)
      if (state === undefined) return null
      for (let index = state.events.length - 1; index >= 0; index -= 1) {
        const data = state.events[index].type === 'model/selection' ? state.events[index].data : undefined
        if (typeof data?.provider === 'string' && typeof data?.model === 'string') return { provider: data.provider, model: data.model }
      }
      return null
    },
    async recordedMessage(sessionId, messageId) {
      const state = live.get(sessionId) ?? stored.get(sessionId)
      if (state === undefined) return { available: true, text: undefined }
      for (const event of state.events) {
        if (event.type !== 'agent/inbox/spliced') continue
        for (const input of event.data?.inserted ?? []) {
          if (input.id === messageId) {
            return { available: true, text: (input.content ?? []).filter(block => block.type === 'text').map(block => block.text).join('') }
          }
        }
      }
      return { available: true, text: undefined }
    },
    async flush(agent) { return live.has(agent.id) },
    async presets() { return Array.isArray(presetsList) ? presetsList : null },
    async withPresetScope(preset, fn) { return fn(undefined) },
    onCreated(callback) { createdListeners.push(callback) },
    onDisposed(callback) { disposedListeners.push(callback) },
    supportsScopedSystemPrompt: () => systemPromptEnabled,
  }

  const toolPolicy = {
    register(definition) { definitions.set(definition.name, definition) },
    names: () => [...definitions.keys()].sort(),
    mcpServers: () => mcpServerNames(options.mcpManager, { getAll: () => [...definitions.values()] }),
    async catalogNames(preset) {
      const names = new Set([...definitions.keys()])
      if (typeof preset === 'string' && preset !== '' && Array.isArray(options.presetTools)) {
        for (const name of options.presetTools) if (typeof name === 'string' && name !== '') names.add(name)
      }
      return [...names].sort()
    },
    async skillCatalog(cwds, preset) {
      if (!Array.isArray(options.skills)) return []
      const skills = [...options.skills]
      if (typeof preset === 'string' && preset !== '' && Array.isArray(options.presetSkills)) skills.push(...options.presetSkills)
      const byName = new Map()
      for (const skill of skills) if (typeof skill?.name === 'string' && skill.name !== '') byName.set(skill.name, { name: skill.name, description: skill.description ?? '' })
      return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
    },
  }

  const workspaces = {
    current: () => registry,
    onAvailable(callback) { if (registry !== undefined) callback() },
  }

  const sessions = {
    live: () => (options.liveSessions ?? []).map(session => ({ id: session.id, cwd: session.cwd })),
    stored: async () => (options.storedSessions ?? []).map(session => ({ id: session.id, cwd: session.cwd, createdAt: session.createdAt ?? 0 })),
  }

  const teams = {
    isEnabled: () => undefined,
    listTasks: () => undefined,
  }

  const models = {
    available: () => Array.isArray(providers),
    providers: () => (Array.isArray(providers) ? providers.map(provider => ({ ...provider })) : []),
    async list(providerId) {
      if (!Array.isArray(providers)) return []
      return (providers.find(provider => provider.id === providerId)?.models ?? []).map(model => ({ ...model }))
    },
  }

  const http = {
    available: () => webServer !== undefined,
    register(route) {
      if (webServer === undefined) return false
      webServer.register(route)
      return true
    },
  }

  const storage = options.storageDomain ?? {
    async open(spec) {
      const tables = new Map()
      for (const name of Object.keys(spec.tables ?? {})) tables.set(name, new Map())
      return {
        table(name) {
          const rows = tables.get(name)
          if (rows === undefined) throw new Error(`unknown table: ${name}`)
          return {
            get: key => rows.get(key),
            put: async (key, value) => { rows.set(key, value) },
            delete: async key => { rows.delete(key) },
            entries: () => rows.entries(),
            keys: () => rows.keys(),
          }
        },
        close: async () => {},
      }
    },
  }

  return {
    agentRuntime, toolPolicy, workspaces, sessions, teams, models, http, storage, logger: { warn: () => {}, error: () => {} },
    /** Test-only probe: the live system prompt sections of one session. */
    systemPromptSections(sessionId) {
      const state = live.get(sessionId)
      return state === undefined ? [] : [...state.sections.values()].map(section => ({ ...section }))
    },
  }
}
