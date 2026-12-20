import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk } from '../helpers/client-chunks.mjs'

/**
 * Load `client.js` with a React stub that builds the element tree so RoleBody
 * can be called and its rendered tool grid inspected (same harness idea as
 * compose-drawer.test.js). The pure helpers are tested on the same bundle.
 */
function loadClientBundle() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: value => ({ current: value }),
    useEffect: () => {},
    useSyncExternalStore: (subscribe, get) => get(),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  assert.ok(captured !== undefined, 'client bundle must call __ModuleLoader__.load')
  return captured.factory(require)
}

const client = loadClientBundle()
const core = client.core

const TOOLS = [
  'apply_patch', 'bash', 'edit', 'write', 'read', 'glob', 'grep',
  'subagent', 'subagent_fork', 'send_message', 'team_task_create',
  'create_goal', 'schedule_list', 'job_output', 'list_mcp_resources', 'read_mcp_resource',
  'skill', 'plugin_manager', 'baton_bot_list', 'webfetch',
  'mcp__memory__recall', 'mcp__codegraph__query',
]

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.children ?? node.props?.children)
}

function collect(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  collect(node.children ?? node.props?.children, predicate, out)
  return out
}

test('MCP-managed tools are excluded from the tool policy and the rest are grouped', () => {
  assert.equal(core.isMcpTool('mcp__memory__recall'), true)
  assert.equal(core.isMcpTool('mcp__codegraph__query'), true)
  assert.equal(core.isMcpTool('list_mcp_resources'), false)
  assert.equal(core.isMcpTool('baton_bot_list'), false)
  assert.equal(core.isMcpTool(undefined), false)

  assert.deepEqual(core.policyTools(TOOLS), TOOLS.filter(name => !name.startsWith('mcp__')))

  const groups = core.toolGroups(TOOLS)
  assert.deepEqual(groups.map(group => group.id), [
    'toolsGroupWorkbench', 'toolsGroupFiles', 'toolsGroupAgents', 'toolsGroupPlanning',
    'toolsGroupJobs', 'toolsGroupMcpResources', 'toolsGroupMisc', 'toolsGroupOther',
  ])
  const merged = groups.flatMap(group => group.tools)
  assert.equal(merged.length, TOOLS.length - 2, 'every ordinary tool appears exactly once')
  assert.equal(new Set(merged).size, merged.length)
  for (const name of merged) assert.equal(name.startsWith('mcp__'), false)
  assert.deepEqual(groups.find(group => group.id === 'toolsGroupFiles').tools, ['apply_patch', 'bash', 'edit', 'glob', 'grep', 'read', 'write'])
  assert.deepEqual(groups.find(group => group.id === 'toolsGroupOther').tools, ['webfetch'], 'unknown future tools remain selectable')
  assert.deepEqual(groups.find(group => group.id === 'toolsGroupWorkbench').tools, ['baton_bot_list'])

  // An ordinary-only list has no "other" bucket when everything is classified.
  assert.equal(core.toolGroups(['bash', 'baton_bot_list']).some(group => group.id === 'toolsGroupOther'), false)
  assert.deepEqual(core.toolGroups(['mcp__x__y']), [], 'an MCP-only list leaves an empty tool grid')
  assert.deepEqual(core.toolGroups([]), [])
})

test('user-defined tool families get their own group by name prefix', () => {
  const groups = core.toolGroups(['jira_search', 'jira_create', 'webfetch', 'baton_bot_list', 'acme_alpha', 'acme_beta', 'acme_gamma'])
  assert.deepEqual(groups.map(group => group.id), ['toolsGroupWorkbench', 'family:acme_', 'family:jira_', 'toolsGroupOther'])
  assert.deepEqual(groups[1].tools, ['acme_alpha', 'acme_beta', 'acme_gamma'])
  assert.equal(groups[1].label, 'acme', 'the label is the shared prefix, shown literally rather than as a dictionary key')
  assert.equal(groups[2].label, 'jira')
  assert.deepEqual(groups[3].tools, ['webfetch'], 'a lone unknown tool is not a family')

  // Built-in rules win over a coincidental prefix.
  assert.deepEqual(core.toolGroups(['job_custom', 'job_other']).map(group => group.id), ['toolsGroupJobs'])
  // One unknown tool has no family.
  assert.deepEqual(core.toolGroups(['solo_tool']).map(group => group.id), ['toolsGroupOther'])
  // A user family is ordered after every built-in bucket and before "other".
  const mixed = core.toolGroups(['zzz_one', 'zzz_two', 'bash', 'webfetch'])
  assert.deepEqual(mixed.map(group => group.id), ['toolsGroupFiles', 'family:zzz_', 'toolsGroupOther'])
})

