/**
 * Roles (a.k.a. bots): named agent profiles — a prompt, an optional model, a tool
 * policy applied to the sessions bound to them, and a concurrency budget.
 *
 * Extracted from index.js; behaviour is unchanged. State lives in `runtime`
 * (`store`, `roleApplies`, `ownedAgents`, `status`), so this module holds none.
 */
import { normalizeToolNames } from './tool-names.js'

/**
 * @param {object} deps
 * @param {object} deps.ctx plugin context (`agents.get`).
 * @param {object} deps.runtime plugin runtime.
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {() => void} deps.schedulePump re-queue the pump after a role changes.
 * @param {number | (() => number)} deps.defaultLoad concurrency budget for a role that sets none.
 *   An accessor so a settings change applies to bots saved afterwards.
 */
export function createRoles({ ctx, runtime, trace, schedulePump, defaultLoad }) {
  const fleetLoad = () => {
    const value = typeof defaultLoad === 'function' ? defaultLoad() : defaultLoad
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 3
  }
// ---- roles: named agent profiles (方案 B) --------------------------------
// A role is a named bot: a prompt, an optional model, and a tool policy that
// is applied to the sessions bound to it. The policy can only *remove* tools
// (`tools.restrict` takes an allow/deny mask over global tools); adding tools
// needs a preset composition, which this plugin deliberately does not write.
// Keys go through the per-record sanitizer (`:` becomes a hash suffix), so
// roles are told apart by their *value* shape, not by a key prefix.
const ROLE_PREFIX = 'role_'
const BIND_PREFIX = 'roleOf_'

/** Roles live in the `rules` table under a `role:` prefix (no new table, no migration). */
function listRoles() {
  return runtime.store.entries('rules')
    .filter(([, row]) => row.role !== undefined)
    .map(([, row]) => normalizeRole(row.role))
}

function getRole(id) {
  const role = runtime.store.get('rules', `${ROLE_PREFIX}${id}`)?.role
  return role === undefined ? undefined : normalizeRole(role)
}

/**
 * Read one stored role with legacy `wb_*` tool names mapped to current names.
 * The record is not rewritten; the next save persists the new names.
 */
function normalizeRole(role) {
  return {
    ...role,
    allow: normalizeToolNames(role.allow),
    deny: normalizeToolNames(role.deny),
  }
}

/**
 * An avatar is a short label (one emoji or one character); the panel only
 * paints its first grapheme. It is display state, so a malformed value must
 * never reject the save: trim it and move on.
 */
function normalizeAvatar(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\r\n\t]/g, ' ').trim().slice(0, 16)
}

/** Create or replace one role. Name falls back to the id. */
function saveRole(input) {
  const id = typeof input?.id === 'string' ? input.id.trim() : ''
  if (id === '') throw new Error('role id is required')
  const allow = normalizeToolNames(input.allow)
  const deny = normalizeToolNames(input.deny)
  if (allow.length > 0 && deny.length > 0) throw new Error('a role uses either allow or deny, not both')
  const role = {
    id,
    name: typeof input.name === 'string' && input.name !== '' ? input.name : id,
    avatar: normalizeAvatar(input.avatar),
    prompt: typeof input.prompt === 'string' ? input.prompt : '',
    model: typeof input.model === 'string' && input.model !== '' ? input.model : null,
    // How many requirements this agent may run at once. An explicit 0/absent
    // value follows the current fleet default (the Settings tab's value), so a
    // bot saved with no number does not freeze yesterday's default into it.
    load: Number.isFinite(input.load) && input.load >= 1 ? Math.floor(input.load) : fleetLoad(),
    allow,
    deny,
    updatedAt: Date.now(),
  }
  runtime.store.put('rules', `${ROLE_PREFIX}${id}`, { role })
  const failures = []
  for (const [sessionId] of runtime.roleApplies) {
    if (roleOf(sessionId) === id && applyRolePolicy(sessionId) === 'failed') failures.push(sessionId)
  }
  if (failures.length) throw new Error(`role saved but policy update failed for ${failures.join(', ')}; inspect sessions`)
  schedulePump()
  return role
}

/**
 * Seed the roster on a fresh store: assignment needs at least one agent to be
 * usable, and an empty dropdown is a dead end. Seeded roles carry no tool
 * policy (policy only narrows, and a wrong name would fail to apply).
 */
function seedRoles() {
  const seeds = [
    {
      id: 'steward',
      name: '大总管',
      // A compass: the dispatcher points work at the right role. Avatars are
      // optional, so an empty one still renders the name's first character.
      avatar: '🧭',
      prompt: '你是大总管：负责接住所有需求、判断优先级、指派给合适的角色、跟踪进度并在需求验收后推动收尾。先读需求再动手；需要别人干活时用工作台工具派单，不要自己闷头改代码。',
      // A dispatcher supervises several requirements at once; 1 would park every
      // second requirement in Ready with no explanation.
      load: 3,
    },
    {
      id: 'verifier',
      name: '审查员',
      avatar: '🔍',
      // Its job is the independent check: re-run the command criteria instead of
      // trusting the submitted excerpt, and refuse evidence-free submissions.
      prompt: '你是审查员：独立核对需求与验收标准。先读需求与证据，逐条核对；有 command 的断言要自己重跑一遍，结果不符就打回并写明哪条不符。不要替提交者改代码，也不要接受没有证据的提交。',
      load: 2,
    },
  ]
  const existing = new Map(listRoles().map(role => [role.id, role]))
  for (const seed of seeds) {
    const found = existing.get(seed.id)
    if (found === undefined) {
      saveRole(seed)
      continue
    }
    // Backfill the concurrency budget on rosters seeded before it existed,
    // otherwise a dispatcher stays stuck at one slot forever.
    if (found.load === undefined && seed.load !== undefined) saveRole({ ...found, load: seed.load })
    // Same for the avatar: only a roster that never carried the field gets it,
    // so clearing the avatar on purpose is not undone on the next boot.
    if (found.avatar === undefined && seed.avatar !== undefined) saveRole({ ...found, avatar: seed.avatar })
  }
  trace(`seeded ${seeds.length} roles`)
}

