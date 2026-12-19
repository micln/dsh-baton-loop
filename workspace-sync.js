/**
 * Workspace membership for the sessions this app runs.
 *
 * Why this exists: the host's Workspace registry scans stored sessions exactly
 * once, when it first initializes (`WorkspaceRegistry.bootstrap`), and the
 * session controller attaches a session only when the create request already
 * carries a `workspaceId`. A session created later — by a wake, by the panel,
 * by another plugin, or by the user in a new tab — is therefore invisible to the
 * sidebar's Workspace grouping and lands under “未分组” forever.
 *
 * Rules this module follows:
 * - Attach only when the session's canonical cwd is exactly a registered
 *   workspace path. The host validates `cwd === workspace.path` and rejects a
 *   subdirectory, and registering a subdirectory as its own workspace is the
 *   user's decision, not a side effect of starting a session.
 * - Bounded batches: a busy machine can owe hundreds of attachments, and each
 *   one is a durable workspace write plus a change event. `workspaceSyncBatch`
 *   per sweep keeps the sidebar responsive and the backlog drains in minutes.
 * - Optional service: without a registry everything stays a no-op, and every
 *   failure is recorded in the plugin status instead of failing a wake.
 */

import { realpathSync, existsSync } from 'node:fs'

/** Attachments per sweep when the config omits a usable number. */
export const DEFAULT_BATCH = 40

/**
 * @param {object} deps
 * @param {object} deps.workspaces host workspace port (current/onAvailable).
 * @param {object} deps.sessions host session-directory port (live/stored).
 * @param {object} deps.runtime plugin runtime (`status`, `disposed`, cached `workspaceRegistry`).
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {() => Array<object>} [deps.issues] requirement records, for sessions that are no longer live.
 * @param {(issue: object) => boolean} [deps.issueEligible] whether this requirement's session may be attached.
 */