test('the bot editor renders grouped ordinary tools and never an MCP tool checkbox', () => {
  const role = { id: 'dev', name: 'Dev', prompt: 'do the work', allow: [], deny: [] }
  const state = {
    busy: false, issues: [], roles: [role], models: [], skills: [], mcpServers: ['memory', 'codegraph'],
    tools: core.policyTools(TOOLS),
    roleDraft: { ...core.roleDraftPolicy(role, core.policyTools(TOOLS)), id: 'dev', name: 'Dev', prompt: 'do the work', model: '', load: '' },
  }
  const tree = core.RoleBody({ t: key => key, state, remote: {} })
  assert.notEqual(tree, null)

  const groups = collect(tree, node => node.props?.className === 'wb-tool-group')
  const titles = groups.map(group => textOf(group).slice(0, 40))
  assert.ok(titles.some(title => title.startsWith('toolsGroupWorkbench · 1')), 'workbench tools have their own bucket')
  assert.ok(titles.some(title => title.startsWith('toolsGroupOther · 1')), 'unknown tools stay available')

  // MCP server and skill ticks reuse `.wb-check`; the tool grid is the labels
  // inside the group wrappers only.
  const checks = groups.flatMap(group => collect(group, node => node.props?.className === 'wb-check'))
    .filter(node => typeof node.type === 'string' && node.type === 'label')
  const names = checks.map(textOf).sort()
  assert.deepEqual(names, [...core.policyTools(TOOLS)].sort(), 'the grid lists exactly the ordinary tools')
  assert.equal(names.some(name => name.startsWith('mcp__')), false)
  assert.equal(collect(tree, node => node.props?.className === 'wb-checks wb-tool-checks').length, groups.length)

  const hints = collect(tree, node => node.type === 'p' && typeof node.props?.className === 'string' && node.props.className.split(' ').includes('wb-hint'))
    .map(textOf)
  assert.ok(hints.includes('roleToolsMcpNote'), 'the card explains that MCP tools are controlled by the MCP selection')

  // Redesigned basics: profile hero (avatar + stacked identity fields), the
  // prompt in its own field, and every resource card using the shared header
  // row with a count pill and the bulk actions at the right.
  const hero = collect(tree, node => node.props?.className === 'wb-role-hero')
  assert.equal(hero.length, 1)
  assert.equal(collect(hero[0], node => node.type === 'input').length, 1, 'only the name is an input; the id is a compact read-only line')
  assert.equal(textOf(collect(hero[0], node => node.props?.className === 'wb-role-idline')[0]).includes('dev'), true)
  assert.equal(collect(tree, node => node.type === 'input' && node.props?.value === 'dev').length, 0, 'the id no longer takes an input row')
  assert.equal(collect(hero[0], node => node.props?.className === 'wb-avatar-pick').length, 1, 'the avatar picker sits in the hero')
  assert.equal(collect(hero[0], node => node.props?.className === 'wb-btn wb-role-avatar-change').length, 1)
  assert.equal(collect(tree, node => node.props?.className === 'wb-grid wb-role-capacity').length, 1)
  const caps = collect(tree, node => node.props?.className === 'wb-role-cap')
  assert.equal(caps.length, 2)
  assert.deepEqual(caps.map(cap => collect(cap, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes('wb-hint')).map(textOf)), [['roleLoadHint'], ['roleModelHint']],
    'each caption sits under its own control')
  assert.equal(collect(tree, node => node.props?.className === 'wb-role-divider').length, 1)
  const secHeads = collect(tree, node => node.props?.className === 'wb-role-sec-head')
  assert.equal(secHeads.length, 3, 'MCP, Skills and tools share the header row')
  assert.equal(collect(tree, node => node.props?.className === 'wb-role-count').length, 3)
  assert.deepEqual(collect(tree, node => node.props?.className === 'wb-role-count').map(textOf), ['2', 'roleToolsNone', '20'])
  const promptArea = collect(tree, node => node.type === 'textarea')[0]
  assert.equal(promptArea.props.rows, 4, 'the prompt textarea has a comfortable default height and stays resizable')
})

