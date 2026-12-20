/**
 * Sessions this plugin opens or resumes: model selection, creation (with the
 * preset mounted and the Workspace attached), and resuming a persisted session
 * without stealing a live write handle.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolveBotModel, sessionModelKey } from './auto-review.js'

const SESSION_START_FAILED = 'session_start_failed'

/**
 * Mark a failure while opening a fresh session (creation or preset mount).
 *
 * `createAgent` has either created no session or rolled the half-made one back
 * before throwing, so nothing can ever have received the wake. The marker is a
 * separate property because host errors may carry their own `code`.
 */
export function sessionStartFailure(error) {
  const message = String(error?.message ?? error)
  const marked = error !== null && typeof error === 'object' ? error : new Error(message)
  if (marked.wakeFailure === SESSION_START_FAILED) return marked
  try {
    Object.defineProperty(marked, 'wakeFailure', { value: SESSION_START_FAILED, configurable: true })
    return marked
  } catch {
    return Object.assign(new Error(message), { cause: error, wakeFailure: SESSION_START_FAILED })
  }
}

/** Whether an error came from a failed fresh-session start (session rolled back). */
export function isSessionStartFailure(error) {
  return error?.wakeFailure === SESSION_START_FAILED
}

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (get/resume/create/selectPreset/defaultModel).
 * @param {object} deps.runtime plugin runtime (`ownedAgents`, `store`, `status`).
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {{track: Function}} deps.retirement session retirement tracker.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {{attach: Function, detach: Function}} deps.workspaceSync Workspace membership sync.
 */
