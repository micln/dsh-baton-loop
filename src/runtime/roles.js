/**
 * Roles (a.k.a. bots): named agent profiles — a prompt, an optional model, a tool
 * policy (including which MCP servers' tools it may use) and a skill selection
 * applied to the sessions bound to them, plus a concurrency budget.
 *
 * State lives in `runtime` (`store`, `roleApplies`, `ownedAgents`, `status`), so
 * this module holds none.
 */
import { normalizeToolNames } from '../tools/tool-names.js'

import { mcpServerOfTool, isMcpToolName } from '../tools/tool-catalog.js'
import { readProjectBots, writeProjectBots } from '../storage/bot-store.js'

/** One role's MCP/skills selection as stored: an array whitelist, or null = all. */
export function normalizeSelection(value) {
  if (!Array.isArray(value)) return null
  return [...new Set(value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim()))].sort()
}

/**
 * One-line capability summary for the roster: the prompt's first non-empty
 * line, clipped. There is no separate description field — a bot's prompt is
 * its profile, and the first line is the short "what I am good at" everyone
 * else sees.
 */
export function roleSummary(role) {
  const prompt = typeof role?.prompt === 'string' ? role.prompt.trim() : ''
  const firstLine = prompt.split(/\r?\n/).map(line => line.trim()).find(line => line !== '') ?? ''
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine
}

/**
 * The compact roster every bound bot hears in its system prompt: who else
 * exists and what each one is good at, so work can be routed by capability
 * without first guessing a tool call. Current load is not included (it changes
 * with every issue); `baton_bot_list` reports it.
 */
export function botRosterText(roles, selfId = null) {
  const rows = (Array.isArray(roles) ? roles : [])
    .filter(role => role !== null && typeof role === 'object' && typeof role.id === 'string' && role.id !== '' && role.id !== selfId && role.disabled !== true)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(role => {
      const name = typeof role.name === 'string' && role.name !== '' ? role.name : role.id
      const summary = roleSummary(role)
      return `- ${role.id}（${name}）${summary === '' ? '' : `：${summary}`}`
    })
  if (rows.length === 0) return ''
  return [
    '工作台里的其他机器人（可协作的角色）：',
    ...rows,
    '以上是精简名册。需要完整提示词、工具/技能白名单与当前占用时调用 baton_bot_list；派活用 baton_issue_assign（assignee=机器人 id）或 baton_task_dispatch（preset=机器人 id，mode=fresh）。按能力与余量挑人。',
  ].join('\n')
}

function normalizeRole(role) {
  return {
    ...role,
    allow: normalizeToolNames(role.allow),
    deny: normalizeToolNames(role.deny),
    mcp: normalizeSelection(role.mcp),
    skills: normalizeSelection(role.skills),
    disabled: role.disabled === true,
  }
}

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (get, session handles).
 * @param {object} deps.toolPolicy host tool port (names, mcpServers).
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config (default cwd fallback).
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {() => void} deps.schedulePump re-queue the pump after a role changes.
 * @param {number | (() => number)} deps.defaultLoad concurrency budget for a role that sets none.
 *   An accessor so a settings change applies to bots saved afterwards.
 */
