/**
 * Sessions this plugin opens or resumes: model selection, creation (with the
 * preset mounted and the Workspace attached), and resuming a persisted session
 * without stealing a live write handle.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'

/**
 * @param {object} deps
 * @param {object} deps.ctx plugin context (`agents`, `get`).
 * @param {object} deps.runtime plugin runtime (`ownedAgents`, `store`, `status`).
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {{track: Function}} deps.retirement session retirement tracker.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {{attach: Function}} deps.workspaceSync Workspace membership sync.
 */
export function createAgentSessions({ ctx, runtime, config, trace, retirement, knob, workspaceSync }) {
/**
 * Live session if possible, otherwise resume the persisted one.
 *
 * The handle this plugin created for a requirement is kept in `ownedAgents`:
 * resuming a session that a live write handle already owns fails with
 * `session "…" is already owned by an active write handle`, which silently
 * dead-lettered every `issue.started` wake and left the requirement claiming
 * a slot nobody was working on.
 */
async function reuseAgent(sessionId) {
  const live = ctx.agents.get(sessionId)
  if (live !== undefined) return live
  const owned = runtime.ownedAgents.get(sessionId)
  if (owned !== undefined) return owned
  const presets = ctx.get('agentPresets')
  const query = ctx.get('sessionQuery')
  if (typeof presets?.mount !== 'function' || typeof query?.readSession !== 'function') {
    throw new Error(`cannot resume ${sessionId}: agentPresets.mount or sessionQuery unavailable`)
  }
  const { session, events } = await query.readSession(sessionId)
  if (session?.id !== sessionId) throw new Error(`cannot resume ${sessionId}: session not found`)
  let preset = session.agentPreset
  for (const event of events) if (event.type === 'agent-preset/selected') preset = event.data.agentPreset
  if (typeof preset !== 'string' || preset === '') throw new Error(`cannot resume ${sessionId}: recorded preset missing`)
  let lastError
  for (let attempt = 0; attempt < config.factoryRetry.attempts; attempt += 1) {
    try {
      const handle = await ctx.agents.resume({
        resumeSessionId: sessionId,
        agentOptions: agentOptionsFor(),
        setup: async agentCtx => { await presets.mount(agentCtx, preset) },
      })
      runtime.ownedAgents.set(sessionId, handle.agent)
      retirement.track(sessionId, handle)
      return handle.agent
    } catch (error) {
      lastError = error
      if (!String(error?.message ?? '').includes('no agent factory registered')) throw error
      await new Promise(resolve => setTimeout(resolve, config.factoryRetry.delayMs))
    }
  }
  throw lastError ?? new Error(`cannot resume session ${sessionId}`)
}

/** A new session for one wake; the preset decides model, tools, prompt. */
/**
 * Model selection for a session this plugin opens: the harness default unless
 * `agentDefaults` overrides it. Without one the new session cannot run a turn
 * (`agent "…" has no provider/model`), so a missing selection is reported
 * rather than silently opening a dead session.
 */
function agentOptionsFor() {
  const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  const fromHarness = selection === undefined ? {} : { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort ?? undefined }
  const merged = { ...fromHarness, ...config.agentDefaults }
  return merged.provider === undefined || merged.model === undefined ? undefined : merged
}

async function createAgent(preset, issueId, sessionId = `session-wb-${randomUUID()}`) {
  const issue = issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
  // The project layer may pick a different preset than the global one.
  const agentPreset = preset ?? knob(issue, 'wakePreset') ?? config.wakePreset
  const fallbackCwd = config.cwd ?? issue?.cwd ?? process.cwd()
  // An explicit workspace wins: the session must start in the directory the
  // requirement belongs to, or the workspace refuses the attach.
  const explicit = typeof issue?.workspacePath === 'string' && issue.workspacePath !== '' ? issue.workspacePath : undefined
  let cwd = explicit ?? fallbackCwd
  if (explicit !== undefined && !existsSync(explicit)) {
    runtime.status.lastWorkspaceError = `missing workspace path: ${explicit}`
    trace(`workspace:missing ${explicit}; using ${fallbackCwd}`)
    cwd = fallbackCwd
  }
  let lastError
  for (let attempt = 0; attempt < config.factoryRetry.attempts; attempt += 1) {
    try {
      const agentOptions = agentOptionsFor()
      if (agentOptions === undefined) throw new Error('no provider/model: set agentDefaultModel or config.agentDefaults')
      const handle = await ctx.agents.create({
        sessionId,
        meta: { cwd, ...(typeof agentPreset === 'string' && agentPreset !== '' ? { agentPreset } : {}) },
        agentOptions,
      })
      runtime.ownedAgents.set(sessionId, handle.agent)
      retirement.track(sessionId, handle)
      // `create()` records the preset on the session header but does not mount
      // its composition, so a wake session reached the model with only the
      // globally mounted tools — no bash, no file write — and every agent
      // reported it could not do the work. Selecting the preset while the
      // session is still blank mounts it.
      await mountPreset(handle.agent, agentPreset)
      await workspaceSync.attach(sessionId, cwd)
      return handle.agent
    } catch (error) {
      lastError = error
      if (!String(error?.message ?? '').includes('no agent factory registered')) throw error
      await new Promise(resolve => setTimeout(resolve, config.factoryRetry.delayMs))
    }
  }
  throw lastError ?? new Error('cannot create a wake session')
}


/**
 * Mount the wake session's preset composition.
 *
 * Optional service: a profile without the preset registry keeps working with
 * whatever the session inherited, and a failure is recorded instead of
 * failing the wake.
 */

async function mountPreset(agent, agentPreset) {
  if (typeof agentPreset !== 'string' || agentPreset === '') throw new Error('cannot create session: preset missing')
  const presets = ctx.get('agentPresets')
  if (presets === undefined || typeof presets.select !== 'function') throw new Error('cannot create session: agentPresets.select unavailable')
  try {
    await presets.select(agent, agentPreset)
    trace(`preset ${agentPreset} -> ${agent.id}`)
  } catch (error) {
    runtime.status.lastPresetError = `${agentPreset}@${agent.id}: ${error?.message ?? String(error)}`
    trace(`preset failed ${runtime.status.lastPresetError}`)
    throw error
  }
}

  return { reuseAgent, agentOptionsFor, createAgent, mountPreset }
}