export function createWorkspaceSync({ workspaces, sessions, runtime, config, trace, issues, issueEligible }) {
  /** Ids already confirmed as members; re-checking them every sweep is wasted I/O. */
  const present = new Set()
  let bootTimer
  let timer
  let sweeping = false
  let storedDone = false

  /** The registry as the host currently exposes it (read surface). */
  function currentRegistry() {
    return workspaces.current()
  }

  /** The registry when it can also create/attach. */
  function writer() {
    const registry = currentRegistry()
    return registry !== undefined && typeof registry.create === 'function' ? registry : undefined
  }

  function canonical(path) {
    try { return realpathSync(path) } catch { return undefined }
  }

  /**
   * The registered workspace that owns this directory exactly, or undefined.
   * A subdirectory deliberately does not match: `attachSession()` would reject
   * it, and silently registering the subdirectory would grow the user's
   * workspace list behind their back.
   */
  function owningWorkspacePath(cwd) {
    if (typeof cwd !== 'string' || cwd === '' || !existsSync(cwd)) return undefined
    const resolved = canonical(cwd)
    if (resolved === undefined) return undefined
    const registry = currentRegistry()
    if (registry === undefined) return undefined
    try {
      const owned = registry.list().find(workspace => workspace.path === resolved)
      return owned?.path
    } catch (error) {
      runtime.status.lastWorkspaceError = `list: ${String(error?.message ?? error)}`
      return undefined
    }
  }

  /**
   * Attach one session to the workspace that owns its directory; idempotent.
   * @returns {'attached'|'present'|'unowned'|'unavailable'|'failed'|'aborted'}
   */
  async function attach(sessionId, cwd) {
    if (typeof sessionId !== 'string' || sessionId === '') return 'unowned'
    if (present.has(sessionId)) return 'present'
    const registry = writer()
    if (registry === undefined) return 'unavailable'
    const path = owningWorkspacePath(cwd)
    if (path === undefined) return 'unowned'
    try {
      const workspace = await registry.create(path)
      // Unloading must not resume writing into a store that is being closed.
      if (runtime.disposed) return 'aborted'
      if (workspace.sessionIds.includes(sessionId)) {
        present.add(sessionId)
        return 'present'
      }
      await workspace.attachSession(sessionId)
      present.add(sessionId)
      trace(`workspace:attach ${sessionId} -> ${workspace.path}`)
      return 'attached'
    } catch (error) {
      const message = String(error?.message ?? error)
      runtime.status.lastWorkspaceError = `attach ${sessionId}: ${message}`
      trace(`workspace:attach failed ${sessionId} ${message}`)
      return 'failed'
    }
  }

  /**
   * Remove one session from whichever workspace lists it; never throws.
   *
   * Used to roll back a session that failed before it could start work. The
   * `present` cache is dropped first so a later `attach()` re-checks membership
   * instead of assuming the workspace still has it.
   * @returns {'detached'|'absent'|'unavailable'|'failed'}
   */
  async function detach(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return 'absent'
    present.delete(sessionId)
    const registry = currentRegistry()
    if (registry === undefined || typeof registry.list !== 'function') return 'unavailable'
    let workspace
    try {
      // `sessionIds` may be absent on a read-only shape: an empty array is a
      // state, not an error, so this uses Array.isArray rather than truthiness.
      workspace = registry.list().find(item => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId))
    } catch (error) {
      runtime.status.lastWorkspaceError = `detach ${sessionId}: ${String(error?.message ?? error)}`
      trace(`workspace:detach failed ${sessionId} ${String(error?.message ?? error)}`)
      return 'failed'
    }
    if (workspace === undefined) return 'absent'
    if (typeof workspace.detachSession !== 'function') return 'unavailable'
    try {
      await workspace.detachSession(sessionId)
      trace(`workspace:detach ${sessionId} -> ${workspace.path}`)
      return 'detached'
    } catch (error) {
      runtime.status.lastWorkspaceError = `detach ${sessionId}: ${String(error?.message ?? error)}`
      trace(`workspace:detach failed ${sessionId} ${String(error?.message ?? error)}`)
      return 'failed'
    }
  }

  /** Live sessions, as the session store knows them right now. */
  async function attachLive(budget) {
    let attached = 0
    for (const session of sessions.live()) {
      if (runtime.disposed || attached >= budget) break
      if (await attach(session.id, session.cwd) === 'attached') attached += 1
    }
    return attached
  }

  /**
   * Requirements whose lead session is not live in this process (started before
   * this hook existed, or ended since). `issue.sessionOrigin` marks the ones this
   * machine owns; another machine's session cannot be validated here.
   */
  async function attachIssueLeads(budget) {
    if (typeof issues !== 'function') return 0
    const eligible = typeof issueEligible === 'function' ? issueEligible : issue => issue?.leadSessionId != null
    let attached = 0
    for (const issue of issues() ?? []) {
      if (runtime.disposed || attached >= budget) break
      if (!eligible(issue)) continue
      const cwd = issue.workspacePath ?? issue.cwd ?? config.cwd
      if (await attach(issue.leadSessionId, cwd) === 'attached') attached += 1
    }
    return attached
  }

  /**
   * Sessions stored on disk, newest first. Their headers are the only way back
   * to a session the host process no longer has open; `sessionPersistence.list`
   * returns headers without reading whole logs.
   */
  async function attachStored(budget) {
    const snapshots = await sessions.stored()
    const ordered = [...snapshots].sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
    let attached = 0
    for (const snapshot of ordered) {
      if (runtime.disposed || attached >= budget) break
      if (await attach(snapshot.id, snapshot.cwd) === 'attached') attached += 1
    }
    return attached
  }

  function batchSize() {
    const size = config.workspaceSyncBatch
    return Number.isSafeInteger(size) && size > 0 ? size : DEFAULT_BATCH
  }

  /**
   * One bounded pass: live sessions and known requirements every time, the
   * stored backlog until a full pass finds nothing left to attach.
   */
  function sweep() {
    if (sweeping || runtime.disposed) return runtime.reconcilePromise
    sweeping = true
    const budget = batchSize()
    const pass = (async () => {
      try {
        const live = await attachLive(budget)
        const leads = live >= budget ? 0 : await attachIssueLeads(budget - live)
        const used = live + leads
        let stored = 0
        let drained = false
        if (!storedDone && used < budget) {
          stored = await attachStored(budget - used)
          // No new attachment in a whole stored pass means the backlog is done;
          // a store that vanished degrades quietly instead of looping forever.
          drained = stored === 0 && !runtime.disposed
        }
        if (drained) {
          storedDone = true
          trace('workspace:sync stored backlog drained')
        }
        if (live + leads + stored > 0) {
          runtime.status.lastWorkspaceSync = { live, leads, stored, at: Date.now() }
          trace(`workspace:sync live=${live} leads=${leads} stored=${stored}`)
        }
      } catch (error) {
        runtime.status.lastWorkspaceError = `sync: ${String(error?.message ?? error)}`
        trace(`workspace:sync failed ${String(error?.message ?? error)}`)
      }
    })()
    // `finish()` waits on this before releasing the project owner.
    runtime.reconcilePromise = pass
    return pass.finally(() => { sweeping = false })
  }

  /** Arm the boot pass and the periodic sweep. */
  function start() {
    // The registry can start after this plugin; the port resolves it when it
    // appears (the adapter owns the inject/effect wiring).
    workspaces.onAvailable(() => {})
    // The injected scope can be torn down while the app finishes composing, so
    // the boot pass waits a moment (0 = as soon as the timers run).
    const delayMs = config.workspaceReconcileDelayMs
    bootTimer = setTimeout(() => { bootTimer = undefined; void sweep() }, Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0)
    bootTimer.unref?.()
    const everyMs = config.workspaceSyncMs
    if (Number.isFinite(everyMs) && everyMs > 0) {
      timer = setInterval(() => { void sweep() }, everyMs)
      timer.unref?.()
    }
  }

  function stop() {
    if (bootTimer !== undefined) clearTimeout(bootTimer)
    if (timer !== undefined) clearInterval(timer)
    bootTimer = undefined
    timer = undefined
  }

  return { start, stop, sweep, attach, detach, owningWorkspacePath }
}
