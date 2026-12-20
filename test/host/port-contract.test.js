import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryHost } from '../../src/host/host-memory.js'
import { createDshHost } from '../../src/host/host-dsh.js'

// The shared semantic contract of the host ports (docs/contributing/ARCHITECTURE.md §2).
// Each case runs twice: against host-memory.js (a pure port implementation)
// and against host-dsh.js over a fake DSH context. Adding a port method or
// changing its promise means adding/changing a case here first.

/** The DSH service shape the adapter consumes, minus everything irrelevant. */
function createContractDshContext({ systemPrompt = true, full = false } = {}) {
  const agents = new Map()
  const eventsBySession = new Map()
  const sessionsById = new Map()
  const routes = []
  const createdListeners = []
  const disposedListeners = []
  const definitions = []
  const registry = { list: () => [], async create(path) { throw new Error(`cannot create workspace ${path}`) } }
  const baseSkills = [{ name: 'base-skill', description: 'Base skill' }]
  const scopedSkills = [{ name: 'scoped-skill', description: 'Scoped skill' }]
  const skillService = full ? {
    list: async ({ scope }) => typeof scope === 'string' ? [...baseSkills, ...scopedSkills] : baseSkills,
    register: () => () => {},
  } : undefined
  const webServer = full ? { register(route) { routes.push(route); return () => {} } } : undefined

  function makeRaw(sessionId, meta = {}, agentOptions = {}) {
    const sections = new Map()
    const raw = {
      id: sessionId,
      status: 'idle',
      options: agentOptions,
      session: { id: sessionId, header: { cwd: meta.cwd, agentPreset: meta.agentPreset } },
      inbox: { nextTurn: [], nextStep: [] },
      model: { current: () => null },
      systemPromptSections: sections,
      ctx: {
        tools: { restrict: () => () => {} },
        get(name) {
          if (name === 'skills' && skillService !== undefined) return skillService
          if (name !== 'systemPrompt' || !systemPrompt) return undefined
          return {
            section(section) {
              if (sections.has(section.name)) throw new Error(`prompt section "${section.name}" already registered in this scope`)
              sections.set(section.name, section)
              return () => { if (sections.get(section.name) === section) sections.delete(section.name) }
            },
          }
        },
      },
      followup(message) { raw.inbox.nextTurn.push(message); raw.status = 'running' },
      steer(message) { raw.inbox.nextStep.push(message); raw.status = 'running' },
      whenIdle() {
        const spliced = [...raw.inbox.nextTurn, ...raw.inbox.nextStep]
        raw.inbox.nextTurn = []
        raw.inbox.nextStep = []
        const events = eventsBySession.get(sessionId) ?? []
        for (const message of spliced) {
          events.push({ type: 'agent/inbox/spliced', data: { inserted: [{ id: message.id, content: message.content }] } })
        }
        eventsBySession.set(sessionId, events)
        raw.status = 'idle'
        return Promise.resolve()
      },
    }
    eventsBySession.set(sessionId, agentOptions?.provider && agentOptions?.model
      ? [{ type: 'model/selection', data: { provider: agentOptions.provider, model: agentOptions.model } }]
      : [])
    return raw
  }

  const rawHandle = raw => ({
    agent: raw,
    dispose: async () => {
      if (agents.get(raw.id) !== raw) return
      agents.delete(raw.id)
      raw.status = 'ended'
      for (const listener of disposedListeners) listener({ agent: raw })
    },
  })

  const ctx = {
    storageDomain: { async open() { throw new Error('storage is not exercised by the contract') } },
    agents: {
      get: id => agents.get(id),
      list: () => [...agents.values()],
      async create({ sessionId, meta, agentOptions }) {
        const raw = makeRaw(sessionId, meta, agentOptions)
        sessionsById.set(sessionId, { id: sessionId, agentPreset: meta.agentPreset })
        agents.set(sessionId, raw)
        for (const listener of createdListeners) listener({ agent: raw })
        return rawHandle(raw)
      },
      async resume({ resumeSessionId, agentOptions, setup }) {
        const recorded = sessionsById.get(resumeSessionId)
        if (recorded === undefined) throw new Error(`cannot resume ${resumeSessionId}: session not found`)
        const raw = makeRaw(resumeSessionId, { cwd: '/project', agentPreset: recorded.agentPreset }, agentOptions)
        if (typeof setup === 'function') await setup(raw.ctx)
        agents.set(resumeSessionId, raw)
        return rawHandle(raw)
      },
    },
    sessions: { flush: async () => true },
    tools: {
      register: definition => { definitions.push(definition) },
      getAll: scope => full && typeof scope === 'string' ? [...definitions, { name: 'scoped_tool' }] : definitions,
    },
    effect: () => {}, provide: () => {}, set: () => {}, plugin: async () => ({}), inject: () => ({ dispose() {} }),
    get(name) {
      switch (name) {
        case 'agentDefaultModel': return { currentSelection: () => ({ provider: 'contract', model: 'contract-1' }) }
        case 'agentPresets': return {
          list: async () => [{ id: 'standard', name: 'Standard' }, { id: 'mini', name: 'Mini' }],
          mount: async (agentCtx, preset) => { agentCtx.mountedPreset = preset },
          select: async (raw, preset) => { raw.session.header.agentPreset = preset; sessionsById.set(raw.id, { id: raw.id, agentPreset: preset }) },
          ...(full ? {
            acquireScope: async preset => ({
              key: typeof preset === 'string' && preset !== '' ? `scope:${preset}` : undefined,
              [Symbol.asyncDispose]: async () => {},
            }),
          } : {}),
        }
        case 'sessionQuery': return {
          readSession: async id => ({ session: sessionsById.get(id) ?? { id, agentPreset: undefined }, events: eventsBySession.get(id) ?? [] }),
        }
        case 'llm': return full ? {
          listProviders: () => [{ id: 'provider-a', name: 'Provider A' }],
          listModels: async id => id === 'provider-a' ? [{ id: 'model-a', name: 'Model A' }] : [],
        } : undefined
        case 'webServer': return webServer
        case 'skills': return skillService
        case 'workspaceRegistry': return registry
        case 'systemPrompt': return systemPrompt ? { section: () => () => {} } : undefined
        default: return undefined
      }
    },
    on(name, callback) {
      if (name === 'agent/created') createdListeners.push(callback)
      if (name === 'agent/disposed') disposedListeners.push(callback)
    },
    logger: { warn: () => {}, error: () => {} },
  }
  /** Test-only probe: the live system prompt sections of one session. */
  ctx.systemPromptSections = id => [...(agents.get(id)?.systemPromptSections?.values() ?? [])].map(section => ({ ...section }))
  ctx.routes = routes
  return ctx
}