export function createAgentSessions({ agentRuntime, models, getRole, roleOf, runtime, config, trace, retirement, knob, workspaceSync }) {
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
  const live = agentRuntime.get(sessionId)
  if (live !== undefined) return live
  const owned = runtime.ownedAgents.get(sessionId)
  if (owned !== undefined) return owned
  let lastError
  for (let attempt = 0; attempt < config.factoryRetry.attempts; attempt += 1) {
    try {
      const handle = await agentRuntime.resume({ sessionId, agentOptions: agentOptionsFor(sessionId) })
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
 * rather than silently opening a dead session. A session opened for a bot with
 * its own model (the auto-review session) carries a pin in `meta` that wins.
 */
function agentOptionsFor(sessionId) {
  const selection = agentRuntime.defaultModel()
  const fromHarness = selection === undefined ? {} : { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort ?? undefined }
  const pinned = typeof sessionId === 'string' ? runtime.store?.get('meta', sessionModelKey(sessionId))?.value : undefined
  const pin = typeof pinned?.provider === 'string' && typeof pinned?.model === 'string' ? { provider: pinned.provider, model: pinned.model, reasoningEffort: undefined } : {}
  const merged = { ...fromHarness, ...config.agentDefaults, ...pin }
  return merged.provider === undefined || merged.model === undefined ? undefined : merged
}

async function createAgent(preset, issueId, sessionId = `session-wb-${randomUUID()}`) {
  const issue = issueId === undefined ? undefined : runtime.store.get('issues', issueId)?.issue
  // A session bound to a bot (or started for an issue assigned to one) honours
  // that bot's explicit model. An existing pin (e.g. a reviewer's resolved
  // selection) wins and is never overwritten here.
  if (runtime.store.get('meta', sessionModelKey(sessionId))?.value === undefined) {
    const boundRole = roleOf(sessionId)
    const ownerRole = typeof issue?.assignee === 'string' && getRole(issue.assignee) !== undefined ? issue.assignee : undefined
    const role = getRole(boundRole ?? ownerRole)
    if (role !== undefined && typeof role.model === 'string' && role.model !== '') {
      const resolved = await resolveBotModel(role, models, agentOptionsFor(sessionId), trace)
      if (resolved.error !== undefined) throw sessionStartFailure(new Error(`cannot start session for bot ${role.id}: ${resolved.error}`))
      if (resolved.pinned && resolved.selection !== null) {
        runtime.store.put('meta', sessionModelKey(sessionId), { value: resolved.selection })
      }
    }
  }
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
      const agentOptions = agentOptionsFor(sessionId)
      if (agentOptions === undefined) throw new Error('no provider/model: set agentDefaultModel or config.agentDefaults')
      const handle = await agentRuntime.create({
        sessionId,
        meta: { cwd, ...(typeof agentPreset === 'string' && agentPreset !== '' ? { agentPreset } : {}) },
        agentOptions,
      })
      runtime.ownedAgents.set(sessionId, handle.agent)
      retirement.track(sessionId, handle)
      // Group before mounting: `attach()` never throws (failures are recorded in
      // `status.lastWorkspaceError`), so a preset failure still leaves a session
      // the user can see under its workspace instead of an orphan.
      await workspaceSync.attach(sessionId, cwd)
      // `create()` records the preset on the session header but does not mount
      // its composition, so a wake session reached the model with only the
      // globally mounted tools — no bash, no file write — and every agent
      // reported it could not do the work. Selecting the preset while the
      // session is still blank mounts it.
      try {
        await mountPreset(handle.agent, agentPreset, issueId)
      } catch (error) {
        // A session without its preset has no tools and cannot do the work: roll
        // it back instead of leaving a half-made session for the user to delete.
        // The original error is rethrown so `startIssue()` keeps the requirement
        // in `ready` rather than claiming `in_progress` on a dead session.
        await discardSession(sessionId, handle)
        throw error
      }
      return handle.agent
    } catch (error) {
      lastError = error
      if (!String(error?.message ?? '').includes('no agent factory registered')) throw sessionStartFailure(error)
      await new Promise(resolve => setTimeout(resolve, config.factoryRetry.delayMs))
    }
  }
  throw sessionStartFailure(lastError ?? new Error('cannot create a wake session'))
}


/**
 * Undo a session that was created but could not be finished: drop the ownership
 * records, remove it from its Workspace, and dispose the handle.
 *
 * A failed dispose is reported (`status.lastError` + trace) rather than thrown:
 * the caller must rethrow the original preset error, which is what keeps the
 * requirement in `ready` instead of `in_progress` on a dead session.
 */
async function discardSession(sessionId, handle) {
  runtime.ownedAgents.delete(sessionId)
  retirement.untrack(sessionId)
  await workspaceSync.detach(sessionId)
  try {
    await handle.dispose()
  } catch (error) {
    const message = String(error?.message ?? error)
    runtime.status.lastError = `dispose ${sessionId}: ${message}`
    trace(`dispose failed ${sessionId} ${message}`)
  }
}

/**
 * Roll back a session `createAgent()` returned but whose start could not finish.
 *
 * Only a handle this plugin created and still tracks is touched, so a caller
 * can never dispose a human's session. Returns false when there is nothing to
 * roll back.
 */
async function discardAgent(sessionId) {
  const handle = retirement.handle(sessionId)
  if (handle === undefined || handle.agent?.id !== sessionId) return false
  await discardSession(sessionId, handle)
  return true
}

/**
 * Mount the wake session's preset composition.
 *
 * The registry is optional, but a missing one or a failing `select` fails the
 * create: a session without its preset has no tools. The reason is recorded in
 * `status.lastPresetError` (shown in the panel) before the error is rethrown.
 */

async function mountPreset(agent, agentPreset, issueId) {
  const label = `${agentPreset}@${agent.id}${issueId === undefined ? '' : ` (${issueId})`}`
  try {
    if (typeof agentPreset !== 'string' || agentPreset === '') throw new Error('cannot create session: preset missing')
    await agentRuntime.selectPreset(agent, agentPreset)
    // A stale failure must not stay on the panel after a later success.
    runtime.status.lastPresetError = undefined
    trace(`preset ${agentPreset} -> ${agent.id}`)
  } catch (error) {
    runtime.status.lastPresetError = `${label}: ${error?.message ?? String(error)}`
    trace(`preset failed ${runtime.status.lastPresetError}`)
    throw error
  }
}

  return { reuseAgent, agentOptionsFor, createAgent, mountPreset, discardAgent }
}
