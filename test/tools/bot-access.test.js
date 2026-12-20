import assert from 'node:assert/strict'
import { test, boot, fakeAgent, MAIN } from '../helpers/plugin-fixture.js'
import { toolNames, mcpServerNames, mcpServerOfTool } from '../../src/tools/tool-catalog.js'
import { DICTS } from '../helpers/client-chunks.mjs'
import { client } from '../helpers/wire-fixture.js'

/**
 * Minimal stand-in for the host skill registry: a global list plus per-agent
 * runtime layers where a same-name entry shadows the global one (the host
 * merges layers nearest-first). `list({ scope: agent })` is what the skill
 * catalog and the `skill` tool consume.
 */
function fakeSkillsCatalog(names) {
  const layers = new Map()
  const base = () => names.map(name => ({
    name,
    description: `${name} skill`,
    invocation: { modelInvocable: true, userInvocable: true },
  }))
  const service = {
    async list(options = {}) {
      const merged = new Map(base().map(skill => [skill.name, skill]))
      const overrides = layers.get(options.scope)
      if (overrides !== undefined) for (const [name, skill] of overrides) merged.set(name, skill)
      return [...merged.values()].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
    },
    register() { throw new Error('the plugin should never register a global skill') },
    scoped(agent) {
      return {
        register(skill) {
          let map = layers.get(agent)
          if (map === undefined) {
            map = new Map()
            layers.set(agent, map)
          }
          map.set(skill.name, skill)
          return () => {
            const active = layers.get(agent)
            if (active?.get(skill.name) === skill) active.delete(skill.name)
          }
        },
      }
    },
  }
  return { service, layers }
}

function usableNames(skills, scope) {
  return skills.service.list({ scope }).then(list => list
    .filter(skill => skill.invocation?.modelInvocable !== false)
    .map(skill => skill.name))
}

test('the bot tool catalog reads the DSH 0.3 getAll registry and older spellings', async () => {
  assert.deepEqual(toolNames({ getAll: () => [{ name: 'edit' }, { name: 'bash' }, { name: 'edit' }] }), ['bash', 'edit'])
  assert.deepEqual(toolNames({ schemas: () => [{ name: 'webfetch' }] }), ['webfetch'])
  assert.deepEqual(toolNames({ definitions: () => [{ name: 'write' }] }), ['write'])
  assert.deepEqual(toolNames({}), [])
  assert.deepEqual(toolNames(undefined), [])

  const { api } = await boot({ toolDefinitions: [{ name: 'bash' }, { name: 'edit' }, { name: 'mcp__codegraph__query' }] })
  assert.deepEqual(await api.tools(), ['bash', 'edit', 'mcp__codegraph__query'])
})

test('mcp server names resolve from the longest known namespace', async () => {
  assert.equal(mcpServerOfTool('mcp__codegraph__query'), 'codegraph')
  assert.equal(mcpServerOfTool('mcp__a__b__tool', ['a', 'a__b']), 'a__b')
  assert.equal(mcpServerOfTool('not_mcp'), null)
  const { api } = await boot({
    mcpManager: { list: () => [{ name: 'codegraph' }, { name: 'memory' }] },
    toolDefinitions: ['bash', 'mcp__codegraph__query', 'mcp__memory__recall'],
  })
  assert.equal(mcpServerNames({ list: () => [{ name: 'codegraph' }, { name: 'memory' }] }, { getAll: () => [] }).join(','), 'codegraph,memory')
  assert.deepEqual(await api.mcpServers(), ['codegraph', 'memory'])
})

test('a bot saves MCP/skills whitelists and reports them back normalized', async () => {
  const { api } = await boot({
    mcpManager: { list: () => [{ name: 'codegraph' }, { name: 'memory' }] },
    toolDefinitions: ['bash', 'mcp__codegraph__query', 'mcp__memory__recall'],
  })
  const saved = api.saveRole({ id: 'dev', name: 'Dev', prompt: 'work', mcp: [' memory ', 'codegraph', 'memory'], skills: ['deploy', 'review', 'deploy'] })
  assert.deepEqual(saved.mcp, ['codegraph', 'memory'])
  assert.deepEqual(saved.skills, ['deploy', 'review'])
  const listed = api.listRoles().find(role => role.id === 'dev')
  assert.deepEqual(listed.mcp, ['codegraph', 'memory'])
  assert.deepEqual(listed.skills, ['deploy', 'review'])
  // Old bots carry neither field and stay unrestricted.
  const steward = api.listRoles().find(role => role.id === 'steward')
  assert.equal(steward.mcp, null)
  assert.equal(steward.skills, null)
  // An explicit empty array is "none", not "all".
  api.saveRole({ id: 'none', prompt: 'x', mcp: [], skills: [] })
  const none = api.listRoles().find(role => role.id === 'none')
  assert.deepEqual(none.mcp, [])
  assert.deepEqual(none.skills, [])
})

