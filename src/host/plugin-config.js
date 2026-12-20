import { MR_WATCH_MODES } from '../integrations/mr-watch.js'

/**
 * Plugin configuration: every knob's default, and the normalization that
 * coerces bad values instead of crashing a host.
 *
 * Extracted from index.js; behaviour is unchanged.
 */

/** Defaults for every configured knob. */
export const DEFAULTS = Object.freeze({
  maxDepth: 3,
  maxConcurrentWakes: 3,
  perIssueWakeBudget: 20,
  quietHours: Object.freeze([]),
  cwd: undefined,
  rulesSeed: Object.freeze([]),
  auditEvents: false,
  retryDelayMs: 2_000,
  /** Upper bound on waiting for a wake to settle before the flush. */
  wakeFlushTimeoutMs: 2_000,
  factoryRetry: Object.freeze({ attempts: 40, delayMs: 250 }),
  ingress: Object.freeze({ github: undefined, generic: undefined }),
  /**
   * Streamable HTTP MCP endpoint at `/mcp`. Disabled unless `token` resolves to
   * a non-empty string (`env:NAME` reads the environment at request time).
   * `cwd` is the default project directory for callers that omit `?cwd=`.
   */
  mcp: Object.freeze({ token: undefined, cwd: undefined }),
  notify: Object.freeze({ outbound: Object.freeze([]) }),
  agentDefaults: Object.freeze({}),
  /**
   * Preset a wake session is composed from. A session created without one gets
   * no composition at all — only globally registered tools — so the agent could
   * not even write a file. `standard` is the full coding preset.
   */
  wakePreset: 'standard',
  /** How long the boot waits before attaching already-started sessions to Workspaces. */
  workspaceReconcileDelayMs: 20_000,
  /** How often live sessions are re-checked for missing workspace membership (0 = off). */
  workspaceSyncMs: 60_000,
  /** Attachments written per sweep; a busy machine may owe hundreds. */
  workspaceSyncBatch: 40,
  /**
   * Opt-in development mode: the panel grows a "Restart DSH" button that
   * relaunches this process so host-half edits load. Off by default — a normal
   * instance must not offer to kill itself.
   */
  devMode: false,
  /**
   * A requirement in progress whose follower session died must not stay
   * "in progress" forever: it holds a concurrency slot while nothing works on
   * it. Each cooldown window the plugin re-wakes that requirement; after
   * `reliveLimit` tries it blocks the requirement so a human sees it.
   */
  reliveCooldownMs: 60_000,
  reliveLimit: 3,
  /**
   * How many automatic recoveries one locally queued task gets before it stops
   * and reports to a human. Requirements use `reliveLimit`; a task is a smaller
   * unit of work, so its budget is separate and config-only — this is how this
   * machine treats a failing task, not a per-project preference (the settings
   * tab deliberately has no field for it).
   */
  maxTaskAttempts: 3,
  /**
   * Opening a session for a queued requirement can fail (a wrong `wakePreset`,
   * a missing presets service). Each failure waits before the next attempt —
   * base, 2×, 4× … capped — and once `startRetryLimit` attempts are spent the
   * requirement is blocked with the reason, instead of a create/rollback pair
   * on every pump and heartbeat. `startCooldownMs: 0` retries on the next pump.
   */
  startRetryLimit: 3,
  startCooldownMs: 30_000,
  startCooldownMaxMs: 300_000,
  /**
   * Heartbeat that pumps stalled work: nothing else would create an event once
   * every requirement sat still. 0 disables it. Editable in the panel's
   * settings tab; `restartSweep()` re-arms the timer when it changes.
   */
  reliveSweepMs: 30_000,
  // How many requirements one agent may run at once; ready ones queue behind.
  agentLoadDefault: 3,
  agentLoad: Object.freeze({}),
  /**
   * Automatic review of submitted requirements (auto-review.js). `''` / `'none'`
   * is off; a bot id opens a fresh session for that bot on every submission.
   * With `humanFinalAcceptance` the bot's accept is only a machine pre-review.
   */
  autoReviewer: '',
  /**
   * Review a linked merge request's new commits (mr-link.js). `''` / `'none'`
   * is off; a bot id opens a fresh read-only review session per new head sha.
   */
  mrReviewer: '',
  /**
   * How `mr-watch.js` discovers merge requests without webhooks: `off`
   * (default), `auto` (pick gh / glab / gt from the workspace git remote, or
   * probe an unknown self-hosted host), `gh`, `glab` or `gt`. The value is a
   * per-project settings knob (`mrWatch`).
   */
  mrWatch: 'off',
  /** Poll interval for the MR watcher, in milliseconds (minimum 5s). */
  mrWatchIntervalMs: 60_000,
  humanFinalAcceptance: true,
  reviewerDifferentModel: false,
  /** CI gate (ci-link.js, docs/guides/CI-LINK.md): submit/accept need a green CI result. Off = unchanged. */
  requireCiPass: false,
  /**
   * Optional per-requirement git worktree (docs/guides/WORKTREE.md). `off` keeps the
   * old behaviour; `per-issue` is also a per-project settings field. Base ref
   * and git timeout are machine choices and stay profile-only.
   */
  worktreeMode: 'off',
  worktreeBase: '',
  worktreeTimeoutMs: 30_000,
})