function deleteRole(id) {
  runtime.store.del('rules', `${ROLE_PREFIX}${id}`)
  const affected = [...runtime.roleApplies.keys()].filter(sessionId => roleOf(sessionId) === id)
  for (const [key, row] of runtime.store.entries('meta')) {
    if (row.value?.role === id) runtime.store.del('meta', key)
  }
  const failures = affected.filter(sessionId => applyRolePolicy(sessionId) === 'failed')
  if (failures.length) throw new Error(`role deleted but policy removal failed for ${failures.join(', ')}; inspect sessions`)
  return true
}

/** Which role a session runs as, if any. */
function roleOf(sessionId) {
  return runtime.store.get('meta', `${BIND_PREFIX}${sessionId}`)?.value?.role ?? null
}

/** Bind (or clear) a session's role, then apply the policy right away. */
function bindRole(sessionId, roleId) {
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('sessionId is required')
  if (roleId === null || roleId === undefined || roleId === '') {
    runtime.store.del('meta', `${BIND_PREFIX}${sessionId}`)
    if (applyRolePolicy(sessionId) === 'failed') throw new Error(`role unbound but policy removal failed for ${sessionId}; inspect session`)
    return null
  }
  if (getRole(roleId) === undefined) throw new Error(`no such role: ${roleId}`)
  runtime.store.put('meta', `${BIND_PREFIX}${sessionId}`, { value: { role: roleId, at: Date.now() } })
  if (applyRolePolicy(sessionId) === 'failed') throw new Error(`role bound but policy application failed for ${sessionId}; inspect session`)
  return roleId
}

/**
 * Apply a bound role's tool policy to one live agent.
 *
 * `tools.restrict` is only legal on a *scoped* context (the agent's own), so
 * this has to run per agent. The restriction is an in-memory effect that a
 * host restart drops, which is why the binding is persisted and re-applied on
 * `agent/created` and before every wake instead of being set once.
 */
function applyRolePolicy(sessionId) {
  const roleId = roleOf(sessionId)
  const previous = runtime.roleApplies.get(sessionId)
  if (previous?.uncertain) return 'failed'
  const role = roleId === null ? undefined : getRole(roleId)
  const agent = ctx.agents.get(sessionId) ?? runtime.ownedAgents.get(sessionId)
  if (roleId === null || role === undefined) {
    try {
      previous?.dispose?.()
      runtime.roleApplies.delete(sessionId)
      return roleId === null ? 'unbound' : 'missing'
    } catch (error) {
      runtime.roleApplies.set(sessionId, { ...previous, uncertain: true })
      runtime.status.lastRoleError = `${roleId ?? 'unbound'}@${sessionId}: ${error?.message ?? String(error)}`
      return 'failed'
    }
  }
  if (agent === undefined) return 'no-agent'
  const filter = {}
  const allow = normalizeToolNames(role.allow)
  const deny = normalizeToolNames(role.deny)
  if (allow.length > 0) filter.allow = allow
  if (deny.length > 0) filter.deny = deny
  const empty = filter.allow === undefined && filter.deny === undefined
  const signature = JSON.stringify([roleId, filter])
  if (previous?.agent === agent && previous.signature === signature) return empty ? 'empty' : 'applied'
  try {
    const dispose = empty ? undefined : agent.ctx.tools.restrict(filter)
    // Install the replacement first: filters combine by intersection.
    // If disposal throws its actual effect is unknown; keep a sticky failure.
    runtime.roleApplies.set(sessionId, { agent, dispose, signature })
    try { previous?.dispose?.() } catch (error) {
      runtime.roleApplies.set(sessionId, { agent, dispose, signature, uncertain: true })
      throw error
    }
    if (empty) return 'empty'
    trace(`role ${roleId} -> ${sessionId}: ${filter.allow === undefined ? 'deny' : 'allow'} ${[...filter.allow ?? filter.deny].join(',')}`)
    return 'applied'
  } catch (error) {
    // A policy failure must never turn into an unrestricted wake.
    runtime.status.lastRoleError = `${roleId}@${sessionId}: ${error?.message ?? String(error)}`
    trace(`role failed ${runtime.status.lastRoleError}`)
    return 'failed'
  }
}

  return { listRoles, getRole, normalizeAvatar, saveRole, seedRoles, deleteRole, roleOf, bindRole, applyRolePolicy }
}