test('a bot MCP whitelist narrows its tool policy and leaves other bots alone', async () => {
  const seen = []
  const main = fakeAgent(MAIN, filter => { seen.push(filter); return () => {} })
  const other = fakeAgent('other')
  const { api } = await boot({
    agents: new Map([[MAIN, main], ['other', other]]),
    mcpManager: { list: () => [{ name: 'codegraph' }, { name: 'memory' }] },
    toolDefinitions: ['bash', 'edit', 'mcp__codegraph__query', 'mcp__memory__recall'],
  })
  api.saveRole({ id: 'coder', prompt: 'x', mcp: ['memory'] })
  api.bindRole(MAIN, 'coder')
  assert.deepEqual(seen.at(-1), { deny: ['mcp__codegraph__query'] })

  // MCP selection is authoritative for MCP tools: a tool allow list now only
  // lists ordinary tools, and the allowed MCP tools are admitted explicitly.
  // A legacy allow list that still carries MCP names cannot restrict them.
  api.saveRole({ id: 'coder', prompt: 'x', allow: ['bash', 'mcp__codegraph__query', 'mcp__memory__recall'], mcp: ['memory'] })
  assert.deepEqual(seen.at(-1), { allow: ['bash', 'mcp__memory__recall'] })

  // An ordinary-tool allow list is widened by every MCP tool the MCP
  // selection permits (here: everything, because mcp is null).
  api.saveRole({ id: 'coder', prompt: 'x', allow: ['bash'] })
  assert.deepEqual(seen.at(-1), { allow: ['bash', 'mcp__codegraph__query', 'mcp__memory__recall'] })

  // An ordinary-tool deny list is combined with the blocked MCP tools.
  api.saveRole({ id: 'coder', prompt: 'x', deny: ['edit', 'mcp__memory__recall'], mcp: ['memory'] })
  assert.deepEqual(seen.at(-1), { deny: ['edit', 'mcp__codegraph__query'] })

  // Denying an MCP tool has no effect when the MCP selection allows its
  // server; an MCP-free deny list is not installed at all.
  api.saveRole({ id: 'coder', prompt: 'x', deny: ['mcp__memory__recall'], mcp: ['memory'] })
  assert.deepEqual(seen.at(-1), { deny: ['mcp__codegraph__query'] })
  const afterMcpOnlyDeny = seen.length
  api.saveRole({ id: 'coder', prompt: 'x', deny: ['mcp__memory__recall'], mcp: null })
  assert.equal(seen.length, afterMcpOnlyDeny, 'an MCP-only deny list imposes no tool restriction')

  // An allow list whose ordinary-tool part is empty stays an explicit empty
  // allow (nothing inherited) instead of turning into no restriction.
  api.saveRole({ id: 'coder', prompt: 'x', allow: ['mcp__codegraph__query'], mcp: [] })
  assert.deepEqual(seen.at(-1), { allow: [] })

  // Explicit none blocks every MCP tool but no ordinary tool.
  api.saveRole({ id: 'coder', prompt: 'x', mcp: [] })
  assert.deepEqual(seen.at(-1), { deny: ['mcp__codegraph__query', 'mcp__memory__recall'] })

  // Unrestricted (null) lifts the restriction (no new filter is installed).
  const before = seen.length
  api.saveRole({ id: 'coder', prompt: 'x', mcp: null })
  assert.equal(seen.length, before)
})

test('binding one bot never restricts another session', async () => {
  const mainSeen = []
  const otherSeen = []
  const main = fakeAgent(MAIN, filter => { mainSeen.push(filter); return () => {} })
  const other = fakeAgent('other', filter => { otherSeen.push(filter); return () => {} })
  const { api } = await boot({
    agents: new Map([[MAIN, main], ['other', other]]),
    mcpManager: { list: () => [{ name: 'codegraph' }] },
    toolDefinitions: ['bash', 'mcp__codegraph__query'],
  })
  api.saveRole({ id: 'coder', prompt: 'x', mcp: [] })
  api.bindRole(MAIN, 'coder')
  assert.deepEqual(mainSeen.at(-1), { deny: ['mcp__codegraph__query'] })
  assert.deepEqual(otherSeen, [])
})