/** Fill defaults and coerce obviously wrong values instead of crashing a host. */
export function normalizeConfig(raw) {
  const config = raw ?? {}
  // `rules` is the documented spelling; `rulesSeed` is the older name kept for
  // existing profiles and tests. Both feed the same stored rules table.
  const rules = Array.isArray(config.rulesSeed) && config.rulesSeed.length > 0
    ? config.rulesSeed
    : Array.isArray(config.rules) ? config.rules : []
  const positive = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback)
  // Clamped rather than rejected: an out-of-range budget is a typo, and refusing
  // to start the plugin over it would be worse than using the nearest sane value.
  const bounded = (value, min, max, fallback) => (Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback)
  return {
    ...DEFAULTS,
    ...config,
    maxDepth: positive(config.maxDepth, DEFAULTS.maxDepth),
    agentLoadDefault: positive(config.agentLoadDefault, DEFAULTS.agentLoadDefault),
    reliveCooldownMs: Number.isInteger(config.reliveCooldownMs) && config.reliveCooldownMs >= 0
      ? config.reliveCooldownMs
      : DEFAULTS.reliveCooldownMs,
    reliveLimit: positive(config.reliveLimit, DEFAULTS.reliveLimit),
    maxTaskAttempts: bounded(config.maxTaskAttempts, 1, 20, DEFAULTS.maxTaskAttempts),
    startRetryLimit: positive(config.startRetryLimit, DEFAULTS.startRetryLimit),
    startCooldownMs: Number.isInteger(config.startCooldownMs) && config.startCooldownMs >= 0
      ? config.startCooldownMs
      : DEFAULTS.startCooldownMs,
    startCooldownMaxMs: Number.isInteger(config.startCooldownMaxMs) && config.startCooldownMaxMs >= 0
      ? config.startCooldownMaxMs
      : DEFAULTS.startCooldownMaxMs,
    reliveSweepMs: Number.isInteger(config.reliveSweepMs) && config.reliveSweepMs >= 0
      ? config.reliveSweepMs
      : DEFAULTS.reliveSweepMs,
    agentLoad: config.agentLoad !== null && typeof config.agentLoad === 'object' ? { ...config.agentLoad } : {}, 
    maxConcurrentWakes: positive(config.maxConcurrentWakes, DEFAULTS.maxConcurrentWakes),
    perIssueWakeBudget: positive(config.perIssueWakeBudget, DEFAULTS.perIssueWakeBudget),
    worktreeMode: config.worktreeMode === 'per-issue' ? 'per-issue' : 'off',
    mrWatch: typeof config.mrWatch === 'string' && MR_WATCH_MODES.includes(config.mrWatch.trim().toLowerCase())
      ? config.mrWatch.trim().toLowerCase()
      : 'off',
    mrWatchIntervalMs: positive(config.mrWatchIntervalMs, DEFAULTS.mrWatchIntervalMs),
    requireCiPass: config.requireCiPass === true,
    worktreeBase: typeof config.worktreeBase === 'string' ? config.worktreeBase.trim() : '',
    worktreeTimeoutMs: positive(config.worktreeTimeoutMs, DEFAULTS.worktreeTimeoutMs),
    quietHours: Array.isArray(config.quietHours) ? config.quietHours : [],
    rulesSeed: rules,
    ingress: { ...DEFAULTS.ingress, ...(config.ingress ?? {}) },
    mcp: {
      token: typeof config.mcp?.token === 'string' && config.mcp.token.trim() !== '' ? config.mcp.token.trim() : undefined,
      cwd: typeof config.mcp?.cwd === 'string' && config.mcp.cwd.trim() !== '' ? config.mcp.cwd.trim() : undefined,
    },
    notify: { ...DEFAULTS.notify, ...(config.notify ?? {}) },
  }
}