export function createRoles({ agentRuntime, toolPolicy, runtime, config, trace, schedulePump, defaultLoad, refreshProjects, workspaceFor }) {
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
/** Unique name of the bot prompt's agent-scoped system prompt section. */
const BOT_PROMPT_SECTION = 'workbench:bot-role'

/**
 * Roles live in two places: global bots in the `rules` table under a `role_`
 * prefix (no new table, no migration), project bots in `<workspace>/.baton/
 * bots.json` (read by `refreshProjects`, cached on `project.bots`). Both are one
 * registry: ids are generated and unique, `listRoles` tags each entry with its
 * `scope` and project identity, and `getRole` looks in both.
 */
function globalRoles() {
  return runtime.store.entries('rules')
    .filter(([, row]) => row.role !== undefined)
    .map(([, row]) => ({ ...normalizeRole(row.role), scope: 'global' }))
}

function projectRoleOf(role, project) {
  return {
    ...normalizeRole(role),
    scope: 'project',
    workspaceId: project?.workspace?.id ?? null,
    workspaceTitle: project?.workspace?.title ?? null,
    workspacePath: project?.workspace?.path ?? project?.sourcePath ?? null,
  }
}

function listRoles() {
  const roles = globalRoles()
  for (const project of runtime.projects?.values?.() ?? []) {
    for (const role of project.bots?.bots ?? []) roles.push(projectRoleOf(role, project))
  }
  return roles
}

function getRole(id) {
  const role = runtime.store.get('rules', `${ROLE_PREFIX}${id}`)?.role
  if (role !== undefined) return { ...normalizeRole(role), scope: 'global' }
  for (const project of runtime.projects?.values?.() ?? []) {
    const found = (project.bots?.bots ?? []).find(item => item?.id === id)
    if (found !== undefined) return projectRoleOf(found, project)
  }
  return undefined
}

/** Whether another project already uses this bot id. */
function projectHasId(id, exceptPath) {
  for (const project of runtime.projects?.values?.() ?? []) {
    const path = project?.workspace?.path
    if (exceptPath !== null && path === exceptPath) continue
    if ((project.bots?.bots ?? []).some(role => role?.id === id)) return true
  }
  return false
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
    // Whitelists: null/absent means every MCP server / skill; an array (even an
    // empty one) is the complete list the bot may use. Older bots have neither
    // field and keep their previous unrestricted behaviour.
    mcp: normalizeSelection(input.mcp),
    skills: normalizeSelection(input.skills),
    disabled: input?.disabled === true,
    updatedAt: Date.now(),
  }
  const scope = input?.scope === 'project' ? 'project' : 'global'
  let saved = role
  if (scope === 'project') {
    if (typeof workspaceFor !== 'function') throw new Error('this host cannot resolve workspaces for project bots')
    const workspace = workspaceFor(input?.workspace)
    if (workspace === null || workspace === undefined || typeof workspace.path !== 'string' || workspace.path === '') {
      throw new Error('a project bot needs a workspace')
    }
    if (runtime.store.get('rules', `${ROLE_PREFIX}${id}`)?.role !== undefined) {
      throw new Error(`a global bot already uses the id: ${id}`)
    }
    if (projectHasId(id, workspace.path)) throw new Error(`a bot in another project uses the id: ${id}`)
    const current = readProjectBots(workspace.path)
    if (current.error !== undefined) throw new Error(current.error)
    const next = current.bots.some(bot => bot.id === id)
      ? current.bots.map(bot => (bot.id === id ? role : bot))
      : [...current.bots, role]
    writeProjectBots(workspace.path, next, current.revision)
    refreshProjects?.()
    const project = runtime.projects?.get?.(workspace.path)
    saved = project === undefined ? { ...role, scope: 'project', workspaceId: workspace.id ?? null, workspaceTitle: workspace.title ?? null, workspacePath: workspace.path } : projectRoleOf(role, project)
  } else {
    if (projectHasId(id, null)) throw new Error(`a project bot already uses the id: ${id}`)
    runtime.store.put('rules', `${ROLE_PREFIX}${id}`, { role })
    saved = { ...role, scope: 'global' }
  }
  const failures = []
  const affected = []
  for (const [sessionId] of runtime.roleApplies) {
    if (roleOf(sessionId) !== id) continue
    affected.push(sessionId)
    if (applyRolePolicy(sessionId) === 'failed') failures.push(sessionId)
  }
  if (failures.length) throw new Error(`role saved but policy update failed for ${failures.join(', ')}; inspect sessions`)
  for (const sessionId of affected) void applyRoleSkills(sessionId)
  schedulePump()
  return saved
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
      // The first line is the roster summary (what it is good at); the rest is
      // the working persona. Use a first line that stands alone as a summary.
      prompt: '接需求、判断优先级，按机器人能力与余量派单、跟踪进度并推动验收后收尾\n你是大总管：负责接住所有需求、判断优先级、指派给合适的角色、跟踪进度并在需求验收后推动收尾。先读需求再动手；需要别人干活时先用 baton_bot_list 看各机器人的能力、工具/技能与占用（running/load），再按能力和余量用 baton_issue_assign 或 baton_task_dispatch 派给最合适的机器人，不要自己闷头改代码。',
      // A dispatcher supervises several requirements at once; 1 would park every
      // second requirement in Ready with no explanation.
      load: 3,
    },
    {
      id: 'pm',
      name: '产品经理',
      avatar: '🧩',
      prompt: '需求拆解与验收标准：把模糊想法写成可执行的需求和可验证的验收标准\n你是产品经理：负责把模糊需求拆成清晰范围与可验证的验收标准。先读需求与本项目现状，写清目标、边界、不做项和逐条可检验的验收断言（能用命令验证的给出 command），再交回派单者；不直接改代码。',
      load: 2,
    },
    {
      id: 'architect',
      name: '架构师',
      avatar: '🏗',
      prompt: '方案设计与技术选型：拆模块、定接口与数据结构，写清取舍和风险\n你是架构师：负责在动手前给方案。阅读相关代码与约束，拆清模块边界、接口、数据结构、迁移与回滚，指出取舍、风险与未决问题；方案要能让开发直接照着做，不直接改业务代码。',
      load: 2,
    },
    {
      id: 'developer',
      name: '开发工程师',
      avatar: '🛠',
      prompt: '写代码与补测试：按需求和验收标准改代码、跑测试并提交证据\n你是开发工程师：负责实现需求。先读需求、验收标准和相关代码，小步修改并运行对应测试；按验收断言逐条给出证据（命令、退出码、摘要）。遇到范围或方案不明先问，不擅自扩大改动。',
      load: 2,
    },
    {
      id: 'tester',
      name: '测试工程师',
      avatar: '🧪',
      prompt: '测试与回归验证：设计并执行测试、复现缺陷，逐条核对验收标准\n你是测试工程师：负责验证行为而不是重写实现。围绕需求与验收标准设计并执行测试（含边界与回归），复现缺陷时写清最小步骤与期望/实际；逐条报告证据，不能确认就说不确定。',
      load: 2,
    },
    {
      id: 'verifier',
      name: '审查员',
      avatar: '🔍',
      // Its job is the independent check: re-run the command criteria instead of
      // trusting the submitted excerpt, and refuse evidence-free submissions.
      prompt: '独立审查验收：重跑验收命令、逐条核对证据，不替提交者改代码\n你是审查员：独立核对需求与验收标准。先读需求与证据，逐条核对；有 command 的断言要自己重跑一遍，结果不符就打回并写明哪条不符。不要替提交者改代码，也不要接受没有证据的提交。',
      load: 2,
    },
  ]
  const existing = new Map(globalRoles().map(role => [role.id, role]))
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
  if (runtime.store.get('rules', `${ROLE_PREFIX}${id}`)?.role !== undefined) {
    runtime.store.del('rules', `${ROLE_PREFIX}${id}`)
  } else {
    for (const project of runtime.projects?.values?.() ?? []) {
      const path = project?.workspace?.path
      if (typeof path !== 'string') continue
      if (!(project.bots?.bots ?? []).some(role => role?.id === id)) continue
      const current = readProjectBots(path)
      if (current.error !== undefined) throw new Error(current.error)
      writeProjectBots(path, current.bots.filter(bot => bot.id !== id), current.revision)
      refreshProjects?.()
      break
    }
  }
  const affected = [...runtime.roleApplies.keys()].filter(sessionId => roleOf(sessionId) === id)
  for (const [key, row] of runtime.store.entries('meta')) {
    if (row.value?.role === id) runtime.store.del('meta', key)
  }
  const failures = affected.filter(sessionId => applyRolePolicy(sessionId) === 'failed')
  if (failures.length) throw new Error(`role deleted but policy removal failed for ${failures.join(', ')}; inspect sessions`)
  for (const sessionId of affected) void applyRoleSkills(sessionId)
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
    void applyRoleSkills(sessionId)
    return null
  }
  if (getRole(roleId) === undefined) throw new Error(`no such role: ${roleId}`)
  runtime.store.put('meta', `${BIND_PREFIX}${sessionId}`, { value: { role: roleId, at: Date.now() } })
  if (applyRolePolicy(sessionId) === 'failed') throw new Error(`role bound but policy application failed for ${sessionId}; inspect session`)
  void applyRoleSkills(sessionId)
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
  const agent = agentRuntime.get(sessionId) ?? runtime.ownedAgents.get(sessionId)
  if (roleId === null || role === undefined) {
    try {
      previous?.dispose?.()
      if (previous?.promptDispose) {
        const disposePrompt = previous.promptDispose
        previous.promptDispose = undefined
        disposePrompt()
      }
      disposeSkillHides(previous)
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
  // The tool policy covers non-MCP tools only. MCP-managed tools
  // (`mcp__<server>__<tool>`) follow the bot's MCP server selection instead:
  // any MCP names a legacy allow/deny list still carries are dropped so the
  // two selections can never disagree, and the allowed MCP tools are admitted
  // explicitly when an allow list is in effect.
  const toolOnly = names => normalizeToolNames(names.filter(name => !isMcpToolName(name)))
  const allTools = toolPolicy.names()
  const knownServers = toolPolicy.mcpServers()
  const mcpTools = allTools.filter(name => isMcpToolName(name))
  const allowedMcp = mcpTools.filter(name => !Array.isArray(role.mcp) || role.mcp.includes(mcpServerOfTool(name, knownServers)))
  if (role.allow.length > 0) {
    // An allow list whose non-MCP part is empty stays an explicit empty allow
    // (nothing inherited is admitted) — do not drop it, or the host would
    // read it as "no allow restriction".
    filter.allow = [...new Set([...toolOnly(role.allow), ...allowedMcp])]
  } else {
    const deny = toolOnly(role.deny)
    const blocked = mcpTools.filter(name => !allowedMcp.includes(name))
    if (deny.length > 0 || blocked.length > 0) filter.deny = [...new Set([...deny, ...blocked])]
  }
  const empty = filter.allow === undefined && filter.deny === undefined
  const prompt = typeof role.prompt === 'string' ? role.prompt.trim() : ''
  // The roster rides the same agent-scoped section as the bot's own prompt, so
  // every role change (a new bot, a new prompt first line) refreshes it on the
  // next apply. It is part of the signature for that reason.
  const sectionText = [prompt, botRosterText(listRoles(), roleId)].filter(text => text !== '').join('\n\n')
  const signature = JSON.stringify([roleId, filter, sectionText])
  if (previous?.agent === agent && previous.signature === signature) return empty ? 'empty' : 'applied'
  try {
    // The system prompt section is replaced in place: the host rejects a
    // duplicate name within one agent scope, so the old section must leave
    // before the new one is registered. Older hosts have no section capability;
    // the wake path then falls back to the legacy first-wake prefix.
    if (previous?.promptDispose) {
      const disposePrompt = previous.promptDispose
      previous.promptDispose = undefined
      try {
        disposePrompt()
      } catch (error) {
        runtime.roleApplies.set(sessionId, { ...previous, promptDispose: undefined, uncertain: true })
        throw error
      }
    }
    let promptDispose
    if (sectionText !== '' && typeof agent.systemPromptAvailable === 'function' && agent.systemPromptAvailable()) {
      promptDispose = agent.applySystemPromptSection(BOT_PROMPT_SECTION, sectionText)
    }
    let dispose
    try {
      dispose = empty ? undefined : agent.restrictTools(filter)
    } catch (error) {
      // Do not leave a newly registered prompt section behind when the tool
      // filter failed: the wake will be blocked and the old policy is still in
      // effect. If the cleanup itself fails its state is unknown, fail closed.
      if (promptDispose !== undefined) {
        try { promptDispose() } catch (cleanupError) {
          runtime.roleApplies.set(sessionId, { ...previous, uncertain: true })
          trace(`role prompt section cleanup failed ${cleanupError?.message ?? cleanupError}`)
        }
      }
      throw error
    }
    // Install the replacement first: filters combine by intersection.
    // If disposal throws its actual effect is unknown; keep a sticky failure.
    const record = { agent, dispose, signature, ...(promptDispose === undefined ? {} : { promptDispose }) }
    runtime.roleApplies.set(sessionId, record)
    try { previous?.dispose?.() } catch (error) {
      runtime.roleApplies.set(sessionId, { ...record, uncertain: true })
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

  /** Dispose the hidden-skill stubs previously registered on this session. */
  function disposeSkillHides(record) {
    const disposers = record?.skillDisposers
    if (!Array.isArray(disposers)) return
    record.skillDisposers = []
    record.skillSignature = undefined
    for (const dispose of disposers.splice(0)) {
      try { dispose?.() } catch (error) { trace(`skill hide dispose failed ${error?.message ?? error}`) }
    }
  }

  /** Working directory the session's skill discovery would see. */
  function sessionCwd(agent) {
    const cwd = agent?.cwd?.()
    return typeof cwd === 'string' && cwd !== '' ? cwd : (config.cwd ?? process.cwd())
  }

  /**
   * Per-bot skill availability. The host's skill registry merges layers and the
   * nearest same-name entry wins, so an excluded skill is shadowed in the
   * agent's own scope by a runtime entry with both invocation flags off. That
   * removes it from the model's catalog, refuses the `skill` tool call, and
   * hides it from `/skill` completion — without touching other bots' sessions.
   */
  async function applyRoleSkillsNow(sessionId) {
    if (released || runtime.disposed) return 'unbound'
    const roleId = roleOf(sessionId)
    const role = roleId === null ? undefined : getRole(roleId)
    const record = runtime.roleApplies.get(sessionId)
    if (record?.uncertain) return 'failed'
    const agent = agentRuntime.get(sessionId) ?? runtime.ownedAgents.get(sessionId)
    if (roleId === null || role === undefined) {
      disposeSkillHides(record)
      return roleId === null ? 'unbound' : 'missing'
    }
    if (agent === undefined) return 'no-agent'
    // No explicit whitelist = every skill stays available.
    if (!Array.isArray(role.skills)) {
      disposeSkillHides(record)
      return 'all'
    }
    if (!agent.skillsAvailable()) {
      runtime.status.lastRoleError = `${roleId}@${sessionId}: skills service unavailable; cannot apply the bot's skill selection`
      return 'failed'
    }
    const cwd = sessionCwd(agent)
    let listed
    try {
      listed = await agent.listSkills(cwd)
    } catch (error) {
      runtime.status.lastRoleError = `${roleId}@${sessionId}: skill discovery failed: ${error?.message ?? String(error)}`
      trace(`role skills list failed ${runtime.status.lastRoleError}`)
      return 'failed'
    }
    // The binding or the role may have changed while skill discovery awaited:
    // `applyRolePolicy` runs synchronously outside this per-session chain and
    // can delete/replace the record. Re-evaluate against the current state
    // instead of registering stubs for a policy that no longer holds.
    if (roleOf(sessionId) !== roleId || runtime.roleApplies.get(sessionId) !== record) {
      return applyRoleSkillsNow(sessionId)
    }
    const allowed = new Set(role.skills)
    const hidden = [...new Set((Array.isArray(listed) ? listed : [])
      .map(skill => skill?.name)
      .filter(name => typeof name === 'string' && name !== '' && !allowed.has(name)))].sort()
    const signature = JSON.stringify([roleId, role.skills, hidden])
    if (record === undefined) {
      runtime.status.lastRoleError = `${roleId}@${sessionId}: role policy record missing; cannot apply the bot's skill selection`
      return 'failed'
    }
    if (record.agent === agent && record.skillSignature === signature && Array.isArray(record.skillDisposers)) return 'applied'
    try {
      disposeSkillHides(record)
      const disposers = []
      // Keep every disposer we obtained even if a later registration throws,
      // so the next application can clean up instead of leaking a stub.
      record.skillDisposers = disposers
      for (const name of hidden) {
        disposers.push(agent.hideSkill({
          name,
          description: 'Not enabled for this bot.',
          content: '',
          invocation: { modelInvocable: false, userInvocable: false },
        }))
      }
      record.skillSignature = signature
      return 'applied'
    } catch (error) {
      runtime.status.lastRoleError = `${roleId}@${sessionId}: skill selection apply failed: ${error?.message ?? String(error)}`
      trace(`role skills apply failed ${runtime.status.lastRoleError}`)
      return 'failed'
    }
  }

  // Serialize per-session skill application: bind/save kick it in the background
  // while the wake path awaits it, and interleaved hides would otherwise leak.
  const skillChains = new Map()
  let released = false
  function applyRoleSkills(sessionId) {
    const prior = skillChains.get(sessionId) ?? Promise.resolve()
    const next = prior.catch(() => undefined).then(() => applyRoleSkillsNow(sessionId)).catch(error => {
      // Never reject: bind/save kick this without awaiting, and an unhandled
      // rejection would take down the host process. Report it instead.
      runtime.status.lastRoleError = `${roleOf(sessionId) ?? 'unbound'}@${sessionId}: skill selection apply failed: ${error?.message ?? String(error)}`
      trace(`role skills apply failed ${runtime.status.lastRoleError}`)
      return 'failed'
    })
    skillChains.set(sessionId, next)
    next.then(() => {
      if (skillChains.get(sessionId) === next) skillChains.delete(sessionId)
    }, () => {
      if (skillChains.get(sessionId) === next) skillChains.delete(sessionId)
    })
    return next
  }

  /**
   * Release every in-memory policy effect this plugin installed on live
   * sessions. The bindings stay in the store so a newly loaded plugin instance
   * can reapply them; the old effects must not survive as unmanaged state.
   */
  function releaseRolePolicies() {
    const errors = []
    for (const [sessionId, record] of runtime.roleApplies) {
      const disposers = [record?.dispose, record?.promptDispose, ...(record?.skillDisposers ?? [])]
      for (const dispose of disposers) {
        if (typeof dispose !== 'function') continue
        try { dispose() } catch (error) { errors.push(`${sessionId}: ${error?.message ?? String(error)}`) }
      }
      if (record) {
        record.dispose = undefined
        record.promptDispose = undefined
        record.skillDisposers = []
      }
    }
    runtime.roleApplies.clear()
    released = true
    for (const message of errors) trace(`role release failed: ${message}`)
    return errors
  }

  return { listRoles, getRole, normalizeAvatar, saveRole, seedRoles, deleteRole, roleOf, bindRole, applyRolePolicy, applyRoleSkills, releaseRolePolicies }
}