test('a bot skills whitelist hides the others only in its bound sessions', async () => {
  const skills = fakeSkillsCatalog(['alpha', 'beta', 'gamma'])
  const main = fakeAgent(MAIN)
  const other = fakeAgent('other')
  main.ctx.skills = skills.service.scoped(main)
  other.ctx.skills = skills.service.scoped(other)
  const { api } = await boot({ agents: new Map([[MAIN, main], ['other', other]]), skillsService: skills.service })
  api.saveRole({ id: 'dev', prompt: 'x', skills: ['alpha'] })
  api.bindRole(MAIN, 'dev')
  assert.equal(await api.applyRoleSkills(MAIN), 'applied')

  assert.deepEqual(await usableNames(skills, main), ['alpha'])
  assert.deepEqual(await usableNames(skills, other), ['alpha', 'beta', 'gamma'], 'other sessions keep the full catalog')
  const hidden = skills.layers.get(main).get('beta')
  assert.equal(hidden.invocation.modelInvocable, false)
  assert.equal(hidden.invocation.userInvocable, false)

  // Editing the whitelist swaps the hidden set on the next application.
  api.saveRole({ id: 'dev', prompt: 'x', skills: ['beta'] })
  assert.equal(await api.applyRoleSkills(MAIN), 'applied')
  assert.deepEqual(await usableNames(skills, main), ['beta'])
  assert.equal(skills.layers.get(main).has('alpha'), true)
  assert.equal(skills.layers.get(main).has('gamma'), true)

  // null = unrestricted: every hidden stub is disposed.
  api.saveRole({ id: 'dev', prompt: 'x', skills: null })
  assert.equal(await api.applyRoleSkills(MAIN), 'all')
  assert.deepEqual(await usableNames(skills, main), ['alpha', 'beta', 'gamma'])
  assert.equal(skills.layers.get(main)?.size ?? 0, 0)

  // An empty whitelist hides every discovered skill.
  api.saveRole({ id: 'dev', prompt: 'x', skills: [] })
  assert.equal(await api.applyRoleSkills(MAIN), 'applied')
  assert.deepEqual(await usableNames(skills, main), [])

  // Unbinding lifts the restriction; the skill service stays the source of truth.
  api.bindRole(MAIN, '')
  assert.equal(await api.applyRoleSkills(MAIN), 'unbound')
  assert.deepEqual(await usableNames(skills, main), ['alpha', 'beta', 'gamma'])
})

test('a bot skill selection fails closed when the host has no skills service', async () => {
  const main = fakeAgent(MAIN)
  const { api } = await boot({ agents: new Map([[MAIN, main]]) })
  api.saveRole({ id: 'dev', prompt: 'x', skills: ['alpha'] })
  api.bindRole(MAIN, 'dev')
  assert.equal(await api.applyRoleSkills(MAIN), 'failed')
  assert.match(api.status().lastRoleError ?? '', /skills service unavailable/)
})

test('a wake session applies the assignee bot\'s skill selection before the first turn', async () => {
  const skills = fakeSkillsCatalog(['alpha', 'beta'])
  const { api, agents } = await boot({ config: { agentLoadDefault: 1 }, skillsService: skills.service })
  api.saveRole({ id: 'dev', prompt: 'work', load: 1, skills: ['alpha'] })
  await api.emit({
    source: 'workbench', type: 'issue.created', partition: 'issue:skill-1',
    subject: { kind: 'issue', id: 'skill-1' },
    payload: { issueId: 'skill-1', title: 'skill probe', body: '', by: 'human' },
  })
  await api.emit({
    source: 'workbench', type: 'issue.assigned', partition: 'issue:skill-1',
    subject: { kind: 'issue', id: 'skill-1' },
    payload: { issueId: 'skill-1', assignee: 'dev', by: 'human' },
  })
  await api.pumpNow()
  const issue = api.getIssue('skill-1')
  assert.equal(issue.state, 'in_progress')
  const agent = agents.get(issue.leadSessionId)
  assert.ok(agent !== undefined)
  assert.deepEqual(await usableNames(skills, agent), ['alpha'])
})

test('both panel dictionaries carry the new MCP/skills labels', () => {
  for (const lang of ['en', 'zh']) {
    for (const key of ['roleMcp', 'roleMcpHint', 'roleMcpEmpty', 'roleSkills', 'roleSkillsHint', 'roleSkillsEmpty', 'roleAccessNeedsRestart', 'roleToolsMcpNote', 'toolsGroupWorkbench', 'toolsGroupFiles', 'toolsGroupAgents', 'toolsGroupPlanning', 'toolsGroupJobs', 'toolsGroupMcpResources', 'toolsGroupMisc', 'toolsGroupOther']) {
      assert.equal(typeof DICTS[lang][key], 'string', `${lang}.${key}`)
      assert.notEqual(DICTS[lang][key], '', `${lang}.${key}`)
    }
  }
})