function contract(label, makeHost) {
  test(`${label}: create → get/list identity → info`, async () => {
    const { host } = await makeHost()
    const created = await host.agentRuntime.create({
      sessionId: 's1',
      meta: { cwd: '/project', agentPreset: 'standard' },
      agentOptions: { provider: 'p', model: 'm' },
    })
    assert.equal(created.agent.id, 's1')
    assert.equal(host.agentRuntime.get('s1'), created.agent, 'get must return the same port handle object')
    assert.ok(host.agentRuntime.list().includes(created.agent))
    assert.deepEqual(created.agent.info(), { preset: 'standard', cwd: '/project' })
    assert.equal(typeof created.agent.status(), 'string')
  })

  test(`${label}: followup is visible in pending → spliced by whenIdle → recordedMessage`, async () => {
    const { host } = await makeHost()
    const created = await host.agentRuntime.create({ sessionId: 's2', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    assert.deepEqual(created.agent.pending(), [])
    created.agent.followup({ id: 'm1', text: 'hello' })
    assert.equal(created.agent.status(), 'running')
    assert.deepEqual(created.agent.pending(), [{ id: 'm1', text: 'hello' }])
    await created.agent.whenIdle()
    assert.equal(created.agent.status(), 'idle')
    assert.deepEqual(created.agent.pending(), [])
    assert.deepEqual(await host.agentRuntime.recordedMessage('s2', 'm1'), { available: true, text: 'hello' })
    assert.deepEqual(await host.agentRuntime.recordedMessage('s2', 'never-sent'), { available: true, text: undefined })
    assert.equal(await host.agentRuntime.flush(created.agent), true)
  })

  test(`${label}: steer delivers an id+text message too`, async () => {
    const { host } = await makeHost()
    const created = await host.agentRuntime.create({ sessionId: 's3', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    created.agent.steer({ id: 'k1', text: 'keep going' })
    assert.deepEqual(created.agent.pending(), [{ id: 'k1', text: 'keep going' }])
    await created.agent.whenIdle()
    assert.deepEqual(await host.agentRuntime.recordedMessage('s3', 'k1'), { available: true, text: 'keep going' })
  })

  test(`${label}: dispose ends the session and fires the disposed listener`, async () => {
    const { host } = await makeHost()
    const disposed = []
    host.agentRuntime.onDisposed(handle => disposed.push(handle.id))
    const created = await host.agentRuntime.create({ sessionId: 's4', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    await created.dispose()
    assert.equal(host.agentRuntime.get('s4'), undefined)
    assert.ok(!host.agentRuntime.list().includes(created.agent))
    assert.deepEqual(disposed, ['s4'])
  })

  test(`${label}: resume restores a disposed session's preset and new model options`, async () => {
    const { host } = await makeHost()
    const created = await host.agentRuntime.create({ sessionId: 's-resume', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    await created.dispose()
    const resumed = await host.agentRuntime.resume({ sessionId: 's-resume', agentOptions: { provider: 'p2', model: 'm2' } })
    assert.equal(resumed.agent.id, 's-resume')
    assert.deepEqual(resumed.agent.info(), { preset: 'standard', cwd: '/project' })
    assert.deepEqual(resumed.agent.creationModel(), { provider: 'p2', model: 'm2' })
    assert.equal(host.agentRuntime.get('s-resume'), resumed.agent)
    await resumed.dispose()
  })

  test(`${label}: defaultModel / presets / selectPreset / sessionModel`, async () => {
    const { host } = await makeHost()
    assert.deepEqual(host.agentRuntime.defaultModel(), { provider: 'contract', model: 'contract-1' })
    const presets = await host.agentRuntime.presets()
    assert.ok(Array.isArray(presets) && presets.some(preset => preset.id === 'mini'))
    const created = await host.agentRuntime.create({ sessionId: 's5', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    await host.agentRuntime.selectPreset(created.agent, 'mini')
    assert.equal(created.agent.info().preset, 'mini')
    assert.deepEqual(await host.agentRuntime.sessionModel('s5'), { provider: 'p', model: 'm' })
    assert.deepEqual(await host.agentRuntime.withPresetScope('standard', async () => 'ran'), 'ran')
  })

  test(`${label}: toolPolicy registers, lists, derives MCP servers, and degrades on skills`, async () => {
    const { host } = await makeHost()
    host.toolPolicy.register({ name: 'contract_tool', description: '', parameters: {}, execute() {} })
    assert.ok(host.toolPolicy.names().includes('contract_tool'))
    assert.ok((await host.toolPolicy.catalogNames(undefined)).includes('contract_tool'))
    assert.ok(Array.isArray(host.toolPolicy.mcpServers()))
    assert.deepEqual(await host.toolPolicy.skillCatalog(['/project'], undefined), [])
    const created = await host.agentRuntime.create({ sessionId: 's6', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    assert.equal(await created.agent.listSkills('/project'), null, 'no skills capability = null, never an empty catalog')
    assert.equal(created.agent.skillsAvailable(), false)
  })

  test(`${label}: optional directories degrade to well-formed empties`, async () => {
    const { host } = await makeHost()
    assert.ok(host.workspaces.current() === undefined || typeof host.workspaces.current().list === 'function')
    assert.ok(Array.isArray(host.sessions.live()))
    assert.ok(Array.isArray(await host.sessions.stored()))
    assert.equal(typeof host.teams.isEnabled({ id: 'x' }), 'undefined')
    assert.equal(host.models.available(), false)
    assert.deepEqual(host.models.providers(), [])
    assert.equal(host.http.available(), false)
    assert.equal(host.http.register({ kind: 'exact', path: '/x', auth: 'anonymous', handler: () => {} }), false)
    assert.equal(typeof host.storage.open, 'function')
  })

  test(`${label}: agent-scoped system prompt sections register per agent and dispose`, async () => {
    const { host, sectionsOf } = await makeHost()
    assert.equal(host.agentRuntime.supportsScopedSystemPrompt(), true)
    const first = await host.agentRuntime.create({ sessionId: 'p1', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    const second = await host.agentRuntime.create({ sessionId: 'p2', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    assert.equal(first.agent.systemPromptAvailable(), true)
    assert.equal(second.agent.systemPromptAvailable(), true)
    assert.deepEqual(sectionsOf('p1'), [])
    const dispose = first.agent.applySystemPromptSection('workbench:bot-role', 'You are the bot.')
    assert.deepEqual(sectionsOf('p1').map(section => ({ name: section.name, order: section.order, text: section.text })), [
      { name: 'workbench:bot-role', order: 450, text: 'You are the bot.' },
    ])
    assert.deepEqual(sectionsOf('p2'), [], 'another session must not see the section')
    assert.throws(() => first.agent.applySystemPromptSection('workbench:bot-role', 'duplicate'), /already registered/)
    dispose()
    assert.deepEqual(sectionsOf('p1'), [], 'dispose releases the section')
    const again = first.agent.applySystemPromptSection('workbench:bot-role', 'Second.')
    assert.equal(sectionsOf('p1')[0].text, 'Second.')
    again()
    assert.deepEqual(sectionsOf('p1'), [])
  })
}

contract('host-memory', async (options = {}) => {
  const webServer = options.full ? { routes: [], register(route) { this.routes.push(route); return () => {} } } : undefined
  const host = createMemoryHost({
    defaultModel: { provider: 'contract', model: 'contract-1' },
    ...(options.full ? {
      models: [{ id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }] }],
      skills: [{ name: 'base-skill', description: 'Base skill' }],
      presetSkills: [{ name: 'scoped-skill', description: 'Scoped skill' }],
      presetTools: ['scoped_tool'],
      webServer,
    } : {}),
  })
  return { host, routes: webServer?.routes, sectionsOf: id => host.systemPromptSections(id) }
})
contract('host-dsh adapter', async (options = {}) => {
  const ctx = createContractDshContext(options.full ? { full: true } : {})
  return { host: createDshHost(ctx), routes: ctx.routes, sectionsOf: id => ctx.systemPromptSections(id) }
})

for (const [label, makeHost] of [
  ['host-memory', async options => {
    const webServer = { routes: [], register(route) { this.routes.push(route); return () => {} } }
    const host = createMemoryHost({
      defaultModel: { provider: 'contract', model: 'contract-1' },
      models: [{ id: 'provider-a', name: 'Provider A', models: [{ id: 'model-a', name: 'Model A' }] }],
      skills: [{ name: 'base-skill', description: 'Base skill' }],
      presetSkills: [{ name: 'scoped-skill', description: 'Scoped skill' }],
      presetTools: ['scoped_tool'],
      webServer,
    })
    return { host, routes: webServer.routes }
  }],
  ['host-dsh adapter', async () => {
    const ctx = createContractDshContext({ full: true })
    return { host: createDshHost(ctx), routes: ctx.routes }
  }],
]) {
  test(`${label}: model catalog, preset-scoped skills/tools and http.register`, async () => {
    const { host, routes } = await makeHost()
    assert.equal(host.models.available(), true)
    assert.deepEqual(host.models.providers().map(provider => provider.id), ['provider-a'])
    assert.deepEqual(await host.models.list('provider-a'), [{ id: 'model-a', name: 'Model A' }])
    assert.equal(host.http.available(), true)
    const route = { path: '/contract', auth: 'anonymous', handler() {} }
    assert.equal(host.http.register(route), true)
    assert.equal(routes.length, 1)
    assert.equal(routes[0], route)
    host.toolPolicy.register({ name: 'global_tool', description: '', parameters: {}, execute() {} })
    assert.deepEqual(await host.toolPolicy.catalogNames(undefined), ['global_tool'])
    assert.deepEqual(await host.toolPolicy.catalogNames('standard'), ['global_tool', 'scoped_tool'])
    assert.deepEqual((await host.toolPolicy.skillCatalog(['/project'], 'standard')).map(skill => skill.name), ['base-skill', 'scoped-skill'])
    const created = await host.agentRuntime.create({ sessionId: 's-full', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })
    assert.equal(created.agent.skillsAvailable(), true)
    assert.ok((await created.agent.listSkills('/project')).map(skill => skill.name).includes('base-skill'))
    const dispose = created.agent.hideSkill({ name: 'base-skill', description: '', content: '', invocation: {} })
    dispose()
  })
}

test('both hosts: a missing systemPrompt capability degrades to unavailable', async () => {
  const memory = createMemoryHost({ defaultModel: { provider: 'contract', model: 'contract-1' }, systemPrompt: false })
  assert.equal(memory.agentRuntime.supportsScopedSystemPrompt(), false)
  const memoryAgent = (await memory.agentRuntime.create({ sessionId: 'q1', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })).agent
  assert.equal(memoryAgent.systemPromptAvailable(), false)
  assert.throws(() => memoryAgent.applySystemPromptSection('workbench:bot-role', 'x'), /unavailable/)

  const dsh = createDshHost(createContractDshContext({ systemPrompt: false }))
  assert.equal(dsh.agentRuntime.supportsScopedSystemPrompt(), false)
  const dshAgent = (await dsh.agentRuntime.create({ sessionId: 'q2', meta: { cwd: '/project', agentPreset: 'standard' }, agentOptions: { provider: 'p', model: 'm' } })).agent
  assert.equal(dshAgent.systemPromptAvailable(), false)
  assert.throws(() => dshAgent.applySystemPromptSection('workbench:bot-role', 'x'), /unavailable/)
})