test('the bot-editor redesign keeps the header row, hero and sticky action bar in the stylesheet', () => {
  const stylesheet = chunk('client.styles.js').stylesheet({
    BORDER: 'b', SURFACE: 's', RAISED: 'r', HOVER: 'h', SELECTED: 'x', MUTED: 'm', TEXT: 't', ACCENT: 'a',
  })
  assert.match(stylesheet, /\.wb-role \.wb-card\{padding:18px 20px;margin:0;border:1px solid [^;]+;border-radius:14px;background:r\}/)
  assert.match(stylesheet, /\.wb-role-hero\{display:flex;align-items:flex-start;gap:20px;/)
  assert.match(stylesheet, /\.wb-role-hero-fields\{[^}]*max-width:360px\}/)
  assert.match(stylesheet, /\.wb-role \.wb-grid\.wb-role-capacity\{grid-template-columns:minmax\(200px,260px\) minmax\(220px,340px\)/)
  assert.match(stylesheet, /\.wb-role \.wb-role-sec-head\{display:flex;align-items:center;justify-content:space-between/)
  assert.match(stylesheet, /\.wb-role \.wb-checks \.wb-check\{padding:5px 8px;border-radius:8px;/)
  assert.match(stylesheet, /\.wb-role-actions\{position:sticky;bottom:-20px;/)
})

test('saving the tool policy drops legacy MCP names and lets the MCP selection win', () => {
  const tools = ['bash', 'edit']
  // A deny list saved by the first version may name MCP tools: those names are
  // no longer part of the tool policy and must not be written back into deny.
  const denyDraft = core.changeRoleTools(
    core.roleDraftPolicy({ id: 'dev', allow: [], deny: ['mcp__memory__recall', 'old_tool'] }, tools),
    ['bash'], tools)
  assert.deepEqual(core.rolePolicyForSave(denyDraft, tools), { allow: [], deny: ['old_tool', 'edit'] })

  // An allow list keeps ordinary historical names but drops MCP names.
  const allowDraft = core.changeRoleTools(
    core.roleDraftPolicy({ id: 'dev', allow: ['bash', 'mcp__memory__recall', 'old_tool'], deny: [] }, tools),
    ['bash', 'edit'], tools)
  assert.deepEqual(core.rolePolicyForSave(allowDraft, tools), { allow: ['old_tool', 'bash', 'edit'], deny: [] })

  // Unchanged tools still round-trip the stored policy verbatim; the host
  // ignores MCP names there (applyRolePolicy is authoritative).
  const unchanged = core.roleDraftPolicy({ id: 'dev', allow: [], deny: ['mcp__memory__recall'] }, tools)
  assert.deepEqual(core.rolePolicyForSave(unchanged, tools), { allow: [], deny: ['mcp__memory__recall'] })
})

test('each tool group can be ticked or cleared as one and cards run MCP -> skills -> tools', () => {
  const role = { id: 'dev', name: 'Dev', prompt: 'x', allow: [], deny: [] }
  const tools = core.policyTools(TOOLS)
  const draft = { ...core.roleDraftPolicy(role, tools), id: 'dev', name: 'Dev', prompt: 'x', model: '', load: '' }
  const state = {
    busy: false, issues: [], roles: [role], models: [], skills: [], mcpServers: ['memory', 'codegraph'], tools,
    roleDraft: draft,
  }
  core.panel.set({ roleDraft: draft })
  let tree = core.RoleBody({ t: key => key, state, remote: {} })

  const cardTitles = collect(tree, node => node.props?.className === 'wb-card-title').map(textOf)
  const indexOfCard = prefix => cardTitles.findIndex(title => title.startsWith(prefix + ' ') || title === prefix)
  const mcpAt = indexOfCard('roleMcp')
  const toolsAt = indexOfCard('roleTools')
  const skillsAt = indexOfCard('roleSkills')
  assert.ok(mcpAt >= 0 && toolsAt >= 0 && skillsAt >= 0, 'all three cards are rendered')
  assert.ok(mcpAt < skillsAt && skillsAt < toolsAt, `cards must run MCP -> skills -> tools, got ${JSON.stringify(cardTitles)}`)
  assert.ok(indexOfCard('roleBasics') < mcpAt && indexOfCard('roleCapacity') < mcpAt)

  // The save/delete bar is sticky inside the scrolling role editor (CSS in
  // client.styles.js `.wb-role-actions`), so it stays visible on a long page.
  const actionBars = collect(tree, node => node.props?.className === 'wb-actions wb-role-actions')
  assert.equal(actionBars.length, 1, 'the role editor has its own sticky action bar')
  assert.ok(collect(actionBars[0], node => node.type === 'button').length >= 1, 'the sticky bar carries the save button')

  const groupsOf = renderTree => collect(renderTree, node => node.props?.className === 'wb-tool-group')
  const filesGroup = renderTree => groupsOf(renderTree).find(group => {
    const title = collect(group, node => node.props?.className === 'wb-tool-group-title')[0]
    return title !== undefined && textOf(title).startsWith('toolsGroupFiles')
  })
  const groupButton = group => collect(group, node => node.type === 'button' && typeof node.props?.className === 'string' && node.props.className.includes('wb-btn'))[0]

  let files = filesGroup(tree)
  assert.ok(files !== undefined, 'the files group is present')
  assert.equal(textOf(groupButton(files)), 'roleToolsClear', 'a fully ticked group offers to clear itself')
  groupButton(files).props.onClick()
  let allow = core.panel.get().roleDraft.allow
  const fileTools = ['apply_patch', 'bash', 'edit', 'glob', 'grep', 'read', 'write']
  assert.deepEqual(fileTools.filter(name => allow.includes(name)), [], 'the whole files group is cleared')
  assert.equal(allow.length, tools.length - fileTools.length)
  assert.equal(allow.includes('baton_bot_list'), true, 'other groups are untouched')

  // The next render starts from the cleared draft: the same button now ticks the group back.
  state.roleDraft = core.panel.get().roleDraft
  tree = core.RoleBody({ t: key => key, state, remote: {} })
  files = filesGroup(tree)
  assert.equal(textOf(groupButton(files)), 'roleToolsAll', 'a partially ticked group offers to tick itself')
  groupButton(files).props.onClick()
  allow = core.panel.get().roleDraft.allow
  assert.deepEqual(allow, tools, 'the whole group is ticked again and nothing else changed')
})

test('new bot ids are generated and skip ids already in the roster', () => {
  const { newRoleId } = core
  assert.equal(newRoleId([], () => 0), 'bot-00000000')
  assert.match(newRoleId([]), /^bot-[0-9a-z]{8}$/)
  assert.notEqual(newRoleId([{ id: 'bot-00000000' }], () => 0), 'bot-00000000', 'a taken id forces another roll')
  const ids = new Set(Array.from({ length: 50 }, () => newRoleId([])))
  assert.equal(ids.size, 50, 'generated ids do not repeat')
})

test('the bot editor shows the generated id compactly and the list footer opens a new draft', () => {
  const role = { id: 'dev', name: 'Dev', prompt: 'x', allow: [], deny: [] }
  const tools = core.policyTools(TOOLS)
  const draft = { id: 'dev', name: 'Dev', prompt: 'x', ...core.roleDraftPolicy(role, tools), model: '', load: '' }
  const base = { busy: false, issues: [], roles: [role], models: [], skills: [], mcpServers: [], tools, roleDraft: draft, roleId: 'dev', workspaceOptions: [] }
  core.panel.set({ roleDraft: draft })
  const tree = core.RoleBody({ t: key => key, state: base, remote: {} })

  const idInputs = collect(tree, node => node.type === 'input' && node.props?.value === 'dev')
  assert.equal(idInputs.length, 0, 'the id is no longer a full input row')
  const idLine = collect(tree, node => node.props?.className === 'wb-role-idline')[0]
  assert.ok(idLine !== undefined, 'the id stays visible as a compact line')
  assert.ok(textOf(idLine).includes('dev'))

  core.panel.set({ tab: 'roles', roles: [role], roleDraft: draft, roleId: 'dev', tools, issues: [], models: [], skills: [], mcpServers: [], workspaceOptions: [], status: { counts: {} } })
  const page = core.WorkbenchPage({ t: key => key, remote: {}, shell: undefined })
  const newButton = collect(page, node => node.type === 'button' && String(node.props?.className ?? '').includes('wb-role-new'))[0]
  assert.ok(newButton !== undefined, 'the bot list has a New bot button')
  assert.equal(textOf(newButton), '＋ roleNew')
  const listColumn = collect(page, node => node.props?.className === 'wb-list')[0]
  assert.ok(collect(listColumn, node => node === newButton).length === 1, 'the button lives under the bot list, not in the editor')
  assert.equal(collect(tree, node => node.type === 'button' && String(node.props?.className ?? '').includes('wb-role-new')).length, 0)
  newButton.props.onClick()
  const next = core.panel.get()
  assert.equal(next.roleId, '', 'no roster row is selected for the new draft')
  assert.equal(next.roleDraft.name, '')
  assert.equal(next.roleDraft.prompt, '')
  assert.equal(next.roleDraft.scope, 'global')
  assert.match(next.roleDraft.id, /^bot-[0-9a-z]{8}$/)
  assert.notEqual(next.roleDraft.id, 'dev', 'a new draft gets its own generated id')
})

test('a new bot picks global or a project, and an existing bot can be disabled', () => {
  const globalRole = { id: 'bot-a', name: 'A', prompt: 'p', allow: [], deny: [], scope: 'global', disabled: false }
  const projectRole = {
    id: 'bot-p', name: 'P', prompt: 'p', allow: [], deny: [], scope: 'project',
    workspaceId: 'ws-a', workspaceTitle: 'Alpha', workspacePath: '/tmp/alpha', disabled: true,
  }
  const tools = core.policyTools(TOOLS)
  const workspaceOptions = [
    { id: 'ws-a', title: 'Alpha', path: '/tmp/alpha' },
    { id: 'ws-b', title: 'Beta', path: '/tmp/beta' },
  ]
  const newDraft = core.newRoleDraft([globalRole, projectRole], tools)
  const state = {
    busy: false, issues: [], roles: [globalRole, projectRole], tools, models: [], skills: [], mcpServers: [],
    roleDraft: newDraft, roleId: '', workspaceOptions,
  }
  core.panel.set({ roleDraft: newDraft })
  let tree = core.RoleBody({ t: key => key, state, remote: {} })
  const select = collect(tree, node => node.props?.className === 'wb-role-scope-select')[0]
  assert.ok(select !== undefined, 'a new bot has a scope picker')
  const options = collect(select, node => node.type === 'option')
  assert.deepEqual(options.map(option => option.props.value), ['', 'ws-a', 'ws-b'])
  assert.equal(textOf(options[0]), 'roleScopeGlobal')
  assert.equal(textOf(options[1]), 'roleScopeProject · Alpha')
  select.props.onChange({ target: { value: 'ws-a' } })
  let draft = core.panel.get().roleDraft
  assert.equal(draft.scope, 'project', 'picking a project marks the draft as project-level')
  assert.equal(draft.workspace, 'ws-a')
  assert.equal(draft.id, newDraft.id, 'the scope change keeps the generated id')

  // Existing bots: fixed scope shown as a pill, never as an editable picker.
  const projectDraft = {
    ...core.roleDraftPolicy(projectRole, tools), id: projectRole.id, name: projectRole.name,
    prompt: projectRole.prompt, model: '', load: 0,
  }
  core.panel.set({ roleDraft: projectDraft })
  tree = core.RoleBody({ t: key => key, state: { ...state, roleDraft: projectDraft, roleId: projectRole.id }, remote: {} })
  assert.equal(collect(tree, node => node.props?.className === 'wb-role-scope-select').length, 0)
  const read = collect(tree, node => node.props?.className === 'wb-role-scope-read')[0]
  assert.ok(read !== undefined)
  assert.ok(textOf(read).includes('roleProject · Alpha'), 'the fixed scope names the project')
  const toggle = collect(tree, node => node.props?.className === 'wb-role-disabled')[0]
  assert.ok(toggle !== undefined)
  const checkbox = collect(toggle, node => node.type === 'input' && node.props?.type === 'checkbox')[0]
  assert.equal(checkbox.props.checked, true, 'a disabled bot shows a ticked toggle')
  checkbox.props.onChange({ target: { checked: false } })
  assert.equal(core.panel.get().roleDraft.disabled, false, 'unticking re-enables the bot in the draft')
  assert.equal(core.panel.get().roleDraft.scope, 'project', 'the scope survives the toggle')
})

test('the bot list badges each bot as global or project and marks disabled ones', () => {
  const globalRole = { id: 'bot-g', name: 'G', prompt: 'p', allow: [], deny: [], scope: 'global', disabled: false }
  const projectRole = {
    id: 'bot-p', name: 'P', prompt: 'p', allow: [], deny: [], scope: 'project',
    workspaceId: 'ws-a', workspaceTitle: 'Alpha', workspacePath: '/tmp/alpha', disabled: true,
  }
  const tools = core.policyTools(TOOLS)
  core.panel.set({
    tab: 'roles', roles: [globalRole, projectRole], roleId: '', tools, issues: [], models: [], skills: [], mcpServers: [],
    workspaceOptions: [{ id: 'ws-a', title: 'Alpha', path: '/tmp/alpha' }], status: { counts: {} },
    roleDraft: core.newRoleDraft([globalRole, projectRole], tools),
  })
  const page = core.WorkbenchPage({ t: key => key, remote: {}, shell: undefined })
  const rows = collect(page, node => node.props?.className === 'wb-row')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].props['data-disabled'], false)
  assert.equal(rows[1].props['data-disabled'], true)
  assert.ok(textOf(rows[0]).includes('roleGlobal'), 'global bots say so')
  assert.ok(textOf(rows[1]).includes('roleProject · Alpha'), 'project bots name their project')
  assert.ok(textOf(rows[1]).includes('roleDisabledOn'), 'disabled bots are marked in the list')
})
