/*
 * Browser half: the issue panel.
 *
 * A bundle, not a module: no `import`, no host imports, only modules the host
 * freezes (`react`, `react-dom`). The wire
 * descriptors are mirrored from `wire.js` — `wire.test.js` compares both
 * copies, and `core.descriptorDrift()` reports a mismatch at runtime.
 */
window.__ModuleLoader__.load({
  id: 'dsh-baton-loop',
  factory(require) {
    const React = require('react')
    // Portals keep the compose drawer out of the panel's own stacking context.
    // Guarded: the host bundle always ships react-dom, but the node-side tests
    // stub `require` and a missing module must not break the whole panel.
    const ReactDom = (() => {
      try {
        return require('react-dom')
      } catch {
        return undefined
      }
    })()
    const h = React.createElement
    const PACKAGE = 'dsh-baton-loop'
    const NS = 'workbench.panel'
    // The page is a `main` panel: the sidebar owns the button that selects it,
    // so the panel key and the `sidebar.panellist` id must be the same string.
    const PANEL_ID = 'workbench'
    /** Where the row sits among the sidebar's global pages. */
    const PANEL_ORDER = 20
    // ---- wire mirror (keep in sync with wire.js) ----

    const RECORD = Object.freeze({ type: 'object', additionalProperties: true })
    const STRING = Object.freeze({ type: 'string' })
    const NUMBER = Object.freeze({ type: 'number' })
    const BOOLEAN = Object.freeze({ type: 'boolean' })
    const arg = (name, schema, description) => ({ name, schema, description })
    const optional = (name, schema, description) => ({ name, schema, description })

    /** Literal copy of `WORKBENCH_SPEC` in wire.js; `wire.test.js` deep-equals them. */
    const WORKBENCH_SPEC = Object.freeze([
      {
        method: 'status',
        description: 'Bus, projection, and ingress health for the panel header.',
        params: [],
        result: {
          type: 'object',
          properties: { ready: BOOLEAN, ingress: RECORD, counts: RECORD, deadLetters: NUMBER, dev: BOOLEAN },
          required: ['ready', 'ingress', 'counts', 'deadLetters'],
          additionalProperties: false,
        },
      },
      {
        method: 'agents',
        description: 'Live agents (sessions) with status, preset, project and team flag.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'teamTasks',
        description: 'Team board of one lead session: enabled flag plus its tasks.',
        params: [arg('sessionId', STRING, 'Lead session id.')],
        result: {
          type: 'object',
          properties: { enabled: BOOLEAN, items: { type: 'array', items: RECORD } },
          required: ['enabled', 'items'],
          additionalProperties: false,
        },
      },
      {
        method: 'tools',
        description: 'Global tool names a bot policy may name (for the picker).',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: STRING } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'mcpServers',
        description: 'MCP server names a bot may be limited to (mcpManager plus mcp__ tool namespaces).',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: STRING } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'models',
        description: 'Provider/model catalog for the bot model picker; empty when the host has no llm service.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'skills',
        description: 'Skills a bot may be limited to: name and description, from the host skill registry.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'bots',
        description: 'Bot registry: named bots with a prompt and an optional tool policy.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'botSave',
        description: 'Create or replace a bot. Pass tools as comma separated names in allow OR deny, never both.',
        params: [
          arg('id', STRING, 'Bot id.'),
          arg('name', STRING, 'Display name; empty falls back to the id.'),
          arg('prompt', STRING, 'Bot prompt: agent-scoped system prompt section when supported; legacy hosts prepend it to the first wake only.'),
          arg('allow', STRING, 'Comma separated tool allowlist; empty for none.'),
          arg('deny', STRING, 'Comma separated tool denylist; empty for none.'),
          arg('model', STRING, 'Optional provider/model override; empty for the default.'),
          arg('load', NUMBER, 'How many requirements this agent may run at once; 0 keeps the default.'),
          arg('avatar', STRING, 'One emoji or character for compact places; empty uses the name\'s first character.'),
          arg('mcp', STRING, 'JSON array of MCP server names this bot may use; empty means every server.'),
          arg('skills', STRING, 'JSON array of skill names this bot may use; empty means every skill.'),
          arg('disabled', BOOLEAN, 'true disables this bot: it leaves rosters and assignment and starts no new sessions (already running sessions continue).'),
          arg('scope', STRING, "'project' stores the bot in the workspace's .baton/bots.json; empty or 'global' keeps it in the local global registry."),
          arg('workspace', STRING, 'Workspace id or path for a project bot; ignored for a global bot.'),
        ],
        result: {
          type: 'object',
          properties: { bot: RECORD },
          required: ['bot'],
          additionalProperties: false,
        },
      },
      {
        method: 'botDelete',
        description: 'Remove a bot and every binding that named it.',
        params: [arg('id', STRING, 'Bot id.')],
        result: {
          type: 'object',
          properties: { removed: BOOLEAN },
          required: ['removed'],
          additionalProperties: false,
        },
      },
      {
        method: 'botBind',
        description: 'Bind a session to a bot (empty botId unbinds) and apply its tool policy now.',
        params: [
          arg('sessionId', STRING, 'Session to bind.'),
          arg('botId', STRING, 'Bot id; empty unbinds.'),
        ],
        result: {
          type: 'object',
          properties: { sessionId: STRING, botId: STRING, applied: STRING },
          required: ['sessionId', 'botId', 'applied'],
          additionalProperties: false,
        },
      },
      {
        method: 'roles',
        description: 'Role registry: named agents with a prompt and an optional tool policy.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'roleSave',
        description: 'Create or replace a role. Pass tools as comma separated names in allow OR deny, never both.',
        params: [
          arg('id', STRING, 'Role id.'),
          arg('name', STRING, 'Display name; empty falls back to the id.'),
          arg('prompt', STRING, 'Bot prompt: agent-scoped system prompt section when supported; legacy hosts prepend it to the first wake only.'),
          arg('allow', STRING, 'Comma separated tool allowlist; empty for none.'),
          arg('deny', STRING, 'Comma separated tool denylist; empty for none.'),
          arg('model', STRING, 'Optional provider/model override; empty for the default.'),
          arg('load', NUMBER, 'How many requirements this agent may run at once; 0 keeps the default.'),
          arg('avatar', STRING, 'One emoji or character for compact places; empty uses the name\'s first character.'),
          arg('mcp', STRING, 'JSON array of MCP server names this bot may use; empty means every server.'),
          arg('skills', STRING, 'JSON array of skill names this bot may use; empty means every skill.'),
          arg('disabled', BOOLEAN, 'true disables this bot: it leaves rosters and assignment and starts no new sessions (already running sessions continue).'),
          arg('scope', STRING, "'project' stores the bot in the workspace's .baton/bots.json; empty or 'global' keeps it in the local global registry."),
          arg('workspace', STRING, 'Workspace id or path for a project bot; ignored for a global bot.'),
        ],
        result: {
          type: 'object',
          properties: { role: RECORD },
          required: ['role'],
          additionalProperties: false,
        },
      },
      {
        method: 'roleDelete',
        description: 'Remove a role and every binding that named it.',
        params: [arg('id', STRING, 'Role id.')],
        result: {
          type: 'object',
          properties: { removed: BOOLEAN },
          required: ['removed'],
          additionalProperties: false,
        },
      },
      {
        method: 'roleBind',
        description: 'Bind a session to a role (empty roleId unbinds) and apply its tool policy now.',
        params: [
          arg('sessionId', STRING, 'Session to bind.'),
          arg('roleId', STRING, 'Role id; empty unbinds.'),
        ],
        result: {
          type: 'object',
          properties: { sessionId: STRING, roleId: STRING, applied: STRING },
          required: ['sessionId', 'roleId', 'applied'],
          additionalProperties: false,
        },
      },
      {
        method: 'createIssue',
        description: 'Create a requirement from the panel: title plus optional body, authored by the human.',
        params: [
          arg('title', STRING, 'One-line requirement title.'),
          arg('body', STRING, 'Requirement body, Markdown allowed; empty for none.'),
          arg('workspace', STRING, 'Project workspace id; empty for the configured working directory.'),
          arg('assignee', STRING, 'Bot to start on immediately; empty leaves the choice to automatic assignment.'),
          arg('autoAssign', BOOLEAN, 'Only when no bot is chosen: true lets automatic assignment claim it, false keeps it in the pool.'),
          arg('criteria', STRING, '验收标准 JSON 数组（[{text, command?}]）；空串表示没有。'),
          arg('useWorktree', BOOLEAN, 'Create a dedicated git worktree and branch for this requirement; false works directly on the current branch. Absent follows the project worktreeMode setting.'),
        ],
        result: {
          type: 'object',
          properties: { issue: RECORD },
          required: ['issue'],
          additionalProperties: false,
        },
      },
      {
        method: 'closeIssue',
        description: 'Close a requirement. An in-progress requirement that never self-submits blocks its owner slot, so closing is the release valve.',
        params: [
          arg('issueId', STRING, 'Requirement id.'),
          arg('note', STRING, 'Why it is closed; empty for none.'),
        ],
        result: {
          type: 'object',
          properties: { issue: RECORD },
          required: ['issue'],
          additionalProperties: false,
        },
      },
      {
        method: 'unblockIssue',
        description: 'Clear a block so the requirement returns to where it stopped: the queue, or in progress.',
        params: [
          arg('issueId', STRING, 'Requirement id.'),
          arg('note', STRING, 'What changed; empty for none.'),
        ],
        result: {
          type: 'object',
          properties: { issue: RECORD },
          required: ['issue'],
          additionalProperties: false,
        },
      },
      {
        method: 'assignIssue',
        description: 'Assign a requirement to an agent; it queues until that agent has a slot.',
        params: [
          arg('issueId', STRING, 'Requirement id.'),
          arg('assignee', STRING, 'Agent or preset name.'),
        ],
        result: RECORD,
      },
      {
        method: 'reviewIssue',
        description: 'Accept or reject a submitted requirement.',
        params: [
          arg('issueId', STRING, 'Requirement id.'),
          arg('verdict', STRING, 'accept or reject.'),
          arg('body', STRING, 'Review note; empty string for none.'),
          arg('override', BOOLEAN, 'true 时跳过证据校验（仅面板人工覆盖）。'),
        ],
        result: RECORD,
      },
      {
        method: 'worktreeStatus',
        description: 'Live merge readiness for one worktree requirement: local main-branch merge and PR/MR state.',
        params: [arg('issueId', STRING, 'Requirement id.')],
        result: RECORD,
      },
      {
        method: 'worktreeAction',
        description: 'Run one manual worktree action: merge (into the main branch), create-pr, or merge-pr.',
        params: [
          arg('issueId', STRING, 'Requirement id.'),
          arg('action', STRING, 'merge, create-pr or merge-pr.'),
        ],
        result: RECORD,
      },
      {
        method: 'workspaces',
        description: 'Projects (DSH workspaces) that own issues, with issue counts.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'workspaceOptions',
        description: 'Every DSH workspace the host knows (including ones with no issue yet), plus issue-only buckets.',
        params: [],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'settings',
        description: 'Global settings plus the overrides of one project (empty workspace = globals only).',
        params: [arg('workspace', STRING, 'Workspace id or path, or an empty string.')],
        result: RECORD,
      },
      {
        method: 'saveSettings',
        description: 'Save the global layer or one project layer; project values land in the workspace directory.',
        params: [
          arg('scope', STRING, 'global or project.'),
          arg('workspace', STRING, 'Workspace id or path for a project save; empty for global.'),
          arg('values', STRING, 'JSON object of the fields to save.'),
          arg('revision', STRING, 'Project revision returned by settings; empty for global.'),
        ],
        result: RECORD,
      },
      {
        method: 'stages',
        description: 'One project\'s stage flow file: raw text, parsed definitions, validation error and revision.',
        params: [arg('workspace', STRING, 'Workspace id or path.')],
        result: RECORD,
      },
      {
        method: 'saveStages',
        description: 'Validate and save one project\'s stage flow file under a revision check.',
        params: [
          arg('workspace', STRING, 'Workspace id or path.'),
          arg('text', STRING, 'Complete .baton/stages.json body.'),
          arg('revision', STRING, 'Revision returned by stages.'),
        ],
        result: RECORD,
      },
      {
        method: 'listIssues',
        description: 'Issues for the board, newest first.',
        params: [
          optional('limit', NUMBER, 'Page size, default 50.'),
          optional('workspace', STRING, 'Project key to list; empty lists every project.'),
        ],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
          required: ['items', 'total'],
          additionalProperties: false,
        },
      },
      {
        method: 'getIssue',
        description: 'One issue with its comment stream and wake decisions.',
        params: [arg('issueId', STRING, 'Issue id.')],
        result: {
          type: 'object',
          properties: { issue: RECORD, comments: { type: 'array', items: RECORD }, decisions: { type: 'array', items: RECORD } },
          required: ['issue', 'comments', 'decisions'],
          additionalProperties: false,
        },
      },
      {
        method: 'addComment',
        description: 'Append a comment as a human; the bus decides whether that wakes an agent.',
        params: [arg('issueId', STRING, 'Issue id.'), arg('body', STRING, 'Comment text.')],
        result: RECORD,
      },
    {
      method: 'updateIssue',
      description: 'Rewrite a requirement title or body as a human; an empty title keeps the current one.',
      params: [
        arg('issueId', STRING, 'Issue id.'),
        arg('title', STRING, 'New title, or an empty string to keep it.'),
        arg('body', STRING, 'New body text.'),
      ],
      result: RECORD,
    },
      {
        method: 'setCriteria',
        description: 'Replace a requirement\'s acceptance criteria; separate from the body so an edit cannot truncate it.',
        params: [
          arg('issueId', STRING, 'Issue id.'),
          arg('criteria', STRING, 'Acceptance criteria as a JSON array ([{text, command?}]); an empty array clears them.'),
        ],
        result: RECORD,
      },
      {
        method: 'dispatchTask',
        description: 'Dispatch a task; an empty issueId dispatches outside any issue.',
        params: [
          arg('prompt', STRING, 'Instruction for the worker.'),
          arg('mode', STRING, 'reuse or fresh.'),
          arg('issueId', STRING, 'Issue the task belongs to, or an empty string.'),
        ],
        result: RECORD,
      },
      {
        method: 'busTail',
        description: 'Newest bus events, for the panel audit strip.',
        params: [optional('limit', NUMBER, 'How many events, default 20.')],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'listEvents',
        description: 'Bus events with their actor, project and wake outcome, newest first.',
        params: [
          optional('limit', NUMBER, 'Page size, default 100 (max 200).'),
          optional('workspace', STRING, 'Project key to list; empty lists every project.'),
          optional('before', NUMBER, 'Only events older than this seq, for the next page.'),
        ],
        result: {
          type: 'object',
          properties: {
            items: { type: 'array', items: RECORD },
            total: NUMBER,
            hasMore: BOOLEAN,
            projects: { type: 'array', items: RECORD },
          },
          required: ['items', 'total', 'hasMore', 'projects'],
          additionalProperties: false,
        },
      },
      {
        method: 'flows',
        description: 'State and event model definitions: states, events, triggers, consumers and the designed transitions.',
        params: [optional('workspace', STRING, 'Project key for a future per-project model override; empty uses the built-in model.')],
        result: RECORD,
      },
      {
        method: 'listDecisions',
        description: 'Wake decisions, including suppressed ones when asked.',
        params: [optional('limit', NUMBER, 'How many rows, default 20.'), optional('includeSuppressed', BOOLEAN, 'Include gates that stopped a wake.')],
        result: {
          type: 'object',
          properties: { items: { type: 'array', items: RECORD } },
          required: ['items'],
          additionalProperties: false,
        },
      },
      {
        method: 'restartHost',
        description: 'Restart this DSH host process so host-half edits load; linked development installs only.',
        params: [arg('port', NUMBER, 'Port the panel was served from; the replacement waits until it is free.')],
        result: {
          type: 'object',
          properties: { restarted: BOOLEAN, reason: STRING },
          required: ['restarted', 'reason'],
          additionalProperties: false,
        },
      },
    ])

    function strictCodec(typeSymbol, jsonSchema) {
      return { mode: 'strict', typeSymbol, jsonSchema, create: () => ({ parse: value => value }) }
    }

    function descriptor(row) {
      return {
        id: `dsh-baton-loop#workbench/${row.method}`,
        service: 'workbench',
        namespace: 'workbench',
        method: row.method,
        invocation: { kind: 'direct' },
        parameters: row.params.map(parameter => ({
          name: parameter.name,
          wire: parameter.name,
          source: 'json',
          description: parameter.description,
          codec: strictCodec(`dsh-baton-loop/types#${row.method}.${parameter.name}`, parameter.schema),
        })),
        result: strictCodec(`dsh-baton-loop/types#${row.method}.result`, row.result),
        sourceLocation: { file: 'wire.js', line: 1, column: 1 },
      }
    }

    const WORKBENCH_INVOCATIONS = WORKBENCH_SPEC.map(descriptor)
    const WORKBENCH_REMOTE = Object.freeze({ package: PACKAGE, descriptors: WORKBENCH_INVOCATIONS })

    /**
     * Unwrap one gateway result: success is `{ ok: true, value }`, failure is
     * `{ ok: false, error }` — the panel needs the message, not the envelope.
     */
    async function callRpc(pending) {
      const result = await pending
      if (result === null || typeof result !== 'object' || !('ok' in result)) return result
      if (result.ok !== true) {
        const code = result.error?.code ?? 'remote'
        const message = result.error?.message ?? 'call failed'
        throw new Error(`${code}: ${message}`)
      }
      return result.value
    }

    // A reloaded client can briefly talk to an older host. Only an explicit
    // gateway rejection before invocation permits retrying a mutating call.
    async function botRpc(remote, method, legacy, ...args) {
      if (typeof remote[method] !== 'function') return await callRpc(remote[legacy](...args))
      try {
        return await callRpc(remote[method](...args))
      } catch (error) {
        const missing = `gateway/invocation-unavailable: typert gateway: workbench/${method}: no active Remote method exports this endpoint`
        if (messageOf(error) !== missing) throw error
        return await callRpc(remote[legacy](...args))
      }
    }

    const BOT_ROLE_ALIASES = Object.freeze({ wb_role_list: 'baton_bot_list', wb_role_save: 'baton_bot_save', wb_role_bind: 'baton_bot_bind' })
    const canonicalBotTool = name => Object.hasOwn(BOT_ROLE_ALIASES, name) ? BOT_ROLE_ALIASES[name] : typeof name === 'string' && name.startsWith('wb_') ? `baton_${name.slice(3)}` : name
    function sameBotTool(a, b) { return canonicalBotTool(a) === canonicalBotTool(b) }

    /** Tool names the tool policy edits: MCP-managed tools follow MCP selection. */
    function isMcpTool(name) {
      return typeof name === 'string' && name.startsWith('mcp__')
    }

    /** The ordinary (non-MCP) tools a bot's allow/deny list applies to. */
    function policyTools(tools) {
      return (Array.isArray(tools) ? tools : [])
        .filter(name => typeof name === 'string' && name !== '' && !isMcpTool(name))
    }

    // Explicit buckets for the built-in tools so the list is readable without
    // showing an option it does not control (MCP tools are never listed here).
    const TOOL_GROUP_RULES = [
      ['toolsGroupWorkbench', ['baton_']],
      ['toolsGroupFiles', ['bash', 'edit', 'write', 'read', 'read_image', 'apply_patch', 'glob', 'grep', 'enter_worktree', 'exit_worktree']],
      ['toolsGroupAgents', ['subagent', 'subagent_fork', 'send_message', 'list_agents', 'wait_agent', 'list_subagent_models', 'workflow', 'team_task_']],
      ['toolsGroupPlanning', ['create_goal', 'get_goal', 'update_goal', 'todo_write', 'schedule_']],
      ['toolsGroupJobs', ['job_']],
      ['toolsGroupMcpResources', ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']],
      ['toolsGroupMisc', ['skill', 'present', 'ask_user_question', 'plugin_manager', 'cordis_inspect']],
    ]

    /**
     * Group the ordinary tool names for the bot editor. Tokens ending in `_`
     * are prefixes (`baton_`, `team_task_`, `schedule_`, `job_`); the rest match a
     * whole name. Anything unknown lands in "other", so new host tools stay
     * selectable even before the rules know about them.
     */
    function toolGroups(tools) {
      const names = [...new Set(policyTools(tools))].sort()
      const groups = []
      const rest = new Set(names)
      for (const [id, tokens] of TOOL_GROUP_RULES) {
        const matched = names.filter(name => tokens.some(token => token.endsWith('_') ? name.startsWith(token) : name === token))
        if (matched.length === 0) continue
        for (const name of matched) rest.delete(name)
        groups.push({ id, tools: matched })
      }
      // The host exposes no category metadata (a tool definition is only
      // name/description/parameters/...), so tools the built-in rules do not
      // know are grouped by their name family: the first `_`-separated token
      // when at least two of them share it (e.g. jira_create + jira_search ->
      // "jira"). A lone unknown tool is not a family and stays in "other".
      const families = new Map()
      for (const name of rest) {
        const cut = name.indexOf('_')
        if (cut <= 0) continue
        const prefix = name.slice(0, cut + 1)
        if (!families.has(prefix)) families.set(prefix, [])
        families.get(prefix).push(name)
      }
      for (const prefix of [...families.keys()].sort()) {
        const family = families.get(prefix)
        if (family.length < 2) continue
        for (const name of family) rest.delete(name)
        groups.push({ id: `family:${prefix}`, label: prefix.slice(0, -1), tools: family })
      }
      if (rest.size > 0) groups.push({ id: 'toolsGroupOther', tools: [...rest] })
      return groups
    }

    function selectedTools(role, tools) {
      const allow = Array.isArray(role?.allow) ? role.allow : []
      const deny = Array.isArray(role?.deny) ? role.deny : []
      return tools.filter(name => allow.length > 0
        ? allow.some(item => sameBotTool(item, name))
        : !deny.some(item => sameBotTool(item, name)))
    }

    /** Tools matching a search phrase, case-insensitive; an empty phrase keeps the whole list. */
    function filterToolNames(names, query) {
      const list = Array.isArray(names) ? names : []
      const needle = String(query ?? '').trim().toLowerCase()
      return needle === '' ? list : list.filter(name => String(name).toLowerCase().includes(needle))
    }

    function deniedTools(draft, tools) {
      const selected = Array.isArray(draft?.allow) ? draft.allow : []
      const unknown = (Array.isArray(draft?.deny) ? draft.deny : [])
        .filter(name => !tools.some(item => sameBotTool(item, name)) && !isMcpTool(name))
      return [...new Set([...unknown, ...tools.filter(name => !selected.some(item => sameBotTool(item, name)))])]
    }

    /** Workspace key the editor's scope select uses for a project bot. */
    function roleWorkspaceKey(role) {
      if (typeof role?.workspaceId === 'string' && role.workspaceId !== '') return role.workspaceId
      if (typeof role?.workspacePath === 'string' && role.workspacePath !== '') return role.workspacePath
      return ''
    }

    function roleDraftPolicy(role, tools) {
      const mcp = Array.isArray(role?.mcp) ? [...role.mcp] : null
      const skills = Array.isArray(role?.skills) ? [...role.skills] : null
      return {
        allow: selectedTools(role, tools),
        deny: Array.isArray(role?.deny) ? [...role.deny] : [],
        // Bot placement and enabled state. Scope is chosen when the bot is
        // created and the panel never edits it afterwards; the draft still
        // carries it so a save (and an HMR-restored draft) targets the same file.
        scope: role?.scope === 'project' ? 'project' : 'global',
        workspace: role?.scope === 'project' ? roleWorkspaceKey(role) : '',
        disabled: role?.disabled === true,
        originalPolicy: {
          id: textOf(role?.id),
          allow: Array.isArray(role?.allow) ? [...role.allow] : [],
          deny: Array.isArray(role?.deny) ? [...role.deny] : [],
        },
        toolsChanged: false,
        // Bot access selections: null = every server/skill, an array (even [])
        // is the complete whitelist. The original is kept for two reasons:
        // detecting a concurrent edit, and knowing whether the old host
        // signature (without these two arguments) would lose a user change.
        mcp,
        skills,
        originalAccess: {
          mcp: mcp === null ? null : [...mcp],
          skills: skills === null ? null : [...skills],
        },
      }
    }

    /**
     * Bot ids are generated, never typed: requirements and dispatch refer to a
     * bot by this id, so editing it would orphan existing references. Eight
     * random base36 characters, re-rolled while the current roster uses the id;
     * `random` is injectable for tests.
     */
    function newRoleId(roles, random = Math.random) {
      const taken = new Set((Array.isArray(roles) ? roles : []).map(role => role?.id).filter(id => typeof id === 'string'))
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        let code = ''
        for (let i = 0; i < 8; i += 1) code += Math.floor(random() * 36).toString(36)
        const id = `bot-${code}`
        if (!taken.has(id)) return id
      }
      return `bot-${Date.now().toString(36)}`
    }

    /** A blank bot draft whose read-only id is already generated. */
    function newRoleDraft(roles, tools) {
      return { id: newRoleId(roles), name: '', avatar: '', prompt: '', ...roleDraftPolicy(null, tools), model: '', load: '' }
    }

    /** The editor draft for an existing roster entry (also used to auto-select one). */
    function roleDraftOf(role, tools) {
      return { id: role.id, name: role.name, avatar: role.avatar ?? '', prompt: role.prompt, ...roleDraftPolicy(role, tools), model: role.model ?? '', load: role.load ?? '' }
    }

    /** Names ticked for a bot's MCP/skills selection given the current catalog. */
    function selectedAccess(value, catalog) {
      return !Array.isArray(value) ? [...catalog] : catalog.filter(name => value.includes(name))
    }

    /**
     * Tick state for an access catalog. `selected` is the visible ticked names;
     * names a stored whitelist carries but the catalog cannot show stay allowed
     * (same preservation rule as the tool allow list). Ticking every visible
     * item with no hidden names becomes null = all (future items included).
     */
    function roleAccessNext(draft, key, catalog, selected) {
      const unknown = Array.isArray(draft?.[key]) ? draft[key].filter(name => !catalog.includes(name)) : []
      const next = [...new Set([...unknown, ...catalog.filter(name => selected.includes(name))])]
      const all = unknown.length === 0 && catalog.every(name => next.includes(name))
      return all ? null : next
    }

    function sameAccess(left, right) {
      const norm = value => Array.isArray(value) ? [...new Set(value)].sort() : null
      return JSON.stringify(norm(left)) === JSON.stringify(norm(right))
    }

    function roleAccessChanged(draft) {
      const original = draft?.originalAccess
      if (original === null || original === undefined) {
        // A draft restored from before this feature: no basis to claim unchanged.
        return !(draft?.mcp === null || draft?.mcp === undefined) || !(draft?.skills === null || draft?.skills === undefined)
      }
      return !sameAccess(draft?.mcp, original.mcp) || !sameAccess(draft?.skills, original.skills)
    }

    /** The running host predates the bot's mcp/skills arguments. */
    function staleAccessSignature(error) {
      const text = messageOf(error)
      return text.includes('arguments-invalid') && (text.includes('mcp') || text.includes('skills'))
    }

    /** The running host predates the bot's disabled/scope/workspace arguments. */
    function staleScopeSignature(error) {
      const text = messageOf(error)
      return text.includes('arguments-invalid') && (text.includes('disabled') || text.includes('scope') || text.includes('workspace'))
    }

    /** Whether dropping the disabled/scope/workspace arguments would lose a choice. */
    function roleScopeChanged(draft) {
      return draft?.disabled === true || draft?.scope === 'project' || textOf(draft?.workspace) !== ''
    }

    function changeRoleTools(draft, selected, tools) {
      const before = Array.isArray(draft.allow) ? draft.allow : []
      if (before.length === selected.length && before.every(name => selected.includes(name))) return draft
      return { ...draft, allow: selected, toolsChanged: true, toolCatalog: [...tools] }
    }

    function rolePolicyForSave(draft, tools) {
      const original = draft?.originalPolicy
      if (!Array.isArray(original?.allow) || !Array.isArray(original?.deny)) return null
      if (draft.toolsChanged === true) {
        if (tools.length === 0 || !Array.isArray(draft.toolCatalog) || tools.length !== draft.toolCatalog.length || !tools.every(name => draft.toolCatalog.includes(name))) return null
        if (original.allow.length > 0) {
          // MCP names a legacy allow list carries are dropped here: the MCP
          // selection decides those tools, and a non-MCP allow list cannot name them.
          const unknown = original.allow.filter(name => !tools.some(item => sameBotTool(item, name)) && !isMcpTool(name))
          const selected = (Array.isArray(draft.allow) ? draft.allow : []).map(name => original.allow.find(item => sameBotTool(item, name)) ?? name)
          const allow = [...new Set([...unknown, ...selected])]
          // An empty visible selection would not deny unknown allowed names, and
          // an actually empty allow is interpreted as unrestricted by the host.
          if (selected.length === 0) return { error: 'rolePolicyEmptyAllow' }
          return { allow, deny: [...original.deny] }
        }
        return { allow: [], deny: deniedTools({ ...draft, deny: original.deny }, tools) }
      }
      return { allow: [...original.allow], deny: [...original.deny] }
    }

    function roleSavePolicy(draft, tools, roles) {
      const id = textOf(draft?.id).trim()
      const existing = roles.some(role => role.id === id)
      const original = draft?.originalPolicy
      // Do not overwrite another bot by typing its id into a new/old draft.
      if (existing && original?.id !== id) return { error: 'rolePolicyExisting' }
      if (!existing && original?.id) return { error: 'rolePolicyReload' }
      if (existing && original?.id === id) {
        const current = roles.find(role => role.id === id)
        if (JSON.stringify(current.allow ?? []) !== JSON.stringify(original.allow) || JSON.stringify(current.deny ?? []) !== JSON.stringify(original.deny)) {
          return { error: 'rolePolicyReload' }
        }
      }
      const policy = rolePolicyForSave(draft, tools)
      return policy ?? { error: 'rolePolicyReload' }
    }

    function rebaseSavedRoleDraft(draft, saved, tools) {
      if (saved?.id !== textOf(draft?.id).trim() || !Array.isArray(saved.allow) || !Array.isArray(saved.deny)) return draft
      return { ...draft, ...roleDraftPolicy(saved, tools) }
    }

    // ---- locales ----

    // The en/zh dictionaries and the stylesheet are package-local chunks
    // (client.dicts.js / client.styles.js), loaded by apply() through
    // require.async so this bundle keeps room for features; a failed chunk load
    // degrades to bare dictionary keys / no stylesheet instead of breaking apply.
    /** en/zh pairs from client.dicts.js; {} until (or if) that chunk loads. */
    let DICTS = {}

    // ---- styles ----

    let styleElement
    let liveInstalls = 0
    /** `stylesheet(tokens)` from client.styles.js; undefined when that chunk failed. */
    let stylesheet

    // Shell theme tokens (see the Theme provider: only --dsw-alias-* / --dsw-specific-* exist).
    const BORDER = 'var(--dsw-alias-border-l1, rgba(127,127,127,.28))'
    const SURFACE = 'var(--dsw-alias-bg-base, transparent)'
    const RAISED = 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.08))'
    // `bg-layer-2` is pure white in the light theme, so using it as a hover wash
    // made rows and menu items look dead (user report 2026-11-21). The shell's
    // interactive hover alias is a translucent ink that works in both themes.
    const HOVER = 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.14))'
    const SELECTED = 'var(--dsw-alias-interactive-bg-hover-accent, rgba(47,111,235,.12))'
    const MUTED = 'var(--dsw-alias-label-secondary, #6b7280)'
    const TEXT = 'var(--dsw-alias-label-primary, #1f2328)'
    const ACCENT = 'var(--dsw-alias-brand-primary, #2f6feb)'

    function installStyles() {
      liveInstalls += 1
      if (styleElement !== undefined || typeof stylesheet !== 'function') return () => releaseStyles()
      styleElement = document.createElement('style')
      styleElement.dataset.plugin = PACKAGE
      styleElement.textContent = stylesheet({ BORDER, SURFACE, RAISED, HOVER, SELECTED, MUTED, TEXT, ACCENT })
      document.head.appendChild(styleElement)
      return () => releaseStyles()
    }

    function releaseStyles() {
      liveInstalls = Math.max(0, liveInstalls - 1)
      if (liveInstalls > 0) return
      if (styleElement !== undefined) {
        styleElement.remove()
        styleElement = undefined
      }
    }

    // ---- panel state (module-scoped so the sidebar entry can open the drawer) ----

    /** Splitter bounds: neither the list nor the detail pane may collapse. */
    const LIST_MIN = 240
    const DETAIL_MIN = 240
    const LIST_WIDTH_KEY = 'dsh-baton-loop:list-width:v1'
    /** Remembers that the workbench page was the visible `main` panel. */
    const LAST_VIEW_KEY = 'dsh-baton-loop:last-view:v1'
    /** At most this many recently used projects stay pinned in the toolbar. */
    const RECENT_PROJECTS_LIMIT = 3
    const RECENT_PROJECTS_KEY = 'dsh-baton-loop:recent-projects:v1'
    /** The project filter itself, so a reload keeps the board scoped. */
    const PROJECT_KEY = 'dsh-baton-loop:project:v1'
    /** Per-requirement unsent comment / review notes. */
    const DRAFTS_KEY = 'dsh-baton-loop:drafts:v1'
    const DRAFT_LIMIT = 40
    /** In-flight new-requirement form, so a reload keeps the typing. */
    const COMPOSE_KEY = 'dsh-baton-loop:compose:v1'
    /**
     * The compose picker's third kind of choice. `''` still means "automatic
     * assignment" (what every older draft holds), a role id means that role, and
     * this sentinel means "put it in the pool and do not assign anyone".
     */
    const NO_ASSIGNEE = '@none'
    /** Selected requirement + tab, so a reload lands back where the user was. */
    const SELECTION_KEY = 'dsh-baton-loop:selection:v1'
    /** The role editor's unsaved draft (a reload mid-prompt must not lose it). */
    const ROLE_DRAFT_KEY = 'dsh-baton-loop:role-draft:v1'
    /** Longest single text field kept across reloads (characters). */
    const TEXT_LIMIT = 8000
    /** Row density: comfortable (default) or compact. */
    const DENSITY_KEY = 'dsh-baton-loop:density:v1'
    /** Remembers whether the user collapsed the shell's left sidebar. */
    const SIDEBAR_KEY = 'dsh-baton-loop:sidebar-collapsed:v1'
    /** Below this frame width the shell collapses the sidebar on its own. */
    const SIDEBAR_AUTO_COLLAPSE = 1024
    /** Boot poll for the shell frame: the plugin applies before it renders. */
    const SIDEBAR_POLL_MS = 300
    const SIDEBAR_POLL_LIMIT = 20

    /** `window.localStorage` when this bundle runs in a browser, else undefined. */
    function panelStorage() {
      try {
        return typeof window !== 'undefined' ? window.localStorage : undefined
      } catch {
        return undefined
      }
    }

    /**
     * Clamp a requested left-pane width against the split body's width.
     * `null`/`undefined`/garbage means "no stored preference" and stays null so
     * the stylesheet's 38% default applies.
     */
    function clampListWidth(value, bodyWidth) {
      if (value === null || value === undefined || value === '') return null
      const width = Number(value)
      if (!Number.isFinite(width)) return null
      const total = Number(bodyWidth)
      if (!Number.isFinite(total) || total <= 0) return Math.max(LIST_MIN, Math.round(width))
      // On a very narrow page the two minimums cannot both hold; split it evenly.
      const min = Math.min(LIST_MIN, total * 0.5)
      const max = Math.max(min, total - Math.min(DETAIL_MIN, total * 0.5))
      return Math.round(Math.min(Math.max(width, min), max))
    }

    function readListWidth() {
      try {
        const storage = panelStorage()
        if (storage === undefined || storage === null) return null
        return clampListWidth(storage.getItem(LIST_WIDTH_KEY), 0)
      } catch {
        return null
      }
    }

    function persistListWidth(width) {
      try {
        const storage = panelStorage()
        if (storage === undefined || storage === null) return
        if (width === null || width === undefined) storage.removeItem(LIST_WIDTH_KEY)
        else storage.setItem(LIST_WIDTH_KEY, String(Math.round(Number(width))))
      } catch {}
    }

    /** Most recent project keys, newest first; bad JSON means "no history". */
    function readProject(storage) {
      try {
        if (storage === undefined || storage === null) return ''
        const value = storage.getItem(PROJECT_KEY)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }

    /** Remember (or clear, for "all projects") the toolbar's project filter. */
    function persistProject(storage, project) {
      try {
        if (storage === undefined || storage === null) return
        if (typeof project !== 'string' || project === '') storage.removeItem(PROJECT_KEY)
        else storage.setItem(PROJECT_KEY, project)
      } catch {}
    }

    function readRecentProjects(storage) {
      try {
        if (storage === undefined || storage === null) return []
        const parsed = JSON.parse(storage.getItem(RECENT_PROJECTS_KEY) ?? '[]')
        if (!Array.isArray(parsed)) return []
        return parsed
          .filter(key => typeof key === 'string' && key !== '')
          .slice(0, RECENT_PROJECTS_LIMIT)
      } catch {
        return []
      }
    }

    /** Move `key` to the front of the pinned list, de-duplicated and capped. */
    function pushRecentProject(list, key) {
      const current = Array.isArray(list) ? list : []
      if (typeof key !== 'string' || key === '') return current.slice(0, RECENT_PROJECTS_LIMIT)
      return [key, ...current.filter(item => item !== key)].slice(0, RECENT_PROJECTS_LIMIT)
    }

    function persistRecentProjects(storage, list) {
      try {
        if (storage === undefined || storage === null) return
        storage.setItem(RECENT_PROJECTS_KEY, JSON.stringify((Array.isArray(list) ? list : []).slice(0, RECENT_PROJECTS_LIMIT)))
      } catch {}
    }

    /**
     * Unsent words should survive switching requirements (and a reload): the
     * details are per-issue so a comment on one never leaks into another.
     */
    function readDrafts(storage) {
      try {
        if (storage === undefined || storage === null) return {}
        const parsed = JSON.parse(storage.getItem(DRAFTS_KEY) ?? '{}')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
        const drafts = {}
        let count = 0
        for (const [issueId, value] of Object.entries(parsed)) {
          if (count >= DRAFT_LIMIT) break
          if (typeof issueId !== 'string' || issueId === '') continue
          if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
          const comment = typeof value.c === 'string' ? value.c.slice(0, 4000) : ''
          const review = typeof value.r === 'string' ? value.r.slice(0, 4000) : ''
          if (comment === '' && review === '') continue
          drafts[issueId] = { c: comment, r: review }
          count += 1
        }
        return drafts
      } catch {
        return {}
      }
    }

    /** Immutable edit of one field; an emptied entry disappears entirely. */
    function writeDraft(drafts, issueId, field, text) {
      if (typeof issueId !== 'string' || issueId === '' || (field !== 'c' && field !== 'r')) return drafts
      const base = drafts !== null && typeof drafts === 'object' ? drafts : {}
      const entry = { c: '', r: '', ...(base[issueId] ?? {}) }
      entry[field] = typeof text === 'string' ? text : ''
      const next = { ...base }
      if (entry.c === '' && entry.r === '') delete next[issueId]
      else next[issueId] = entry
      return next
    }

    function persistDrafts(storage, drafts) {
      try {
        if (storage === undefined || storage === null) return
        const source = drafts !== null && typeof drafts === 'object' ? drafts : {}
        const keys = Object.keys(source).slice(0, DRAFT_LIMIT)
        if (keys.length === 0) { storage.removeItem(DRAFTS_KEY); return }
        const capped = {}
        for (const key of keys) capped[key] = source[key]
        storage.setItem(DRAFTS_KEY, JSON.stringify(capped))
      } catch {}
    }

    /**
     * Anything the user is part-way through typing has to survive a reload:
     * this plugin's client bundle is replaced whenever the host or another agent
     * touches it, which is exactly when a human is mid-sentence. Drafts that
     * only live in React state lose the sentence.
     */
    function textOf(value) {
      return typeof value === 'string' ? value.slice(0, TEXT_LIMIT) : ''
    }

    /**
     * Split the compose picker value into the two facts `createIssue` needs: who
     * follows up, and whether automatic assignment may claim it instead.
     */
    function composeAssignment(value) {
      if (value === NO_ASSIGNEE) return { assignee: '', autoAssign: false }
      return { assignee: typeof value === 'string' ? value.trim() : '', autoAssign: true }
    }

    /**
     * The selected workspace's effective worktreeMode as reported by the
     * host's workspaceOptions. `undefined` means an old host without the field
     * (or no selected workspace): the checkbox stays hidden and the host's
     * project setting decides, exactly as before this option existed.
     */
    function composeWorktreeDefault(state) {
      const options = Array.isArray(state?.workspaceOptions) ? state.workspaceOptions : []
      const key = textOf(state?.newWorkspace)
      const picked = options.find(item => projectKey(item) === key)
      const mode = typeof picked?.worktreeMode === 'string' ? picked.worktreeMode : undefined
      if (mode === undefined) return undefined
      return mode === 'per-issue'
    }

    /** The checkbox value: an explicit toggle wins, otherwise follow the workspace default. */
    function composeWorktreeChoice(state) {
      const fallback = composeWorktreeDefault(state)
      if (fallback === undefined) return undefined
      return typeof state?.newWorktree === 'boolean' ? state.newWorktree : fallback
    }

    /** A host that has not reloaded `wire.js` rejects the seventh `useWorktree` argument. */
    function staleWorktreeSignature(error) {
      const text = messageOf(error)
      return text.includes('arguments-invalid') && text.includes('useWorktree')
    }

    /**
     * `wire.js` is host half, so a client hot swap lands at once while the host
     * keeps the signature it started with: the panel can be newer than the
     * descriptor it calls, and the gateway refuses the extra field instead of
     * ignoring it ("args fields do not match the descriptor: unexpected
     * \"autoAssign\""). That rejection happens before anything is created, which
     * is what makes repeating the call with the older signature safe.
     */
    function staleCreateSignature(error) {
      const text = messageOf(error)
      return text.includes('arguments-invalid') && text.includes('autoAssign')
    }

    /**
     * True when the running host predates this bundle: `wire.js` is host half, so
     * a hot-reloaded panel can call a method an older host never registered.
     */
    function staleUpdateSignature(error) {
      const text = messageOf(error)
      return text.includes('updateIssue') && /(unknown|not found|not a function|no such|unrecognized|descriptor)/i.test(text)
    }

    /** A host that has not reloaded `wire.js` rejects the new criteria argument
     * before writing anything, so a three-argument retry is safe. */
    function staleCriteriaSignature(error) {
      const text = messageOf(error)
      if (!text.includes('criteria') && !text.includes('setCriteria')) return false
      // A host from before `setCriteria` has no such method at all; one from the
      // first draft has it with a different arity. Both mean "restart the host".
      return /(arguments-invalid|invocation-unavailable|unknown|not found|not a function|unrecognized|descriptor)/i.test(text)
    }

    /** Same check for `reviewIssue`'s new `override` argument. */
    function staleOverrideSignature(error) {
      const text = messageOf(error)
      return text.includes('arguments-invalid') && text.includes('override')
    }

    /** Limits shared by the panel's criteria text and the host's parser. */
    const CRITERIA_LIMIT = 20
    const CRITERION_LIMIT = 2000

    /**
     * Serialize acceptance criteria into the panel's one-line-per-row text:
     * `text` alone for a manual criterion, `text :: command` for an automatic
     * one. Empty rows are dropped rather than rendered as blank lines.
     */
    function criteriaText(criteria) {
      if (!Array.isArray(criteria)) return ''
      const lines = []
      for (const item of criteria) {
        if (lines.length >= CRITERIA_LIMIT) break
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
        const text = typeof item.text === 'string' ? item.text.trim() : ''
        if (text === '') continue
        const command = typeof item.command === 'string' ? item.command.trim() : ''
        lines.push(command === ''
          ? text.slice(0, CRITERION_LIMIT)
          : `${text.slice(0, CRITERION_LIMIT)} :: ${command.slice(0, CRITERION_LIMIT)}`)
      }
      return lines.join('\n')
    }

    /**
     * The inverse of `criteriaText`: split on the first `::` so a command may
     * itself contain `::`, drop empty rows, and cap the list and each field the
     * same way the host does.
     */
    function parseCriteriaText(text) {
      if (typeof text !== 'string' || text === '') return []
      const parsed = []
      for (const raw of text.split(/\r?\n/)) {
        if (parsed.length >= CRITERIA_LIMIT) break
        const line = raw.trim()
        if (line === '') continue
        const split = line.indexOf('::')
        const label = (split === -1 ? line : line.slice(0, split)).trim()
        if (label === '') continue
        const command = split === -1 ? '' : line.slice(split + 2).trim()
        const entry = { text: label.slice(0, CRITERION_LIMIT) }
        if (command !== '') entry.command = command.slice(0, CRITERION_LIMIT)
        parsed.push(entry)
      }
      return parsed
    }

    /**
     * Per-criterion verdict for the detail panel and the review card:
     * `pass` / `fail` / `missing` for automatic criteria, `pass` / `fail` /
     * `manual` for ones that need a human verdict.
     */
    function criteriaState(issue) {
      const source = issue !== null && typeof issue === 'object' ? issue : {}
      const criteria = Array.isArray(source.criteria) ? source.criteria : []
      const rows = (Array.isArray(source.evidence) ? source.evidence : [])
        .filter(row => row !== null && typeof row === 'object' && !Array.isArray(row))
      const states = []
      for (let index = 0; index < criteria.length; index += 1) {
        const criterion = criteria[index]
        if (criterion === null || typeof criterion !== 'object' || Array.isArray(criterion)) continue
        const text = typeof criterion.text === 'string' ? criterion.text.trim() : ''
        if (text === '') continue
        const id = typeof criterion.id === 'string' && criterion.id !== '' ? criterion.id : `crit-${index + 1}`
        const command = typeof criterion.command === 'string' ? criterion.command.trim() : ''
        const mine = rows.filter(row => row.criterionId === id)
        let status
        if (command !== '') {
          const runs = mine.filter(row => typeof row.command === 'string' && row.command !== '')
          status = runs.some(row => row.exitCode === 0) ? 'pass' : (mine.length > 0 ? 'fail' : 'missing')
        } else {
          status = mine.some(row => row.verdict === 'pass') ? 'pass' : (mine.some(row => row.verdict === 'fail') ? 'fail' : 'manual')
        }
        states.push({ id, text: text.slice(0, CRITERION_LIMIT), command: command.slice(0, CRITERION_LIMIT), status })
      }
      return states
    }

    function readCompose(storage) {
      const empty = { composing: false, title: '', body: '', workspace: '', assignee: '', criteria: '' }
      try {
        if (storage === undefined || storage === null) return empty
        const parsed = JSON.parse(storage.getItem(COMPOSE_KEY) ?? '{}')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
        return {
          composing: parsed.composing === true,
          title: textOf(parsed.title),
          body: textOf(parsed.body),
          workspace: textOf(parsed.workspace),
          assignee: textOf(parsed.assignee),
          // A draft stored before criteria existed simply has none.
          criteria: textOf(parsed.criteria),
          // Only an explicit boolean is a choice; absent (old draft) follows the
          // workspace default and keeps the historical object shape.
          ...(typeof parsed.worktree === 'boolean' ? { worktree: parsed.worktree } : {}),
        }
      } catch {
        return empty
      }
    }

    /**
     * `clear` is explicit and separate on purpose: a stale copy of this module
     * (the one the HMR swap replaced a keystroke ago) still runs its own `set`,
     * and an "empty form means delete" rule inside that stale copy would erase
     * the sentence the new copy had just saved. Only the user closing or
     * submitting the form clears it.
     */
    function persistCompose(storage, state, clear) {
      try {
        if (storage === undefined || storage === null) return
        if (clear === true) { storage.removeItem(COMPOSE_KEY); return }
        const title = textOf(state?.newTitle)
        const body = textOf(state?.newBody)
        const workspace = textOf(state?.newWorkspace)
        const assignee = textOf(state?.newAssignee)
        const criteria = textOf(state?.newCriteria)
        const composing = state?.composing === true
        if (!composing && title === '' && body === '' && criteria === '') return
        storage.setItem(COMPOSE_KEY, JSON.stringify({
          composing, title, body, workspace, assignee, criteria,
          ...(typeof state?.newWorktree === 'boolean' ? { worktree: state.newWorktree } : {}),
        }))
      } catch {}
    }

    /** Tab ids the panel can be on; a stale stored value falls back to `req`. */
    const TABS = Object.freeze(['req', 'events', 'flows', 'roles', 'settings'])
    function tabOf(value) {
      return TABS.includes(value) ? value : 'req'
    }

    function readSelection(storage) {
      try {
        const empty = { issueId: null, tab: 'req' }
        if (storage === undefined || storage === null) return empty
        const parsed = JSON.parse(storage.getItem(SELECTION_KEY) ?? '{}')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
        return {
          issueId: typeof parsed.issueId === 'string' && parsed.issueId !== '' ? parsed.issueId : null,
          tab: tabOf(parsed.tab),
        }
      } catch {
        return { issueId: null, tab: 'req' }
      }
    }

    function persistSelection(storage, state) {
      try {
        if (storage === undefined || storage === null) return
        const issueId = typeof state?.issueId === 'string' && state.issueId !== '' ? state.issueId : null
        const tab = tabOf(state?.tab)
        if (issueId === null && tab === 'req') { storage.removeItem(SELECTION_KEY); return }
        storage.setItem(SELECTION_KEY, JSON.stringify({ issueId, tab }))
      } catch {}
    }

    const FILTER_KEY = 'dsh-baton-loop:filter:v1'
    const FILTERS = ['all', 'needs_me', 'pool', 'ready', 'active', 'review', 'done']
    // Every chip but "accepted" carries its requirement count; accepted work is
    // history and a number there only adds noise (user asked for that split).
    const COUNTED_CHIPS = ['all', 'needs_me', 'pool', 'ready', 'active', 'review']

    function readFilter(storage) {
      try {
        const value = JSON.parse(storage?.getItem(FILTER_KEY) ?? '{}')
        return {
          filter: FILTERS.includes(value?.filter) ? value.filter : 'all',
          query: typeof value?.query === 'string' ? value.query.slice(0, 4096) : '',
        }
      } catch {
        return { filter: 'all', query: '' }
      }
    }

    function persistFilter(storage, state) {
      try {
        const filter = FILTERS.includes(state?.filter) ? state.filter : 'all'
        const query = typeof state?.query === 'string' ? state.query.slice(0, 4096) : ''
        if (filter === 'all' && query === '') storage?.removeItem(FILTER_KEY)
        else storage?.setItem(FILTER_KEY, JSON.stringify({ filter, query }))
      } catch {}
    }

    function readRoleDraft(storage) {
      try {
        if (storage === undefined || storage === null) return null
        const parsed = JSON.parse(storage.getItem(ROLE_DRAFT_KEY) ?? 'null')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
        return {
          id: textOf(parsed.id),
          name: textOf(parsed.name),
          avatar: textOf(parsed.avatar),
          prompt: textOf(parsed.prompt),
          allow: Array.isArray(parsed.allow) ? parsed.allow.filter(name => typeof name === 'string').slice(0, 400) : [],
          deny: Array.isArray(parsed.deny) ? parsed.deny.filter(name => typeof name === 'string').slice(0, 400) : [],
          ...(Array.isArray(parsed.originalPolicy?.allow) && Array.isArray(parsed.originalPolicy?.deny) ? {
            originalPolicy: {
              id: textOf(parsed.originalPolicy.id),
              allow: parsed.originalPolicy.allow.filter(name => typeof name === 'string'),
              deny: parsed.originalPolicy.deny.filter(name => typeof name === 'string'),
            },
            toolsChanged: parsed.toolsChanged === true,
            toolCatalog: Array.isArray(parsed.toolCatalog) ? parsed.toolCatalog.filter(name => typeof name === 'string') : undefined,
          } : {}),
          mcp: Array.isArray(parsed.mcp) ? parsed.mcp.filter(name => typeof name === 'string').slice(0, 400) : null,
          skills: Array.isArray(parsed.skills) ? parsed.skills.filter(name => typeof name === 'string').slice(0, 400) : null,
          ...(parsed.originalAccess !== undefined && parsed.originalAccess !== null ? {
            originalAccess: {
              mcp: Array.isArray(parsed.originalAccess.mcp) ? parsed.originalAccess.mcp.filter(name => typeof name === 'string') : null,
              skills: Array.isArray(parsed.originalAccess.skills) ? parsed.originalAccess.skills.filter(name => typeof name === 'string') : null,
            },
          } : {}),
          model: textOf(parsed.model),
          load: Number.isFinite(Number(parsed.load)) && Number(parsed.load) >= 1 ? Math.floor(Number(parsed.load)) : '',
          scope: parsed.scope === 'project' ? 'project' : 'global',
          workspace: textOf(parsed.workspace),
          disabled: parsed.disabled === true,
        }
      } catch {
        return null
      }
    }

    function persistRoleDraft(storage, draft, clear = false) {
      try {
        if (storage === undefined || storage === null) return
        if (clear === true) { storage.removeItem(ROLE_DRAFT_KEY); return }
        if (draft === null || draft === undefined || typeof draft !== 'object') return
        const id = textOf(draft.id)
        const name = textOf(draft.name)
        const prompt = textOf(draft.prompt)
        // A blank new-bot draft (only its generated id) must never overwrite a
        // stored draft. A selected existing bot still has originalPolicy.id, and
        // any typed name/prompt persists, so an old HMR copy cannot erase those.
        if (name === '' && prompt === '' && textOf(draft.originalPolicy?.id) === ''
          && draft.disabled !== true && draft.scope !== 'project') return
        storage.setItem(ROLE_DRAFT_KEY, JSON.stringify({
          id, name,
          avatar: textOf(draft.avatar),
          prompt,
          allow: Array.isArray(draft.allow) ? draft.allow.filter(value => typeof value === 'string').slice(0, 400) : [],
          deny: Array.isArray(draft.deny) ? draft.deny.filter(value => typeof value === 'string').slice(0, 400) : [],
          ...(Array.isArray(draft.originalPolicy?.allow) && Array.isArray(draft.originalPolicy?.deny) ? {
            originalPolicy: {
              id: textOf(draft.originalPolicy.id),
              allow: draft.originalPolicy.allow.filter(value => typeof value === 'string'),
              deny: draft.originalPolicy.deny.filter(value => typeof value === 'string'),
            },
            toolsChanged: draft.toolsChanged === true,
            toolCatalog: Array.isArray(draft.toolCatalog) ? draft.toolCatalog.filter(value => typeof value === 'string') : undefined,
          } : {}),
          mcp: Array.isArray(draft.mcp) ? draft.mcp.filter(name => typeof name === 'string').slice(0, 400) : null,
          skills: Array.isArray(draft.skills) ? draft.skills.filter(name => typeof name === 'string').slice(0, 400) : null,
          ...(draft.originalAccess !== undefined && draft.originalAccess !== null ? {
            originalAccess: {
              mcp: Array.isArray(draft.originalAccess.mcp) ? draft.originalAccess.mcp.filter(name => typeof name === 'string') : null,
              skills: Array.isArray(draft.originalAccess.skills) ? draft.originalAccess.skills.filter(name => typeof name === 'string') : null,
            },
          } : {}),
          model: textOf(draft.model),
          load: Number.isFinite(Number(draft.load)) && Number(draft.load) >= 1 ? Math.floor(Number(draft.load)) : '',
          scope: draft.scope === 'project' ? 'project' : 'global',
          workspace: textOf(draft.workspace),
          disabled: draft.disabled === true,
        }))
      } catch {}
    }

    async function removeRoleDraft(remote, t, draft) {
      const storage = panelStorage()
      let storedBefore
      try { storedBefore = storage?.getItem(ROLE_DRAFT_KEY) } catch {}
      try {
        await botRpc(remote, 'botDelete', 'roleDelete', draft.id.trim())
        if (panel.get().roleDraft === draft) {
          // Another HMR copy can change storage even when this copy is unchanged.
          try {
            if (storage?.getItem(ROLE_DRAFT_KEY) === storedBefore) persistRoleDraft(storage, null, true)
          } catch {}
          panel.set({ roleDraft: newRoleDraft(panel.get().roles ?? [], panel.get().tools ?? []), roleId: '', notice: t('roleDeleted') })
        }
        await refresh(remote, t)
      } catch (error) {
        if (panel.get().roleDraft === draft) panel.set({ roleError: `${t('failed')}: ${messageOf(error)}` })
      }
    }

    function readDensity(storage) {
      try {
        if (storage === undefined || storage === null) return 'comfortable'
        return storage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'
      } catch {
        return 'comfortable'
      }
    }

    function persistDensity(storage, value) {
      try {
        if (storage === undefined || storage === null) return
        if (value === 'compact') storage.setItem(DENSITY_KEY, 'compact')
        else storage.removeItem(DENSITY_KEY)
      } catch {}
    }

    /**
     * Last `main` panel this origin had open. Only the workbench id is a valid
     * value; anything else (a shipped page, a foreign plugin) means "stay where
     * the shell restores you".
     */
    function readLastView(storage) {
      try {
        if (storage === undefined || storage === null) return null
        return storage.getItem(LAST_VIEW_KEY) === PANEL_ID ? PANEL_ID : null
      } catch {
        return null
      }
    }

    function persistLastView(storage, panelId) {
      try {
        if (storage === undefined || storage === null) return
        if (panelId === PANEL_ID) storage.setItem(LAST_VIEW_KEY, PANEL_ID)
        else storage.removeItem(LAST_VIEW_KEY)
      } catch {}
    }

    /** The shell's currently visible `main` panel id, or null. */
    function activeMainPanel(layout) {
      try {
        const info = layout?.panelInfo
        if (info === undefined || info === null) return null
        if (typeof info.getSnapshot === 'function') return info.getSnapshot()?.activePanelId ?? null
        return info.activePanelId ?? null
      } catch {
        return null
      }
    }

    /**
     * Re-open the workbench page when it was the visible panel before the shell
     * restarted. `ui-layout` keeps `activePanelId` in memory only, so without
     * this every boot lands back on the last conversation.
     *
     * `layout` is optional: a profile without `ui-layout` never provides it, and
     * `selectPanel` throws for a panel id that is not registered. A failed jump
     * keeps the stored value so the next boot can try again.
     * Returns the teardown for the `panelInfo` subscription.
     */
    function restoreLastView(layout, storage) {
      if (layout === undefined || layout === null || typeof layout.selectPanel !== 'function') return () => {}
      if (readLastView(storage) !== null) {
        try {
          layout.selectPanel(PANEL_ID)
        } catch {}
      }
      const info = layout.panelInfo
      if (info === undefined || info === null || typeof info.subscribe !== 'function') return () => {}
      let last = activeMainPanel(layout)
      let unsubscribe
      try {
        unsubscribe = info.subscribe(() => {
          const active = activeMainPanel(layout)
          if (active === last) return
          last = active
          persistLastView(storage, active)
        })
      } catch {
        return () => {}
      }
      return () => {
        try {
          if (typeof unsubscribe === 'function') unsubscribe()
        } catch {}
      }
    }

    /**
     * Sidebar presentation as the shell frame reports it, or null before that
     * frame exists. `ctx.layout` exposes `toggleSidebar()` but no sidebar
     * snapshot, so the frame's own `data-sidebar-*` attributes are the only
     * public read. `wide` is false while the shell auto-collapses the sidebar
     * (narrow frames), where the collapse is the shell's choice, not the
     * user's.
     */
    function sidebarState(doc) {
      try {
        if (doc === undefined || doc === null || typeof doc.querySelector !== 'function') return null
        const seat = doc.querySelector('[data-shell-overlay]')
        const frame = seat === undefined || seat === null ? undefined : seat.parentElement
        if (frame === undefined || frame === null || typeof frame.hasAttribute !== 'function') return null
        const width = Number(doc.defaultView?.innerWidth ?? 0)
        return {
          collapsed: frame.hasAttribute('data-sidebar-collapsed') === true,
          wide: Number.isFinite(width) && width >= SIDEBAR_AUTO_COLLAPSE,
        }
      } catch {
        return null
      }
    }

    /** Stored sidebar preference, or null when nothing was recorded yet. */
    function readSidebarPreference(storage) {
      try {
        if (storage === undefined || storage === null) return null
        const raw = storage.getItem(SIDEBAR_KEY)
        if (raw === 'collapsed') return true
        if (raw === 'expanded') return false
        return null
      } catch {
        return null
      }
    }

    function persistSidebarPreference(storage, collapsed) {
      try {
        if (storage === undefined || storage === null) return
        storage.setItem(SIDEBAR_KEY, collapsed === true ? 'collapsed' : 'expanded')
      } catch {}
    }

    /**
     * Keep the shell's sidebar collapsed across reloads. The layout store holds
     * that preference in memory only, so a reload reopens the sidebar even when
     * the last screen was the workbench page.
     *
     * Restores once the frame reports a wide layout, then records every later
     * toggle observed through the frame's attribute. Narrow frames collapse the
     * sidebar by themselves and never write the preference. Returns the
     * teardown.
     */
    function watchSidebar(layout, storage, doc) {
      if (layout === undefined || layout === null || typeof layout.toggleSidebar !== 'function') return () => {}
      const Observer = typeof MutationObserver === 'function' ? MutationObserver : undefined
      const root = doc?.documentElement
      if (Observer === undefined || root === undefined || root === null) return () => {}
      const remembered = readSidebarPreference(storage)
      const view = doc?.defaultView
      let pending = true
      let last = null
      let timer = null
      const stopPolling = () => {
        if (timer === null) return
        clearInterval(timer)
        timer = null
      }
      const sample = () => {
        const state = sidebarState(doc)
        if (state === null || !state.wide) return
        if (pending) {
          pending = false
          stopPolling()
          last = state.collapsed
          if (remembered !== null && remembered !== state.collapsed) {
            try {
              layout.toggleSidebar()
            } catch {}
            return
          }
          persistSidebarPreference(storage, state.collapsed)
          return
        }
        if (state.collapsed === last) return
        last = state.collapsed
        persistSidebarPreference(storage, state.collapsed)
      }
      // Collapse toggles mutate the frame's attribute; the mount poll below only
      // covers the boot race (the plugin applies before the frame renders).
      const attributes = new Observer(sample)
      try {
        attributes.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-sidebar-collapsed'] })
      } catch {
        return () => {}
      }
      try {
        view?.addEventListener?.('resize', sample)
      } catch {}
      sample()
      if (pending) {
        let attempts = 0
        timer = setInterval(() => {
          attempts += 1
          sample()
          if (attempts >= SIDEBAR_POLL_LIMIT) stopPolling()
        }, SIDEBAR_POLL_MS)
      }
      return () => {
        stopPolling()
        try {
          attributes.disconnect()
        } catch {}
        try {
          view?.removeEventListener?.('resize', sample)
        } catch {}
      }
    }

    function watchPanelRowClicks(layout, doc) {
      if (typeof layout?.toggleSidebar !== 'function' || typeof doc?.addEventListener !== 'function') return () => {}
      const key = Symbol.for('dsh-baton-loop:panel-click-listener')
      const previous = doc[key]
      const registration = { pending: previous?.pending === true, dispose: () => {} }
      previous?.dispose()
      doc[key] = registration
      const Observer = typeof MutationObserver === 'function' ? MutationObserver : undefined
      const observer = Observer && doc.documentElement ? new Observer(() => { registration.pending = false }) : null
      observer?.observe(doc.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-sidebar-collapsed'] })
      let tabTarget = null
      const onKeyDown = event => {
        if (event.isTrusted !== true || event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
        tabTarget = event.target
        queueMicrotask(() => { tabTarget = null })
      }
      const onClick = event => {
        if ((event.isTrusted === false && event.target !== tabTarget) || (typeof event.button === 'number' && event.button !== 0)) return
        const button = event.target?.closest?.('button')
        if (!button?.querySelector?.('[data-baton-loop-panel-icon]')) return
        const frame = doc.querySelector?.('[data-shell-overlay]')?.parentElement
        const nav = button.closest?.('nav')
        const inSidebar = nav && frame?.contains?.(nav)
        const inMenu = button.getAttribute?.('role') === 'menuitem' && button.closest?.('[role="menu"]')
        if (!inSidebar && !inMenu) return
        queueMicrotask(() => {
          if (doc[key] !== registration || event.defaultPrevented || registration.pending) return
          const state = sidebarState(doc)
          if (!state?.wide || state.collapsed) return
          registration.pending = true
          try { layout.toggleSidebar() } catch { registration.pending = false }
        })
      }
      doc.addEventListener('keydown', onKeyDown, true)
      doc.addEventListener('click', onClick, true)
      registration.dispose = () => {
        doc.removeEventListener('keydown', onKeyDown, true)
        doc.removeEventListener('click', onClick, true)
        observer?.disconnect()
        if (doc[key] === registration) delete doc[key]
      }
      return registration.dispose
    }

    /**
     * Mirror the parts of panel state that hold unsent human input into
     * localStorage. Called after every mutation: a keystroke is cheaper to keep
     * than a lost sentence, and the payloads are tiny.
     *
     * Writes are skipped when the draft slice is unchanged: the store also
     * carries busy flags, notices, filters and the issue list, and those mutate
     * far more often than the three payloads below. `localStorage` itself does
     * not hit the disk per call (the browser batches commits), but serializing
     * and shipping the same string on every unrelated mutation is pure waste.
     */
    function draftSignature(next) {
      return JSON.stringify([
        next?.composing === true,
        textOf(next?.newTitle),
        textOf(next?.newBody),
        textOf(next?.newWorkspace),
        textOf(next?.newAssignee),
        textOf(next?.newCriteria),
        next?.newWorktree ?? null,
        typeof next?.issueId === 'string' && next.issueId !== '' ? next.issueId : null,
        tabOf(next?.tab),
        next?.roleDraft ?? null,
      ])
    }
    function persistDraftState(next, storage = panelStorage(), previous = {}) {
      const compose = value => JSON.stringify([value?.composing, value?.newTitle, value?.newBody, value?.newWorkspace, value?.newAssignee, value?.newCriteria, value?.newWorktree ?? null])
      const selection = value => JSON.stringify([value?.issueId, value?.tab])
      if (compose(next) !== compose(previous)) persistCompose(storage, next)
      if (selection(next) !== selection(previous)) persistSelection(storage, next)
      if (JSON.stringify(next?.roleDraft) !== JSON.stringify(previous?.roleDraft)) persistRoleDraft(storage, next.roleDraft)
    }

    function createPanelStore() {
      /** The shell's `remote.agentTeams`, when this instance mounts Agent Teams. */

    // Everything a human can be halfway through typing is restored, not just
    // the board: the client bundle is replaced under them whenever the host or a
    // sibling agent edits this plugin, and losing a sentence then is unacceptable.
    const restoreCompose = readCompose(panelStorage())
    const restoreSelection = readSelection(panelStorage())
    const restoreFilter = readFilter(panelStorage())
    const restoreRoleDraft = readRoleDraft(panelStorage())
    // Drafts saved before ids were generated may carry an empty id: give it one
    // so the read-only id field is never blank.
    if (restoreRoleDraft !== null && textOf(restoreRoleDraft.id) === '') restoreRoleDraft.id = newRoleId([])
    let state = {
      open: false,
      tab: restoreSelection.tab,
      roles: [],
      roleId: restoreRoleDraft === null ? '' : restoreRoleDraft.id,
      roleDraft: restoreRoleDraft ?? newRoleDraft([], []),
      tools: [],
      models: [],
      mcpServers: [],
      skills: [],
      catalog: false,
      roleError: undefined,
      notice: undefined,
      agents: [],
      // sessionId → the shell's pending interaction for that session (question,
      // plan review or approval). Fed by `ctx.inject(['uiSession'], …)` in apply.
      pending: {},
      sessionId: '',
      team: undefined,
      issueId: restoreSelection.issueId,
      issues: [],
      projects: [],
      workspaceOptions: [],
      issue: undefined,
      // Manual worktree merge controls: live status for the selected issue.
      worktreeStatus: undefined,
      worktreeStatusFor: null,
      worktreeStatusLoading: false,
      worktreeStatusError: undefined,
      worktreeUnsupported: false,
      worktreeBusy: false,
      comments: [],
      decisions: [],
      status: undefined,
      // Event tab: one page at a time, newest first. `eventsBefore` is the seq
      // cursor for "load more" and `eventProjects` the per-project counts the
      // host reports for the same snapshot, so the chips cannot disagree with
      // the list.
      events: [],
      eventsTotal: 0,
      eventsHasMore: false,
      eventsProject: '',
      eventProjects: [],
      eventsBefore: 0,
      eventsBusy: false,
      eventsLoaded: false,
      eventsError: undefined,
      // Relations tab: one host payload, scoped to `flowsProject`, plus which of
      // the two views is showing. `flows` stays undefined until the tab opens.
      flows: undefined,
      flowsView: 'state',
      flowsProject: null,
      flowsBusy: false,
      flowsError: undefined,
      error: undefined,
      busy: false,
      // A linked development install can restart its own host from this panel;
      // `status.dev` says whether this host is one, and `restarting` keeps the
      // button from queueing a second relaunch while the first one runs.
      dev: false,
      restarting: false,
      filter: restoreFilter.filter,
      query: restoreFilter.query,
      copied: false,
      assignTo: '',
      composing: restoreCompose.composing,
      newTitle: restoreCompose.title,
      newBody: restoreCompose.body,
      newWorkspace: restoreCompose.workspace,
      newAssignee: restoreCompose.assignee,
      newCriteria: restoreCompose.criteria,
      newWorktree: restoreCompose.worktree,
      listWidth: readListWidth(),
      recentProjects: readRecentProjects(panelStorage()),
      project: readProject(panelStorage()),
      projectOpen: false,
      drafts: readDrafts(panelStorage()),
      density: readDensity(panelStorage()),
      // Settings tab: the last payload, which layer is being edited, and the
      // workspace whose project file is open.
      settings: undefined,
      settingsWorkspace: '',
      settingsDraft: undefined,
      settingsBusy: false,
      settingsError: undefined,
      // Stage pipeline editor (project layer of the settings tab): the last
      // read of `.baton/stages.json`, its form draft, and the raw text used
      // when the file is invalid and cannot be shown as a form.
      stages: undefined,
      stagesWorkspace: '',
      stagesDraft: undefined,
      stagesText: undefined,
      stagesRaw: false,
      stagesBusy: false,
      stagesError: undefined,
    }
      const listeners = new Set()
      let selectionRevision = 0
      return {
        get: () => state,
        selectionRevision: () => selectionRevision,
        set(patch) {
          const previous = state
          state = { ...state, ...patch }
          if (state.issueId !== previous.issueId || state.project !== previous.project) selectionRevision++
          persistDraftState(state, panelStorage(), previous)
          if (Object.hasOwn(patch, 'filter') || Object.hasOwn(patch, 'query')) persistFilter(panelStorage(), state)
          for (const listener of listeners) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    const panel = createPanelStore()

    // ---- session header: the way back to the requirement ----

    /**
     * Order inside `conversation.session.header.actions`. The seat is a single
     * row rendered in ascending order before the session utilities, and shipped
     * entries sit at 10 (sub-agent) and 20 (jobs): 5 keeps this contextual
     * "go back" ahead of them, and the chip stays compact because overflow is
     * clipped and faded.
     */
    const SESSION_BACK_ORDER = 5
    /** Host seat for title-adjacent session actions. */
    const SESSION_ACTION_SLOT = 'conversation.session.header.actions'

    /**
     * The requirement a session is bound to.
     *
     * Two fields bind a session: `leadSessionId` (the session that works on the
     * requirement) and `mainSessionId` (the session that created it). The lead
     * wins while it is alive; a creator keeps its way back once the lead is
     * retired. Closed requirements still answer — the binding is the criterion,
     * not the workflow state.
     */
    function issueForSession(issues, sessionId) {
      if (!Array.isArray(issues)) return null
      if (typeof sessionId !== 'string' || sessionId === '') return null
      const bound = issues.filter(issue => issue !== null && typeof issue === 'object')
      return bound.find(issue => issue.leadSessionId === sessionId)
        ?? bound.find(issue => issue.mainSessionId === sessionId)
        ?? null
    }

    /** A jump that arrived while the page was unmounted. */
    let pendingJump = null
    const jumpListeners = new Set()

    /**
     * Ask the workbench page to show one requirement.
     *
     * The page can already be mounted (the shell keeps the last `main` panel
     * alive behind a conversation) or not mounted yet, so the request goes to
     * both: `panel.set` persists the selection for a later mount, and the
     * subscribers catch a page that is mounted but hidden. localStorage alone
     * is not enough — a mounted page never re-reads it.
     */
    function requestJump(issueId) {
      if (typeof issueId !== 'string' || issueId === '') return
      panel.set({ tab: 'req', issueId, issue: undefined, busy: true, error: undefined })
      pendingJump = issueId
      for (const listener of [...jumpListeners]) {
        try {
          listener(issueId)
        } catch (error) {
          dbg(`jump: listener failed: ${messageOf(error)}`)
        }
      }
    }

    function takeJump() {
      const issueId = pendingJump
      pendingJump = null
      return issueId
    }

    function subscribeJump(listener) {
      jumpListeners.add(listener)
      return () => { jumpListeners.delete(listener) }
    }

    /**
     * The header action's click: request the jump, then open the whole page.
     * `layout` is optional and `selectPanel` throws for an unregistered panel,
     * so both failures stay silent — the pending jump still lands the next time
     * the page is opened.
     */
    function jumpBack(layout, issue) {
      if (issue === null || typeof issue !== 'object') return
      if (typeof issue.id !== 'string' || issue.id === '') return
      requestJump(issue.id)
      if (layout === undefined || layout === null || typeof layout.selectPanel !== 'function') return
      try {
        layout.selectPanel(PANEL_ID)
      } catch (error) {
        dbg(`jump: selectPanel failed: ${messageOf(error)}`)
      }
    }

    /**
     * Load one requirement into the page without reseeding the list first.
     *
     * The list is filtered by project and a jump can point at a row the current
     * filter hides, so widen to that requirement's project; an "all projects"
     * filter (`''`) already shows every row and is left alone.
     */
    async function jumpToIssue(remote, t, issueId) {
      if (typeof issueId !== 'string' || issueId === '') return
      const generation = ++issueGeneration
      const isCurrent = () => generation === issueGeneration && panel.get().issueId === issueId
      panel.set({ tab: 'req', issueId, issue: undefined, busy: true, error: undefined })
      try {
        const view = await callRpc(remote.getIssue(issueId))
        if (!isCurrent()) return
        const current = panel.get()
        const project = projectKey(view.issue)
        if (current.project !== '' && current.project !== project) panel.set({ project })
        await refresh(remote, t)
        if (!isCurrent()) return
        panel.set({ issue: view.issue, comments: view.comments, decisions: view.decisions, busy: false })
      } catch (error) {
        if (!isCurrent()) return
        panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
      }
    }

    /**
     * Default roster, mirrored from the host seeds. The host seeds on boot, but
     * a running host that predates that change (or a store created between
     * releases) would leave the assign picker empty, so the panel backfills once
     * — `roleSave` is idempotent per id.
     */
    const ROLE_SEEDS = [
      {
        id: 'steward',
        name: '大总管',
        prompt: '接需求、判断优先级，按机器人能力与余量派单、跟踪进度并推动验收后收尾\n你是大总管：负责接住所有需求、判断优先级、指派给合适的角色、跟踪进度并在需求验收后推动收尾。先读需求再动手；需要别人干活时先用 baton_bot_list 看各机器人的能力、工具/技能与占用（running/load），再按能力和余量用 baton_issue_assign 或 baton_task_dispatch 派给最合适的机器人，不要自己闷头改代码。',
      },
    ]
    let seeded = false

    /** useSyncExternalStore when the host React has it; a small fallback otherwise. */
    function usePanel() {
      const ReactUse = React
      if (typeof ReactUse.useSyncExternalStore === 'function') {
        return ReactUse.useSyncExternalStore(panel.subscribe, panel.get, panel.get)
      }
      const [state, setState] = ReactUse.useState(panel.get())
      ReactUse.useEffect(() => panel.subscribe(() => setState(panel.get())), [])
      return state
    }

    // ---- components ----

    /** The key an issue and a project option are matched on (mirrors `workspaceIdOf` on the host). */
    /**
     * Canonical key for a project: the same one the host buckets issues by
     * (`workspaceIdOf`: workspace id, else workspace path). Registry rows carry
     * both `id` and `path`, so the id has to win — otherwise picking a project
     * chip filters by path while its issues were bucketed by id and the list
     * comes back empty.
     */
    function projectKey(entry) {
      if (entry === undefined || entry === null) return ''
      if (typeof entry.workspaceId === 'string' && entry.workspaceId !== '') return entry.workspaceId
      if (typeof entry.workspacePath === 'string' && entry.workspacePath !== '') return entry.workspacePath
      if (typeof entry.id === 'string' && entry.id !== '') return entry.id
      if (typeof entry.path === 'string' && entry.path !== '') return entry.path
      return '(none)'
    }

    /** Display title for a project option (`{id,title,path}`) or an issue's workspace fields. */
    function projectTitle(t, entry) {
      if (entry !== undefined && entry !== null) {
        // An issue's own `title` is the issue title, so project naming reads the
        // workspace fields only — never `entry.title` on an issue.
        const title = typeof entry.workspaceTitle === 'string' ? entry.workspaceTitle : entry.title
        if (typeof title === 'string' && title !== '') return title
        const path = typeof entry.workspacePath === 'string' ? entry.workspacePath : entry.path
        if (typeof path === 'string' && path !== '') return path.split('/').filter(Boolean).pop() ?? path
      }
      return t('projectNone')
    }

    /**
     * The pinned chips are shortcuts to the other projects: the selected one is
     * already written on the trigger they sit next to, so keeping it in the row
     * only produces two identical labels (user report).
     */
    function otherRecentProjects(recent, selected) {
      const list = Array.isArray(recent) ? recent : []
      return list.filter(key => typeof key === 'string' && key !== '' && key !== selected)
    }

    /** Issue rows repeat the project name only while the top select is "all projects". */
    function showsProjectLabel(state) {
      return (state.project ?? '') === ''
    }

    /**
     * The detail footer holds at most one input. While a requirement waits for
     * the human verdict the review card already carries the note field and the
     * two verdict buttons, so the plain comment box is hidden instead of sitting
     * right above it looking like the same thing twice (user request).
     */
    function showsCommentBox(issue) {
      return !(issue !== undefined && issue !== null && issue.state === 'awaiting_acceptance')
    }

    /**
     * Accepting needs no note, so it is the only button until the reviewer
     * starts typing; a note is exactly what a rejection sends back, so the
     * reject button appears with the first character (user request: one click
     * to accept, one click to reject once you have said why).
     */
    function reviewButtons(note) {
      const text = typeof note === 'string' ? note.trim() : ''
      return text === '' ? ['accept'] : ['reject', 'accept']
    }

    /**
     * Which states still offer the header's "end this requirement" valve.
     *
     * `pool` / `open` used to be left out, so a requirement that was never
     * assigned could not be dropped at all (user report, 2026-11-22); the host
     * has always accepted `pool|open → closed`. `accepted` / `done` finished
     * their journey and `closed` already ended, so neither shows the button.
     */
    const CLOSABLE_STATES = ['pool', 'open', 'ready', 'in_progress', 'blocked', 'awaiting_acceptance']
    function canCloseIssue(issue) {
      return issue !== undefined && issue !== null && CLOSABLE_STATES.includes(issue.state)
    }

    /** Short "how long ago" label; absolute date beyond a day. */
    function relTime(ts) {
      if (typeof ts !== 'number' || Number.isNaN(ts)) return ''
      const diff = Date.now() - ts
      if (diff < 60e3) return 'now'
      if (diff < 3600e3) return `${Math.round(diff / 60e3)}m`
      if (diff < 86400e3) return `${Math.round(diff / 3600e3)}h`
      return new Date(ts).toLocaleDateString()
    }

    /** Localized state text, falling back to the raw state. */
    function stateLabel(t, state) {
      const key = `state_${state}`
      const text = t(key)
      return text === key ? state : text
    }

    /** How long an idle worker gets before the board calls it stalled. */
    const IDLE_GRACE_MS = 60e3

    /** Live status of a session as the host reports it ('running' | 'idle'), or undefined when gone. */
    function sessionStatus(agents, sessionId) {
      if (!Array.isArray(agents) || typeof sessionId !== 'string' || sessionId === '') return undefined
      const agent = agents.find(item => item !== null && item !== undefined && item.sessionId === sessionId)
      return agent === undefined ? undefined : agent.status
    }

    function unavailableSessionOrigin(t, issue, status) {
      if (!issue?.leadSessionId || status !== undefined) return null
      const origin = typeof issue.sessionOrigin === 'string' ? issue.sessionOrigin.trim() : ''
      return t('sessionOrigin').replace('{origin}', origin || t('sessionOriginUnknown'))
    }

    /**
     * The short, renderable face of one pending interaction from the shell's
     * `uiSession.pendingInteractions` registry (a question, a plan review or an
     * approval). Keeping only these fields makes the value safe to hold in panel
     * state and lets a bundle swap keep rendering it.
     */
    function pendingSummary(interaction) {
      if (interaction === undefined || interaction === null || typeof interaction !== 'object') return undefined
      const questions = Array.isArray(interaction.questions) ? interaction.questions : []
      const first = questions[0] ?? {}
      return {
        kind: typeof interaction.kind === 'string' && interaction.kind !== '' ? interaction.kind : 'question',
        count: questions.length,
        header: typeof first.header === 'string' ? first.header.trim() : '',
        question: typeof first.question === 'string' ? first.question.trim() : '',
        toolName: typeof interaction.toolName === 'string' ? interaction.toolName : '',
        reason: typeof interaction.reason === 'string' ? interaction.reason.trim() : '',
      }
    }

    /** `sessionId -> pendingSummary` for the whole live map, ready for panel state. */
    function pendingDecisions(interactions) {
      const out = {}
      if (interactions === undefined || interactions === null || typeof interactions.forEach !== 'function') return out
      interactions.forEach((interaction, sessionId) => {
        const summary = pendingSummary(interaction)
        const id = typeof interaction?.sessionId === 'string' && interaction.sessionId !== '' ? interaction.sessionId : sessionId
        if (summary !== undefined && typeof id === 'string' && id !== '') out[id] = summary
      })
      return out
    }

    /**
     * Normalize whichever pending-interaction feed this client build exposes.
     *
     * The installed web client publishes `uiSession.sessionStatus` (rows carry
     * `pendingInteraction`); the source checkout publishes the older
     * `uiSession.pendingInteractions` map directly. Both are
     * `HostObservable<ReadonlyMap<SessionId, …>>`, so the panel only needs a
     * `getSnapshot()`/`subscribe()` pair over sessionId → interaction.
     */
    function pendingFeed(uiSession) {
      if (uiSession === undefined || uiSession === null) return undefined
      const status = uiSession.sessionStatus
      if (status !== undefined && status !== null && typeof status.getSnapshot === 'function') {
        return {
          getSnapshot: () => {
            const out = new Map()
            for (const [sessionId, row] of status.getSnapshot()) {
              if (row?.pendingInteraction !== undefined && row.pendingInteraction !== null) out.set(sessionId, row.pendingInteraction)
            }
            return out
          },
          subscribe: listener => status.subscribe(listener),
        }
      }
      const pending = uiSession.pendingInteractions
      if (pending !== undefined && pending !== null && typeof pending.getSnapshot === 'function') return pending
      return undefined
    }

    /** The pending interaction belonging to one requirement's session, if any. */
    function pendingDecision(pending, issue) {
      if (pending === undefined || pending === null || typeof pending !== 'object' || issue === undefined || issue === null) return undefined
      for (const id of [issue.leadSessionId, issue.mainSessionId]) {
        if (typeof id === 'string' && id !== '' && pending[id] !== undefined) return pending[id]
      }
      return undefined
    }

    /** One line naming what that session is blocked on. */
    function pendingText(pending, t) {
      if (pending === undefined || pending === null) return ''
      if (pending.kind === 'approval') {
        return pending.toolName === ''
          ? t('decisionApproval')
          : t('decisionApprovalTool').replace('{tool}', pending.toolName)
      }
      const base = pending.question === ''
        ? t('decisionQuestionNoText')
        : t('decisionQuestion').replace('{question}', pending.question)
      return pending.count > 1 ? `${base} ${t('decisionMore').replace('{count}', String(pending.count - 1))}` : base
    }

    /**
     * Why this requirement is waiting on a human, or null when it is not.
     *
     * `blocked` and `awaiting_acceptance` are explicit human steps. A live
     * pending interaction (the shell knows this session is blocked on this
     * browser's answer) is the clearest signal of all and applies whatever the
     * workflow state is — an accepted requirement whose session asked something
     * new is still waiting on you. `in_progress` only is not: the follow-up
     * session owns it — unless that session is missing, gone, or went idle
     * without submitting, in which case nothing will move it again (the host
     * only re-creates sessions that vanished from `agents.list()`, and an idle
     * session is still listed).
     */
    function needsMeReason(issue, agents, now = Date.now(), pending = undefined) {
      if (issue === undefined || issue === null) return null
      // A block the agent can clear itself (`blockedNeeds: 'agent'`) is not yours.
      if (issue.state === 'blocked' && blockNeeds(issue) === 'human') return 'blocked'
      if (issue.state === 'awaiting_acceptance') return 'review'
      if (pending !== undefined && pending !== null && issue.state !== 'closed') return 'decision'
      if (issue.state !== 'in_progress') return null
      const lead = issue.leadSessionId
      if (typeof lead !== 'string' || lead === '') return 'unbound'
      const status = sessionStatus(agents, lead)
      if (status === undefined) return 'ended'
      if (status === 'running') return null
      const updatedAt = typeof issue.updatedAt === 'number' ? issue.updatedAt : 0
      return now - updatedAt >= IDLE_GRACE_MS ? 'idle' : null
    }

    /** Localized `<prefix><token>` text: `L-target` → `levelL_target`, `issue.created` → `event_issue_created`, dots and dashes becoming `_`. */
    function tokenLabel(t, prefix, value) {
      const key = `${prefix}${String(value ?? '').replace(/[^A-Za-z0-9]+/g, '_')}`
      return t(key) === key ? String(value ?? '') : t(key)
    }
    const levelLabel = (t, level) => tokenLabel(t, 'level', level)
    const eventLabel = (t, type) => tokenLabel(t, 'event_', type)

    function shortId(id) {
      return typeof id === 'string' && id.length > 10 ? `…${id.slice(-8)}` : String(id ?? '')
    }

    /** A five-digit code derived from the full id, stable across reloads. */
    function issueCode(id) {
      let hash = 0x811c9dc5
      const text = String(id ?? '')
      for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return String(hash % 100000).padStart(5, '0')
    }

    /** How long the id chip keeps the "copied" face before it returns to the id. */
    const ID_COPIED_MS = 1500

    /** The id chip's face and tooltip; the tooltip always carries the full id. */
    function idChipView(t, id, copied) {
      const full = String(id ?? '')
      return {
        text: copied === true ? t('idCopied') : `#${issueCode(full)}`,
        title: `${full} · ${t('idCopyHint')}`,
      }
    }

    // ---- markdown -----------------------------------------------------------
    //
    // The body is written by agents as Markdown, so the detail pane has to read
    // it as Markdown. There is no host Markdown module in the frozen loader, and
    // dangerouslySetInnerHTML over agent-written text is not an option, so this
    // is a deliberately small block parser: the shapes people actually write in
    // a requirement (headings, lists, fences, quotes, rules, inline marks and
    // links) rendered as React elements, which escape everything by default.

    const MD_FENCE = /^\s*```([\w+#.-]*)\s*$/
    const MD_RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
    const MD_QUOTE = /^\s{0,3}>\s?/
    const MD_UL = /^\s{0,3}[-*+]\s+/
    const MD_OL = /^\s{0,3}\d+[.)]\s+/

    /**
     * Split Markdown into renderable blocks.
     * @param source - raw text.
     * @returns block descriptors (never HTML).
     */
    function parseMarkdown(source) {
      const text = typeof source === 'string' ? source.replace(/\r\n?/g, '\n') : ''
      const lines = text.split('\n')
      const blocks = []
      let paragraph = []
      const flush = () => {
        if (paragraph.length === 0) return
        blocks.push({ type: 'p', text: paragraph.join('\n') })
        paragraph = []
      }
      let index = 0
      while (index < lines.length) {
        const line = lines[index]
        if (line.trim() === '') {
          flush()
          index += 1
          continue
        }
        const fence = MD_FENCE.exec(line)
        if (fence !== null) {
          flush()
          const body = []
          index += 1
          while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
            body.push(lines[index])
            index += 1
          }
          if (index < lines.length) index += 1
          blocks.push({ type: 'code', lang: fence[1] ?? '', text: body.join('\n') })
          continue
        }
        const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
        if (heading !== null) {
          flush()
          blocks.push({ type: 'h', level: heading[1].length, text: heading[2] })
          index += 1
          continue
        }
        if (MD_RULE.test(line)) {
          flush()
          blocks.push({ type: 'hr' })
          index += 1
          continue
        }
        if (MD_QUOTE.test(line)) {
          flush()
          const quote = []
          while (index < lines.length && MD_QUOTE.test(lines[index])) {
            quote.push(lines[index].replace(MD_QUOTE, ''))
            index += 1
          }
          blocks.push({ type: 'quote', text: quote.join('\n') })
          continue
        }
        if (MD_UL.test(line)) {
          flush()
          const items = []
          while (index < lines.length && MD_UL.test(lines[index])) {
            items.push(lines[index].replace(MD_UL, '').replace(/^\[[ xX]\]\s*/, ''))
            index += 1
          }
          blocks.push({ type: 'ul', items })
          continue
        }
        if (MD_OL.test(line)) {
          flush()
          const items = []
          while (index < lines.length && MD_OL.test(lines[index])) {
            items.push(lines[index].replace(MD_OL, ''))
            index += 1
          }
          blocks.push({ type: 'ol', items })
          continue
        }
        paragraph.push(line)
        index += 1
      }
      flush()
      return blocks
    }

    const MD_INLINE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\([^) \n]+\))/g

    /**
     * Split one line of inline Markdown into marks and text.
     * @param text - raw inline text.
     * @returns inline descriptors.
     */
    function parseInline(text) {
      const source = String(text ?? '')
      const nodes = []
      let last = 0
      let match
      MD_INLINE.lastIndex = 0
      while ((match = MD_INLINE.exec(source)) !== null) {
        if (match.index > last) nodes.push({ type: 'text', text: source.slice(last, match.index) })
        const token = match[0]
        if (token.startsWith('`')) nodes.push({ type: 'code', text: token.slice(1, -1) })
        else if (token.startsWith('**') || token.startsWith('__')) nodes.push({ type: 'strong', text: token.slice(2, -2) })
        else if (token.startsWith('~~')) nodes.push({ type: 'del', text: token.slice(2, -2) })
        else if (token.startsWith('*') || token.startsWith('_')) nodes.push({ type: 'em', text: token.slice(1, -1) })
        else {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
          if (link !== null) nodes.push({ type: 'link', text: link[1], href: link[2] })
          else nodes.push({ type: 'text', text: token })
        }
        last = MD_INLINE.lastIndex
      }
      if (last < source.length) nodes.push({ type: 'text', text: source.slice(last) })
      return nodes
    }

    /** Only web and in-app hrefs survive: `javascript:` never reaches an anchor. */
    function safeHref(href) {
      const value = String(href ?? '').trim()
      if (/^https?:\/\//i.test(value)) return value
      // Protocol-relative URLs inherit the host's scheme; keep them out too.
      if (value.startsWith('//')) return null
      if (value.startsWith('/') || value.startsWith('#')) return value
      return null
    }

    function renderInline(text) {
      return parseInline(text).map((node, index) => {
        if (node.type === 'code') return h('code', { key: index }, node.text)
        if (node.type === 'strong') return h('strong', { key: index }, node.text)
        if (node.type === 'em') return h('em', { key: index }, node.text)
        if (node.type === 'del') return h('del', { key: index }, node.text)
        if (node.type === 'link') {
          const href = safeHref(node.href)
          return href === null
            ? h('span', { key: index }, node.text)
            : h('a', { key: index, href, target: '_blank', rel: 'noreferrer noopener' }, node.text)
        }
        return node.text
      })
    }

    /** Render Markdown text as React nodes (no HTML string ever). */
    function renderMarkdown(source) {
      const blocks = parseMarkdown(source)
      if (blocks.length === 0) return null
      return h('div', { className: 'wb-md' }, blocks.map((block, index) => {
        const key = `md-${index}`
        if (block.type === 'p') return h('p', { key }, renderInline(block.text))
        if (block.type === 'h') return h(`h${Math.min(block.level, 4)}`, { key }, renderInline(block.text))
        if (block.type === 'code') return h('pre', { key }, h('code', null, block.text))
        if (block.type === 'quote') return h('blockquote', { key }, renderInline(block.text))
        if (block.type === 'hr') return h('hr', { key })
        if (block.type === 'ul' || block.type === 'ol') {
          return h(block.type, { key }, block.items.map((item, itemIndex) => h('li', { key: itemIndex }, renderInline(item))))
        }
        return null
      }))
    }

    // ---- glyphs -------------------------------------------------------------

    /** Icon path data from client.styles.js (pure data); {} until that chunk loads. */
    let GLYPH_PATHS = {}

    /** Small stroked icon; no dependency on the host icon set. */
    function Glyph(props) {
      const size = props.size ?? 13
      const paths = GLYPH_PATHS[props.name] ?? []
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths.map((d, index) => h('path', { key: index, d })))
    }

    // ---- issue presentation -------------------------------------------------

    /** Every workflow state maps to one tone, so pills never look half-styled. */
    const STATE_TONES = Object.freeze({
      pool: 'neutral',
      open: 'neutral',
      queued: 'neutral',
      ready: 'info',
      running: 'warn',
      in_progress: 'warn',
      blocked: 'danger',
      failed: 'danger',
      awaiting_acceptance: 'review',
      accepted: 'success',
      done: 'success',
      closed: 'muted',
      cancelled: 'muted',
    })

    function stateTone(state) {
      return STATE_TONES[state] ?? 'neutral'
    }

    /** Comments and wake decisions share one chronological stream. */
    function activityOf(comments, decisions) {
      const items = []
      for (const comment of Array.isArray(comments) ? comments : []) {
        items.push({ kind: 'comment', key: `c:${comment.id}`, ts: typeof comment.ts === 'number' ? comment.ts : 0, comment })
      }
      for (const decision of Array.isArray(decisions) ? decisions : []) {
        items.push({
          kind: 'decision',
          key: `d:${decision.seq}:${decision.level ?? ''}`,
          ts: typeof decision.decidedAt === 'number' ? decision.decidedAt : 0,
          decision,
        })
      }
      return items.sort((left, right) => {
        if (left.ts !== right.ts) return left.ts - right.ts
        return left.key < right.key ? -1 : left.key > right.key ? 1 : 0
      })
    }

    /** Routine wake decisions fold behind one row; comments and blocked gate results stay visible. */
    function groupActivity(items) {
      const out = []
      for (const item of Array.isArray(items) ? items : []) {
        const routine = item.kind === 'decision'
          && item.decision !== undefined
          && !item.decision.suppressed
        const last = out[out.length - 1]
        if (routine && last !== undefined && last.kind === 'group') {
          last.items.push(item)
          continue
        }
        if (routine) {
          out.push({ kind: 'group', key: 'g:' + item.key, items: [item] })
          continue
        }
        out.push(item)
      }
      return out
    }

    async function copyText(text) {
      try {
        if (navigator.clipboard !== undefined) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {}
      try {
        const area = document.createElement('textarea')
        area.value = text
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        area.remove()
        return ok
      } catch {
        return false
      }
    }

    /**
     * The sidebar row's glyph: the shell draws the row and its label. It is a
     * desk with a screen on it — a workbench, which is what the panel is —
     * drawn here rather than borrowed from the host icon set, whose closest
     * glyphs read as "tasks" (checklist), "apps" (grid) or "performance"
     * (gauge) and left users unable to tell what the row opens. The artwork
     * follows the host's drawing rules so it matches its neighbours: 16-unit
     * viewBox, 1px `currentColor` stroke, round joins. The glyph is returned
     * directly, not wrapped: the shell's glyph slot expects the icon as its
     * direct child, and a wrapper would raise its baseline.
     */
    function PanelIcon(props) {
      const size = props.size ?? 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-baton-loop-panel-icon': '',
      },
        h('rect', { key: 'screen', x: 4, y: 2.25, width: 8, height: 5.5, rx: 1 }),
        h('path', { key: 'stand', d: 'M8 7.75v1.5' }),
        h('path', { key: 'bench', d: 'M1.5 9.75h13' }),
        h('path', { key: 'legs', d: 'M3.25 9.75v3.75M12.75 9.75v3.75' }),
      )
    }

    /**
     * Read the settings payload for one scope. A workspace key selects the
     * project layer; an empty key reads the global one.
     */
    let settingsGeneration = 0
    async function loadSettings(remote, t, workspace) {
      const generation = ++settingsGeneration
      panel.set({ settingsBusy: true, settingsError: undefined })
      try {
        const requested = typeof workspace === 'string' ? workspace : ''
        const data = await callRpc(remote.settings(requested))
        if (generation !== settingsGeneration) return false
        const project = data.project ?? null
        const layer = project === null || requested === '' ? 'global' : 'project'
        panel.set({
          settings: data,
          settingsWorkspace: layer === 'global' ? '' : requested,
          settingsDraft: settingsFormValues(data.global, project?.values, layer),
          settingsBusy: false,
        })
        // The stage pipeline is per project: load it with the project layer and
        // drop the previous project's draft when the scope moves.
        if (layer === 'project') void loadStages(remote, t, requested)
        else if (panel.get().stages !== undefined || panel.get().stagesWorkspace !== '') {
          panel.set({ stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesBusy: false, stagesError: undefined })
        }
        return true
      } catch (error) {
        if (generation === settingsGeneration) panel.set({ settingsBusy: false, settingsError: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }

    /** Save the layer the settings tab is editing, then reload it. */
    async function saveSettings(remote, t) {
      const state = panel.get()
      const data = state.settings
      if (data === null || data === undefined) return false
      const workspace = state.settingsWorkspace ?? ''
      const layer = workspace === '' ? 'global' : 'project'
      if (layer === 'project' && workspace === '') {
        panel.set({ settingsError: t('settingsPickProject') })
        return false
      }
      const revision = layer === 'project' ? data.project?.revision : ''
      if (typeof revision !== 'string' || (layer === 'project' && revision === '')) {
        panel.set({ settingsError: t('settingsNeedsRestart') })
        return false
      }
      const generation = settingsGeneration
      panel.set({ settingsBusy: true, settingsError: undefined })
      try {
        const result = await callRpc(remote.saveSettings(layer, workspace, JSON.stringify(state.settingsDraft ?? {}), revision))
        if (generation !== settingsGeneration) return true
        const global = result.global ?? data.global
        const project = result.project ?? data.project
        panel.set({
          settings: { ...data, global, project },
          settingsDraft: settingsFormValues(global, project?.values, layer),
          settingsBusy: false,
          notice: t('settingsSaved'),
        })
        // `devMode` changes what the header draws, so re-read the status instead of
        // assuming this panel already knows the answer.
        await refresh(remote, t)
        return true
      } catch (error) {
        if (generation === settingsGeneration) {
          const message = messageOf(error)
          const stale = message.includes('gateway/arguments-invalid') && message.includes('revision')
          panel.set({ settingsBusy: false, settingsError: stale ? t('settingsNeedsRestart') : `${t('failed')}: ${message}` })
        }
        return false
      }
    }

    // ---- stage pipeline editor ---------------------------------------------

    /** Form rows for the editor: every field a string so inputs stay controlled. */
    function toStageDrafts(stages) {
      return (Array.isArray(stages) ? stages : []).map(stage => ({
        id: typeof stage?.id === 'string' ? stage.id : '',
        label: typeof stage?.label === 'string' ? stage.label : '',
        bot: typeof stage?.bot === 'string' ? stage.bot : '',
        reviewer: typeof stage?.reviewer === 'string' ? stage.reviewer : '',
        gate: stage?.gate === 'reviewer' || stage?.gate === 'human' ? stage.gate : 'none',
        maxRounds: Number.isInteger(stage?.maxRounds) ? String(stage.maxRounds) : '',
        timeoutMs: Number.isInteger(stage?.timeoutMs) ? String(stage.timeoutMs) : '',
        criteria: (Array.isArray(stage?.criteria) ? stage.criteria : []).map(criterion => ({
          text: typeof criterion?.text === 'string' ? criterion.text : '',
          command: typeof criterion?.command === 'string' ? criterion.command : '',
        })),
      }))
    }

    /** The stages array a form draft describes; the host parser validates it. */
    function stagesFromDrafts(drafts) {
      return (Array.isArray(drafts) ? drafts : []).map(stage => {
        const entry = { id: String(stage?.id ?? '').trim(), label: String(stage?.label ?? '').trim() }
        const bot = String(stage?.bot ?? '').trim()
        if (bot !== '') entry.bot = bot
        const reviewer = String(stage?.reviewer ?? '').trim()
        if (reviewer !== '') entry.reviewer = reviewer
        if (stage?.gate === 'reviewer' || stage?.gate === 'human') entry.gate = stage.gate
        const maxRounds = String(stage?.maxRounds ?? '').trim()
        if (maxRounds !== '') entry.maxRounds = Number(maxRounds)
        const timeoutMs = String(stage?.timeoutMs ?? '').trim()
        if (timeoutMs !== '') entry.timeoutMs = Number(timeoutMs)
        const criteria = (Array.isArray(stage?.criteria) ? stage.criteria : [])
          .map(criterion => ({
            text: String(criterion?.text ?? '').trim(),
            ...(String(criterion?.command ?? '').trim() !== '' ? { command: String(criterion?.command).trim() } : {}),
          }))
          .filter(criterion => criterion.text !== '' || criterion.command !== undefined)
        if (criteria.length > 0) entry.criteria = criteria
        return entry
      })
    }

    /** The complete `.baton/stages.json` body the form draft saves. */
    function stagesFileText(drafts) {
      return `${JSON.stringify({ version: 1, stages: stagesFromDrafts(drafts) }, null, 2)}\n`
    }

    let stagesGeneration = 0
    /**
     * Read one project's stage file for the editor. A host that predates the
     * `stages` Remote method (hot-swapped client, hard constraint 20) gets an
     * explicit restart message instead of an empty editor.
     */
    async function loadStages(remote, t, workspace) {
      const generation = ++stagesGeneration
      const key = typeof workspace === 'string' ? workspace : ''
      if (key === '') {
        panel.set({ stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesBusy: false, stagesError: undefined })
        return false
      }
      if (typeof remote.stages !== 'function' || typeof remote.saveStages !== 'function') {
        panel.set({ stages: undefined, stagesWorkspace: key, stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesBusy: false, stagesError: t('stagesNeedsRestart') })
        return false
      }
      panel.set({ stagesBusy: true, stagesError: undefined })
      try {
        const data = await callRpc(remote.stages(key))
        if (generation !== stagesGeneration) return false
        const invalid = typeof data?.error === 'string' && data.error !== ''
        panel.set({
          stages: data,
          stagesWorkspace: key,
          stagesDraft: invalid ? undefined : { stages: toStageDrafts(data?.stages) },
          stagesText: typeof data?.text === 'string' ? data.text : '',
          stagesRaw: invalid,
          stagesBusy: false,
        })
        return true
      } catch (error) {
        if (generation !== stagesGeneration) return false
        panel.set({ stagesBusy: false, stagesWorkspace: key, stages: undefined, stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesError: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }

    /** Validate + save the editor's draft (form or raw) under its loaded revision. */
    async function saveStages(remote, t) {
      const state = panel.get()
      const workspace = state.stagesWorkspace ?? ''
      const data = state.stages
      if (workspace === '' || data === null || data === undefined) return false
      if (typeof remote.saveStages !== 'function') {
        panel.set({ stagesError: t('stagesNeedsRestart') })
        return false
      }
      const revision = typeof data.revision === 'string' ? data.revision : ''
      if (revision === '') {
        panel.set({ stagesError: t('stagesNeedsRestart') })
        return false
      }
      const text = state.stagesRaw === true || (typeof data.error === 'string' && data.error !== '')
        ? (state.stagesText ?? '')
        : stagesFileText(state.stagesDraft?.stages ?? [])
      const generation = stagesGeneration
      panel.set({ stagesBusy: true, stagesError: undefined })
      try {
        const result = await callRpc(remote.saveStages(workspace, text, revision))
        if (generation !== stagesGeneration || panel.get().stagesWorkspace !== workspace) return true
        panel.set({
          stages: result,
          stagesWorkspace: workspace,
          stagesDraft: { stages: toStageDrafts(result?.stages) },
          stagesText: typeof result?.text === 'string' ? result.text : text,
          stagesRaw: false,
          stagesBusy: false,
          notice: t('stagesSaved'),
        })
        // The detail's stageDefs and the relation view both read this file.
        const opened = panel.get().issueId
        if (opened !== null && opened !== undefined && opened !== '') void openIssue(remote, t, opened)
        if ((panel.get().tab ?? 'req') === 'flows') void loadFlows(remote, t)
        return true
      } catch (error) {
        if (generation === stagesGeneration && panel.get().stagesWorkspace === workspace) {
          panel.set({ stagesBusy: false, stagesError: `${t('failed')}: ${messageOf(error)}` })
        }
        return false
      }
    }

    let refreshGeneration = 0
    let issueGeneration = 0
    let eventsGeneration = 0
    /** Event tab page size; the host caps a page at 200. */
    const EVENT_PAGE = 100

    /**
     * One page of bus events. The tab opens on "all projects" and pages with a
     * seq cursor, so the 283rd event is one "load more" away instead of hidden
     * behind a fixed slice of the newest 200.
     */
    async function loadEvents(remote, t, options = {}) {
      const reset = options.reset === true
      const project = typeof options.project === 'string' ? options.project : (panel.get().eventsProject ?? '')
      const before = reset ? 0 : panel.get().eventsBefore ?? 0
      const generation = ++eventsGeneration
      const isCurrent = () => generation === eventsGeneration && (panel.get().eventsProject ?? '') === project
      if (typeof remote.listEvents !== 'function') {
        // Host half is older than this bundle (hard constraint 20): say so instead
        // of showing an empty list that looks like "no events".
        panel.set({
          eventsBusy: false,
          eventsLoaded: true,
          eventsError: t('eventsNeedsRestart'),
          ...(reset ? { events: [], eventsTotal: 0, eventsHasMore: false, eventsBefore: 0 } : {}),
        })
        return false
      }
      panel.set({ eventsBusy: true, eventsError: undefined, ...(reset ? { events: [], eventsTotal: 0, eventsBefore: 0 } : {}) })
      try {
        const page = await callRpc(remote.listEvents(EVENT_PAGE, project, before))
        if (!isCurrent()) return false
        const items = reset ? page.items : (panel.get().events ?? []).concat(page.items)
        const oldest = items.length === 0 ? 0 : items[items.length - 1].seq
        panel.set({
          events: items,
          eventsTotal: typeof page.total === 'number' ? page.total : items.length,
          eventsHasMore: typeof page.hasMore === 'boolean' ? page.hasMore : page.items.length >= EVENT_PAGE,
          eventProjects: Array.isArray(page.projects) ? page.projects : panel.get().eventProjects ?? [],
          eventsBefore: oldest,
          eventsBusy: false,
          eventsLoaded: true,
        })
        return true
      } catch (error) {
        if (isCurrent()) panel.set({ eventsBusy: false, eventsLoaded: true, eventsError: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }
    let flowsGeneration = 0
    /**
     * One relation snapshot for one project. The host derives it from its own
     * policy/state modules, so this loader only moves data into the panel and
     * guards against a host that predates the `flows` RPC.
     */
    async function loadFlows(remote, t, options = {}) {
      const project = typeof options.project === 'string' ? options.project : (panel.get().project ?? '')
      const generation = ++flowsGeneration
      const isCurrent = () => generation === flowsGeneration && (panel.get().project ?? '') === project
      // A snapshot is only meaningful for the project it was read for: drop the
      // old one when the scope moves so the header and the rows cannot disagree.
      const changed = (panel.get().flowsProject ?? null) !== project
      if (typeof remote.flows !== 'function') {
        panel.set({ flowsBusy: false, flowsProject: project, flowsError: t('flowsNeedsRestart'), ...(changed ? { flows: undefined } : {}) })
        return false
      }
      panel.set({ flowsBusy: true, flowsError: undefined, ...(changed ? { flows: undefined } : {}) })
      try {
        const data = await callRpc(remote.flows(project))
        if (!isCurrent()) return false
        panel.set({ flows: data, flowsBusy: false, flowsProject: project })
        return true
      } catch (error) {
        if (isCurrent()) panel.set({ flowsBusy: false, flowsProject: project, flowsError: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }

    async function refresh(remote, t) {
      const generation = ++refreshGeneration
      panel.set({ busy: true, error: undefined })
      const current = panel.get()
      const isCurrent = () => generation === refreshGeneration && panel.get().project === current.project
      try {
        const list = await callRpc(remote.listIssues(200, current.project ?? ''))
        const projects = await callRpc(remote.workspaces())
        // The compose picker needs the real registry: `workspaces()` only lists
        // projects that already own an issue, so a fresh board had nothing to pick.
        const workspaceOptions = await callRpc(remote.workspaceOptions())
          .then(result => result.items)
          .catch(() => projects.items)
        const agents = await callRpc(remote.agents())
        const status = await callRpc(remote.status())
        let roles = await botRpc(remote, 'bots', 'roles')
        // The catalog is best-effort: a host that predates a catalog RPC, or
        // one without an llm/skills service, must still render the rest of the
        // panel. `mcpServers` and `skills` are newer, so a hot-swapped client
        // can meet a host whose remote namespace lacks them entirely.
        const readCatalog = async method => {
          try {
            if (typeof remote[method] !== 'function') return []
            const result = await callRpc(remote[method]())
            return Array.isArray(result?.items) ? result.items : []
          } catch (error) {
            return []
          }
        }
        // The tool policy grid lists ordinary tools only; MCP tools are
        // governed by the MCP server selection and are filtered out here so no
        // later policy reader can count or tick them (the cached branch was
        // already filtered when first loaded).
        const toolCatalog = current.catalog === true
          ? (current.tools ?? [])
          : policyTools(await readCatalog('tools'))
        const catalog = current.catalog === true
          ? {
            tools: toolCatalog,
            models: current.models ?? [],
            mcpServers: current.mcpServers ?? [],
            skills: current.skills ?? [],
          }
          : {
            tools: toolCatalog,
            models: await readCatalog('models'),
            mcpServers: await readCatalog('mcpServers'),
            skills: await readCatalog('skills'),
          }
        const missing = ROLE_SEEDS.filter(seed => !roles.items.some(role => role.id === seed.id))
        if (missing.length > 0 && seeded === false) {
          seeded = true
          for (const seed of missing) await botRpc(remote, 'botSave', 'roleSave', seed.id, seed.name, seed.prompt, '', '', '')
          roles = await botRpc(remote, 'bots', 'roles')
        }
        if (!isCurrent()) return false
        // A fresh install used to open the bot editor on an empty "new bot"
        // draft even though the roster was seeded. Pick the first enabled bot
        // when nothing is selected and the draft is still untouched; a typed
        // draft or a saved selection always wins.
        const draftNow = panel.get().roleDraft
        const untouchedDraft = draftNow?.originalPolicy?.id === '' && textOf(draftNow.name) === '' && textOf(draftNow.prompt) === '' && draftNow.toolsChanged !== true
        const roleIdNow = panel.get().roleId
        const firstRole = untouchedDraft && (roleIdNow === '' || !roles.items.some(role => role.id === roleIdNow))
          ? roles.items.find(role => role.disabled !== true) ?? roles.items[0]
          : undefined
        panel.set({
          issues: list.items,
          projects: projects.items,
          workspaceOptions,
          agents: agents.items,
          roles: roles.items,
          tools: catalog.tools,
          models: catalog.models,
          mcpServers: catalog.mcpServers,
          skills: catalog.skills,
          ...(!current.catalog && panel.get().roleDraft?.originalPolicy?.id === '' && panel.get().roleDraft.toolsChanged !== true
            ? { roleDraft: { ...panel.get().roleDraft, allow: selectedTools(panel.get().roleDraft.originalPolicy, catalog.tools) } }
            : {}),
          ...(firstRole === undefined ? {} : { roleId: firstRole.id, roleDraft: roleDraftOf(firstRole, catalog.tools) }),
          catalog: true,
          status,
          dev: status.dev === true,
          busy: false,
        })
        // State counts and event totals move with the store: refresh the visible
        // relation snapshot alongside the board instead of waiting for a project
        // switch. The load is guarded by project and generation, like every other.
        if ((panel.get().tab ?? 'req') === 'flows') void loadFlows(remote, t)
        return true
      } catch (error) {
        if (isCurrent()) panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }

    let worktreeStatusGeneration = 0

    /** Load the host's live git + PR/MR readiness for one worktree issue. */
    async function loadWorktreeStatus(remote, t, issueId, expectedIssueGeneration = issueGeneration) {
      const generation = ++worktreeStatusGeneration
      const isCurrent = () => generation === worktreeStatusGeneration
        && expectedIssueGeneration === issueGeneration && panel.get().issueId === issueId
      if (typeof remote.worktreeStatus !== 'function') {
        if (isCurrent()) panel.set({ worktreeStatusLoading: false, worktreeUnsupported: true })
        return false
      }
      panel.set({ worktreeStatusLoading: true, worktreeStatusError: undefined })
      try {
        const status = await callRpc(remote.worktreeStatus(issueId))
        if (!isCurrent()) return false
        panel.set({ worktreeStatus: status, worktreeStatusFor: issueId, worktreeStatusLoading: false })
        return true
      } catch (error) {
        if (isCurrent()) {
          panel.set({ worktreeStatusLoading: false, worktreeStatusError: `${t('failed')}: ${messageOf(error)}` })
        }
        return false
      }
    }

    async function openIssue(remote, t, issueId) {
      const generation = ++issueGeneration
      worktreeStatusGeneration += 1
      panel.set({
        issueId, issue: undefined, busy: true, error: undefined,
        worktreeStatus: undefined, worktreeStatusFor: null, worktreeStatusLoading: false,
        worktreeStatusError: undefined, worktreeUnsupported: false,
      })
      const isCurrent = () => generation === issueGeneration && panel.get().issueId === issueId
      try {
        const view = await callRpc(remote.getIssue(issueId))
        if (!isCurrent()) return
        const hasWorktree = view.issue?.worktree !== null && typeof view.issue?.worktree === 'object'
        const supported = typeof remote.worktreeStatus === 'function' && typeof remote.worktreeAction === 'function'
        panel.set({
          issue: view.issue, comments: view.comments, decisions: view.decisions, busy: false,
          worktreeStatusFor: hasWorktree ? issueId : null,
          worktreeUnsupported: hasWorktree && !supported,
          worktreeStatusLoading: hasWorktree && supported,
        })
        if (hasWorktree && supported) await loadWorktreeStatus(remote, t, issueId, generation)
      } catch (error) {
        if (isCurrent()) panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
      }
    }

    async function refreshSelectedIssue(remote, t, issueId) {
      if (!await refresh(remote, t)) return
      if (panel.get().issueId === issueId) await openIssue(remote, t, issueId)
    }

    function messageOf(error) {
      if (error instanceof Error) return error.message
      return String(error)
    }

    /** Inline width for the left pane; `undefined` keeps the 38% stylesheet default. */
    function listWidthStyle(state) {
      return state.listWidth === null || state.listWidth === undefined
        ? undefined
        : { width: `${state.listWidth}px` }
    }

    /**
     * The divider between the list and the detail. Pointer drag resizes the
     * previous sibling (`.wb-list`) live — DOM style, no re-render per move — and
     * the committed width goes to the panel store + localStorage. Keyboard users
     * get arrow keys (Home resets); double-click resets as well.
     */
    function SplitHandle({ t }) {
      const cleanupRef = React.useRef(null)

      function stopDrag() {
        const cleanup = cleanupRef.current
        cleanupRef.current = null
        if (typeof cleanup === 'function') cleanup()
      }

      React.useEffect(() => () => { stopDrag() }, [])

      function commit(width, body) {
        const next = clampListWidth(width, body === null ? 0 : body.getBoundingClientRect().width)
        panel.set({ listWidth: next })
        persistListWidth(next)
      }

      function reset() {
        panel.set({ listWidth: null })
        persistListWidth(null)
      }

      function onPointerDown(event) {
        if (typeof event.button === 'number' && event.button !== 0) return
        const handle = event.currentTarget
        const list = handle.previousElementSibling
        const body = handle.parentElement
        if (list === null || body === null) return
        event.preventDefault()
        stopDrag()
        const total = body.getBoundingClientRect().width
        const startX = event.clientX
        const startWidth = list.getBoundingClientRect().width
        let latest = clampListWidth(startWidth, total)
        handle.dataset.drag = 'true'
        document.body.style.cursor = 'col-resize'
        document.body.style.userSelect = 'none'
        const onMove = (moveEvent) => {
          latest = clampListWidth(startWidth + (moveEvent.clientX - startX), total)
          list.style.width = `${latest}px`
        }
        const finish = () => {
          stopDrag()
          document.body.style.cursor = ''
          document.body.style.userSelect = ''
          panel.set({ listWidth: latest })
          persistListWidth(latest)
        }
        cleanupRef.current = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          delete handle.dataset.drag
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
      }

      function onKeyDown(event) {
        const handle = event.currentTarget
        const list = handle.previousElementSibling
        const body = handle.parentElement
        if (list === null || body === null) return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const step = event.key === 'ArrowLeft' ? -24 : 24
          commit(list.getBoundingClientRect().width + step, body)
        } else if (event.key === 'Home') {
          event.preventDefault()
          reset()
        } else if (event.key === 'End') {
          event.preventDefault()
          commit(body.getBoundingClientRect().width, body)
        }
      }

      return h('div', {
        className: 'wb-split',
        role: 'separator',
        tabIndex: 0,
        'aria-orientation': 'vertical',
        'aria-label': t('splitter'),
        title: t('splitterHint'),
        onPointerDown,
        onKeyDown,
        onDoubleClick: reset,
      })
    }

    /**
     * Session-header action: the way back to the requirement this session works
     * on.
     *
     * The seat is one clipped row before the session utilities, so the trigger
     * is a compact accent chip that says what it does: a return arrow plus the
     * localized "back to requirement" label with the five-digit code. The title
     * tooltip keeps the full requirement name. The binding comes from the issue
     * snapshot (`leadSessionId` first, then `mainSessionId`); the host exposes no
     * query "issue by session", and a session bound to nothing renders nothing.
     * A failing snapshot degrades to "unbound" instead of breaking the header.
     */
    function IssueBackAction(props) {
      const { t, remote, sessionId, open } = props
      const [issue, setIssue] = React.useState(null)
      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined
        let live = true
        callRpc(remote.listIssues(200, ''))
          .then(result => {
            if (live) setIssue(issueForSession(result?.items, sessionId))
          })
          .catch(error => {
            dbg(`session jump: listIssues failed: ${messageOf(error)}`)
            if (live) setIssue(null)
          })
        return () => { live = false }
      }, [sessionId])
      if (issue === null) return null
      const code = `#${issueCode(issue.id)}`
      const label = t('backToIssue').replace('{code}', code)
      const title = typeof issue.title === 'string' && issue.title !== '' ? `${label} · ${issue.title}` : label
      return h('button', {
        type: 'button',
        className: 'wb-jump',
        title,
        'aria-label': label,
        onClick: () => open(issue),
      },
        h('svg', {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
          h('path', { d: 'M9.5 3.8 5.3 8l4.2 4.2' }),
          h('path', { d: 'M5.7 8H13' })),
        h('span', { className: 'wb-jump-label' }, label))
    }

    async function reopenSelection(remote, t) {
      const issueId = panel.get().issueId
      if (!await refresh(remote, t)) return
      if (issueId === null || panel.get().issueId !== issueId) return
      await openIssue(remote, t, issueId)
    }

    function WorkbenchPage(props) {
      // The shell may mount the page fresh (no previous selection) or keep it
      // mounted behind a conversation: take the pending jump on mount, then
      // follow later jumps for as long as this page instance lives.
      React.useEffect(() => {
        const pending = takeJump()
        if (pending !== null) void jumpToIssue(props.remote, props.t, pending)
        else void reopenSelection(props.remote, props.t)
        return subscribeJump(issueId => { void jumpToIssue(props.remote, props.t, issueId) })
      }, [])
      try {
        return PageBody(props)
      } catch (error) {
        dbg(`page threw: ${error instanceof Error ? error.message : String(error)}`)
        return null
      }
    }

    /** Header: title, navigation and actions share a row when space allows. */
    function HeadBar({ t, state, onRefresh, onCompose, onRestart, onTab }) {
      const counts = state.status?.counts ?? {}
      return h('div', { className: 'wb-head' },
        h('h2', null, t('title')),
        h('div', { className: 'wb-tabs' },
          [['req', t('issues')], ['events', t('tabEvents')], ['flows', t('tabFlows')], ['roles', t('tabRoles')], ['settings', t('tabSettings')]].map(([key, label]) => h('button', {
            key,
            type: 'button',
            className: 'wb-tab',
            'data-on': (state.tab ?? 'req') === key,
            onClick: () => onTab(key),
          }, label))),
        h('div', { className: 'wb-head-right' },
          h('button', {
            type: 'button',
            className: 'wb-btn',
            'data-primary': true,
            disabled: state.busy || state.composing,
            onClick: onCompose,
          }, t('compose')),
          h('span', { className: 'wb-stat' },
            h('b', null, counts.issues ?? 0), ` ${t('issues')} · `,
            h('b', null, counts.events ?? 0), ` ${t('events')} · `,
            h('b', null, state.status?.deadLetters ?? 0), ` ${t('dead')}`),
          // Development mode is opt-in (`devMode: true` on the workbench entry):
          // linked installs are the normal case, so path guessing put this button
          // on instances whose owner never asked for it.
          state.dev === true
            ? h('button', {
              type: 'button',
              className: 'wb-btn',
              title: t('restartHint'),
              disabled: state.restarting === true,
              onClick: onRestart,
            }, state.restarting === true ? t('restarting') : t('restart'))
            : null,
          h('button', { type: 'button', className: 'wb-btn', disabled: state.busy, onClick: onRefresh }, t('refresh'))))
    }

    /** Portals need react-dom; the node tests stub it away and fall back inline. */
    function portalToBody(node) {
      if (ReactDom === undefined || typeof ReactDom.createPortal !== 'function') return node
      if (typeof document === 'undefined' || document.body === null || document.body === undefined) return node
      return ReactDom.createPortal(node, document.body)
    }

    /**
     * Restart the host process this panel came from, then come back onto it.
     *
     * The host answers before it exits, so a `restarted` result only means the
     * relaunch shim was spawned: poll the origin until something answers again
     * and only then reload. Reloading earlier would land on a dead page.
     */
    async function restartWorkbench(remote, t) {
      const port = typeof location === 'undefined'
        ? 0
        : Number(location.port === '' ? (location.protocol === 'https:' ? 443 : 80) : location.port)
      panel.set({ restarting: true, error: undefined, notice: undefined })
      try {
        const result = await callRpc(remote.restartHost(port))
        if (result.restarted !== true) {
          panel.set({
            restarting: false,
            error: t('restartDenied'),
          })
          return
        }
      } catch (error) {
        panel.set({ restarting: false, error: messageOf(error) })
        return
      }
      panel.set({ notice: t('restarting') })
      if (await waitForHost()) {
        if (typeof location !== 'undefined') location.reload()
        return
      }
      panel.set({ restarting: false, error: t('restartTimeout') })
    }

    /**
     * Poll the panel's own origin until the replacement host answers.
     * @param attempts - how many probes before giving up.
     * @param delayMs - pause between probes.
     * @returns true once the origin serves again.
     */
    async function waitForHost(attempts = 120, delayMs = 500) {
      if (typeof location === 'undefined' || typeof fetch !== 'function') return false
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs))
        try {
          const response = await fetch(`${location.origin}/`, { cache: 'no-store' })
          if (response.ok) return true
        } catch {
          // The old listener is gone and the replacement has not bound yet.
        }
      }
      return false
    }

    async function submitCompose(remote, t, state, needsWorkspace) {
      const title = state.newTitle.trim()
      // The picker has three kinds of choice; the create call needs them split
      // into "who follows up" and "may automatic assignment claim it".
      const { assignee, autoAssign } = composeAssignment(state.newAssignee)
      const picked = assignee === '' ? undefined : (state.roles ?? []).find(item => item.id === assignee)
      // Empty text means "no criteria": the host treats an empty string as absent,
      // so a five-argument host can still be retried without losing anything.
      const criteria = parseCriteriaText(state.newCriteria)
      const criteriaJson = criteria.length === 0 ? '' : JSON.stringify(criteria)
      // undefined = old host (no worktreeMode on workspaceOptions): keep the old
      // six-argument call. A real choice travels as the seventh argument.
      const worktree = composeWorktreeChoice(state)
      if (title === '' || (needsWorkspace && state.newWorkspace === '')) return
      const selection = panel.get().issueId
      const project = panel.get().project
      const generation = issueGeneration
      const selectionRevision = panel.selectionRevision()
      panel.set({ busy: true, error: undefined })
      try {
        // A host that has not reloaded `wire.js` yet declares fewer arguments.
        // "Automatic assignment" and a named role mean exactly the same thing
        // there, so they degrade; "no agent" has no four-argument spelling, and
        // quietly turning it into automatic assignment would ignore what the
        // human picked. Criteria have no old spelling at all: dropping them
        // would file a requirement nobody can verify, so hold instead.
        const legacy = async () => {
          try {
            return { created: await callRpc(remote.createIssue(title, state.newBody, state.newWorkspace ?? '', assignee, autoAssign, criteriaJson)) }
          } catch (error) {
            const stale = staleCreateSignature(error) || staleCriteriaSignature(error)
            if (!stale) throw error
            // A host that started before `autoAssign` also cannot express "no bot";
            // one from before `criteria` still can, so only the former holds.
            const lacksAutoAssign = messageOf(error).includes('autoAssign')
            if (criteriaJson !== '' || (lacksAutoAssign && !autoAssign)) {
              panel.set({ busy: false, error: t('composeHeldNeedsRestart') })
              return { held: true }
            }
            // Retry with the signature this host actually has: four arguments
            // without `autoAssign`, five with it.
            const args = lacksAutoAssign ? [assignee] : [assignee, autoAssign]
            return { created: await callRpc(remote.createIssue(title, state.newBody, state.newWorkspace ?? '', ...args)) }
          }
        }
        let outcome
        if (worktree === undefined) outcome = await legacy()
        else {
          try {
            outcome = { created: await callRpc(remote.createIssue(title, state.newBody, state.newWorkspace ?? '', assignee, autoAssign, criteriaJson, worktree)) }
          } catch (error) {
            // A host that has not reloaded wire.js has no seventh argument. Only
            // retry when the checkbox still sits on the workspace default the old
            // host applies anyway; a deliberate deviation has no old spelling and
            // must hold rather than silently create on the wrong branch.
            if (!staleWorktreeSignature(error)) throw error
            if (worktree !== composeWorktreeDefault(state)) {
              panel.set({ busy: false, error: t('composeHeldNeedsRestart') })
              return
            }
            outcome = await legacy()
          }
        }
        if (outcome.held === true) return
        const created = outcome.created
        persistCompose(panelStorage(), undefined, true)
        panel.set({
          composing: false,
          newTitle: '',
          newBody: '',
          newAssignee: '',
          newCriteria: '',
          newWorktree: undefined,
          busy: false,
          notice: assignee === ''
            ? (autoAssign ? t('createdNotice') : t('createdHeld'))
            : t('createdAssigned').replace('{role}', picked?.name ?? assignee),
        })
        const refreshed = await refresh(remote, t)
        const issueId = created?.issue?.id
        if (refreshed && panel.get().project === project && panel.get().issueId === selection && selectionRevision === panel.selectionRevision() && generation === issueGeneration && typeof issueId === 'string' && issueId !== '') {
          await openIssue(remote, t, issueId)
        }
      } catch (error) {
        panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
      }
    }

    /** The human's own way in: a requirement created from the panel, not by an agent. */
    function ComposeCard({ t, state, remote, panel }) {
      // The registry, not the board: a fresh board has no projects to offer yet.
      const options = Array.isArray(state.workspaceOptions) ? state.workspaceOptions : []
      const roles = Array.isArray(state.roles) ? state.roles.filter(role => role.disabled !== true) : []
      // With no workspace to name, the host falls back to its configured cwd, so
      // an empty picker must not block the human from filing the requirement.
      const needsWorkspace = options.length > 0
      // Hidden on an old host (no worktreeMode reported): the server's project
      // setting then decides, exactly as before this option existed.
      const worktreeDefault = composeWorktreeDefault(state)
      const worktree = composeWorktreeChoice(state)
      const close = () => {
        persistCompose(panelStorage(), panel.get(), true)
        panel.set({ composing: false, newTitle: '', newBody: '', newAssignee: '', newCriteria: '', newWorktree: undefined })
      }
      // The drawer is dismissed like every other overlay in the shell: Escape or
      // a click on the backdrop. It never pushes the two columns around.
      React.useEffect(() => {
        const onKey = event => {
          if (event.key === 'Escape') close()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [])
      const submit = () => submitCompose(remote, t, state, needsWorkspace)
      const dialog = h('div', {
        className: 'wb-backdrop',
        onClick: event => {
          if (event.target === event.currentTarget) close()
        },
      },
      h('div', {
        className: 'wb-drawer',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t('composeTitle'),
      },
      h('div', { className: 'wb-drawer-head' },
        h('h3', null, t('composeTitle')),
        h('button', {
          type: 'button',
          className: 'wb-btn',
          title: t('close'),
          'aria-label': t('close'),
          onClick: close,
        }, h(Glyph, { name: 'close', size: 14 }))),
      h('div', { className: 'wb-drawer-body' },
        h('p', { className: 'wb-hint' }, t('composeDrawerHint')),
        // The page-level error bar sits behind this backdrop, so a failed create
        // has to say so inside the drawer the human is still looking at.
        state.error === undefined ? null : h('div', { className: 'wb-error' }, state.error),
        h('label', { className: 'wb-field' },
          h('span', null, t('composeFieldTitle')),
          h('input', {
            type: 'text',
            autoFocus: true,
            value: state.newTitle,
            placeholder: t('composeTitlePlaceholder'),
            onChange: event => panel.set({ newTitle: event.target.value }),
          })),
        h('label', { className: 'wb-field' },
          h('span', null, t('composeFieldBody')),
          h('textarea', {
            rows: 7,
            value: state.newBody,
            placeholder: t('composeBodyPlaceholder'),
            onChange: event => panel.set({ newBody: event.target.value }),
          })),
        h('label', { className: 'wb-field' },
          h('span', null, t('composeFieldCriteria')),
          h('textarea', {
            rows: 3,
            value: state.newCriteria ?? '',
            placeholder: t('composeCriteriaPlaceholder'),
            onChange: event => panel.set({ newCriteria: event.target.value }),
          })),
        h('label', { className: 'wb-field' },
          h('span', null, t(needsWorkspace ? 'composeFieldWorkspace' : 'composeFieldWorkspaceOptional')),
          options.length === 0
            ? h('span', { className: 'wb-hint' }, t('composeNoWorkspace'))
            : h('select', {
              value: state.newWorkspace ?? '',
              // The checkbox default belongs to the selected workspace: switching
              // projects drops an explicit toggle so the new default applies.
              onChange: event => panel.set({ newWorkspace: event.target.value, newWorktree: undefined }),
            },
            options.map(project => h('option', {
              key: projectKey(project),
              value: projectKey(project),
            }, projectTitle(t, project))))),
        worktreeDefault === undefined
          ? null
          : h('div', { className: 'wb-field' },
            h('label', { className: 'wb-check' },
              h('input', {
                type: 'checkbox',
                checked: worktree === true,
                onChange: event => panel.set({ newWorktree: event.target.checked }),
              }),
              h('span', null, t('composeFieldWorktree'))),
            h('span', { className: 'wb-hint' }, t('composeWorktreeHint'))),
        h('label', { className: 'wb-field' },
          h('span', null, t('composeFieldAgent')),
          h('select', {
            value: state.newAssignee ?? '',
            onChange: event => panel.set({ newAssignee: event.target.value }),
          }, [h('option', { key: '@auto', value: '' }, t('composeAgentAuto')),
            h('option', { key: '@none', value: NO_ASSIGNEE }, t('composeAgentNone'))]
            .concat(roles.map(role => h('option', {
              key: role.id,
              value: role.id,
            }, `${roleOptionLabel(role)} · ${role.id}`))))),
        roles.length === 0
          ? h('p', { className: 'wb-hint' }, t('composeNoAgent'))
          : null),
      h('div', { className: 'wb-drawer-foot' },
        h('button', {
          type: 'button',
          className: 'wb-btn',
          disabled: state.busy,
          onClick: close,
        }, t('composeCancel')),
        h('button', {
          type: 'button',
          className: 'wb-btn',
          'data-primary': true,
          disabled: state.busy || state.newTitle.trim() === '' || (needsWorkspace && state.newWorkspace === ''),
          onClick: () => { void submit() },
        }, t('composeCreate')))))
      return portalToBody(dialog)
    }

    /** First-run explanation: what an issue is and the three steps that create one. */
    function EmptyCard({ t, onCopy, copied }) {
      return h('div', { className: 'wb-empty-card' },
        h('h3', null, t('emptyTitle')),
        h('p', { className: 'wb-hint' }, t('emptyBody')),
        h('ol', { className: 'wb-steps' },
          h('li', null, t('emptyStep1')),
          h('li', null, t('emptyStep2')),
          h('li', null, t('emptyStep3'))),
        h('button', { type: 'button', className: 'wb-btn', 'data-primary': true, onClick: onCopy }, t('emptyCopy')),
        copied ? h('p', { className: 'wb-hint' }, t('emptyCopied')) : null)
    }

    /**
     * The requirement id next to its title, click-to-copy. It copies the full id,
     * not the shortened face, and stops the click/key from also opening the row
     * underneath. The confirmation replaces the face for ~1.5s, then the id comes
     * back; a failed copy keeps the face and stays silent.
     */
    function IssueIdChip({ t, id }) {
      const [copied, setCopied] = React.useState(false)
      const timer = React.useRef(null)
      React.useEffect(() => () => {
        if (timer.current !== null) clearTimeout(timer.current)
      }, [])
      const view = idChipView(t, id, copied)
      const copy = async event => {
        event.stopPropagation()
        const ok = await copyText(String(id ?? ''))
        if (!ok) return
        setCopied(true)
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          timer.current = null
          setCopied(false)
        }, ID_COPIED_MS)
      }
      return h('button', {
        type: 'button',
        className: 'wb-idchip',
        title: view.title,
        'aria-label': view.title,
        'data-copied': copied ? 'true' : undefined,
        onClick: copy,
        onKeyDown: event => { event.stopPropagation() },
      }, view.text)
    }

    /** Tooltip for the one-click shortcut a "needs me" row offers. */
    function quickLabel(t, quick) {
      if (quick === 'accept') return t('quickAccept')
      if (quick === 'release') return t('stageRelease')
      if (quick === 'open') return t('decisionAction')
      return t('quickUnblock')
    }

    function IssueRow({ t, issue, active, attention, pending, onOpen, roles, onAssign, hideProject, issues, tools, quick, onQuick }) {
      const owner = issue.assignee === null || issue.assignee === undefined ? null : issue.assignee
      const ownerRole = owner === null ? undefined : roles.find(role => role.id === owner)
      const canAssign = owner === null && (issue.state === 'pool' || issue.state === 'open') && roles.length > 0
      // Only the invisible worker failures need a badge; blocked/review already
      // read from the state pill, so repeating them would just add noise. A
      // session blocked on an answer is invisible in the state, so it gets one.
      const attentionLabel = attention === 'ended'
        ? t('sessionEnded')
        : attention === 'idle'
        ? t('sessionIdle')
        : attention === 'unbound'
        ? t('noWorkerSession')
        : attention === 'decision'
        ? t('sessionDecision')
        : null
      const attentionHint = attention === 'decision' ? pendingText(pending, t) : ''
      const open = () => onOpen()
      return h('div', {
        className: 'wb-row',
        'data-issue-id': issue.id,
        'data-active': active,
        role: 'button',
        tabIndex: 0,
        'aria-current': active === true ? 'true' : undefined,
        onClick: open,
        onKeyDown: event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            open()
          }
        },
      },
      // The title owns the first line(s) at full width; people and state live on the quiet second line.
      h('div', { className: 'wb-row-title', title: issue.title }, issue.title),
      h('div', { className: 'wb-row-meta' },
        h('span', { className: 'wb-row-owner' },
          canAssign
            ? h('label', {
              className: 'wb-assign-wrap',
              title: t('assignQuick'),
              onClick: event => event.stopPropagation(),
              onKeyDown: event => event.stopPropagation(),
            },
            h('span', { className: 'wb-assign-plus', 'aria-hidden': 'true' }, '+'),
            h('select', {
              value: '',
              'aria-label': t('assignQuick'),
              onClick: event => event.stopPropagation(),
              onChange: event => {
                const roleId = event.target.value
                if (roleId !== '') onAssign(issue.id, roleId)
              },
            },
            [h('option', { key: '@pick', value: '' }, t('assignQuick'))]
              .concat(roles.filter(role => role.disabled !== true).map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))))
            : owner === null
            ? null
            : h(RoleAvatar, {
              t,
              role: ownerRole ?? { id: owner, name: owner, avatar: '' },
              issues,
              tools,
            })),
        h('span', {
          className: 'wb-pill',
          'data-tone': stateTone(issue.state),
          'data-dot': true,
        }, stateLabel(t, issue.state)),
        attentionLabel === null
          ? null
          : h('span', {
            className: 'wb-pill',
            'data-tone': 'danger',
            'data-dot': true,
            title: attentionHint === '' ? `${t('filterNeedsMe')}: ${attentionLabel}` : `${attentionLabel}: ${attentionHint}`,
          }, attentionLabel),
        ciView(issue)?.status === 'failure' ? h('span', { className: 'wb-pill', 'data-tone': 'danger', 'data-dot': true, title: t('ciHint') }, `CI ${t('ci_failure')}`) : null,
        issue.commentCount > 0
          ? h('span', {
            className: 'wb-meta-item',
            title: t('commentsHint').replace('{count}', String(issue.commentCount)),
          }, h(Glyph, { name: 'comment', size: 12 }), String(issue.commentCount))
          : null,
        issue.wakeCount > 0
          ? h('span', {
            className: 'wb-meta-item',
            title: t('wakesHint').replace('{count}', String(issue.wakeCount)),
          }, h(Glyph, { name: 'bolt', size: 12 }), String(issue.wakeCount))
          : null,
        hideProject === true || issue.workspaceTitle === null || issue.workspaceTitle === undefined
          ? null
          : h('span', { className: 'wb-label', title: issue.workspacePath ?? '' },
            h(Glyph, { name: 'folder', size: 10 }), projectTitle(t, issue)),
        issue.labels.map(label => h('span', { key: label, className: 'wb-tag' }, `#${label}`)),
        h('div', { className: 'wb-row-side' },
          quick === undefined
            ? null
            : h('span', { className: 'wb-quick' },
              h('button', {
                type: 'button',
                className: 'wb-quick-btn',
                title: quickLabel(t, quick),
                'aria-label': quickLabel(t, quick),
                onClick: event => { event.stopPropagation(); onQuick(quick, issue.id) },
                onKeyDown: event => event.stopPropagation(),
              }, h(Glyph, { name: quick === 'accept' || quick === 'release' ? 'check' : quick === 'open' ? 'branch' : 'bolt', size: 13 }))),
          h(IssueIdChip, { t, id: issue.id }))))
    }

    /**
     * The shell's session feed, read lazily so the plugin keeps working when
     * `sessions` / `uiWorkspace` are absent (headless shells, older hosts).
     * Titles are what the sidebar shows; the id is only the last-resort label.
     */
    function createSessionShell(scope) {
      const sessions = () => {
        try {
          return scope.get('sessions')
        } catch {
          return undefined
        }
      }
      return {
        titleOf(sessionId) {
          try {
            const row = sessions()?.list?.getSnapshot?.()?.byId?.[sessionId]
            const title = row?.title ?? row?.projectionValues?.title
            return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined
          } catch {
            return undefined
          }
        },
        open(sessionId) {
          try {
            const ui = scope.get('uiWorkspace')
            if (ui !== undefined && typeof ui.openSession === 'function') ui.openSession(sessionId)
          } catch {}
        },
        /** Re-render when the shell projects a title that was not there yet. */
        subscribe(listener) {
          try {
            const list = sessions()?.list
            if (list === undefined || typeof list.subscribe !== 'function') return () => {}
            return list.subscribe(listener)
          } catch {
            return () => {}
          }
        },
      }
    }

    /**
     * A session is a readable thing, not an opaque id: show its title (from the
     * shell's own session list) and open the conversation on click. Falls back to
     * the short id only while the shell has not projected a title yet.
     */
    function SessionRef({ t, shell, sessionId }) {
      if (typeof sessionId !== 'string' || sessionId === '') return null
      const title = shell === undefined ? undefined : shell.titleOf(sessionId)
      const label = typeof title === 'string' && title !== '' ? title : shortId(sessionId)
      return h('button', {
        type: 'button',
        className: 'wb-session-link',
        title: `${t('openSession')} · ${sessionId}`,
        onClick: event => {
          event.stopPropagation()
          if (shell !== undefined) shell.open(sessionId)
        },
        onKeyDown: event => event.stopPropagation(),
      },
      h(Glyph, { name: 'branch', size: 10 }),
      h('span', { className: 'wb-session-label' }, label))
    }

    /** One glyph for an avatar: the first character of the role name. */
    function avatarText(name) {
      const text = typeof name === 'string' && name !== '' ? name : '?'
      return [...text][0]
    }

    /** Stable hue per owner id so the same role keeps its colour. */
    function avatarHue(id) {
      let hash = 0
      for (const unit of String(id)) hash = (hash * 31 + unit.codePointAt(0)) % 360
      return String(hash)
    }

    /** A role's avatar text: its own glyph, otherwise the name's first character. */
    function roleAvatarText(role) {
      const custom = typeof role?.avatar === 'string' ? role.avatar.trim() : ''
      if (custom !== '') return avatarText(custom)
      return avatarText(role?.name || role?.id || '?')
    }

    /**
     * The picker's preset avatars. Every entry must stay a single code point:
     * `roleAvatarText` keeps the first character, so a ZWJ or variation
     * sequence would silently lose the rest of itself.
     */
    const AVATAR_PRESETS = Object.freeze([
      '🧭', '🎯', '🚀', '📦', '🔍', '🧠',
      '🧩', '📐', '🎨', '📊', '🧪', '🧰',
      '🦊', '🐼', '🦉', '🐝', '🐙', '🦁',
      '🐯', '🐳', '🦄', '🐧', '🐸', '🦋',
      '🌱', '🌈', '🍀', '🔥', '⚡', '💡',
      '🌟', '🌙', '🤖', '👾', '🧙', '🧚',
    ])

    /** Select labels get the avatar prefix only when the role actually set one. */
    function roleOptionLabel(role) {
      const name = role?.name ?? role?.id ?? ''
      const custom = typeof role?.avatar === 'string' ? role.avatar.trim() : ''
      return custom === '' ? name : `${avatarText(custom)} ${name}`
    }

    /** The facts the hover card shows; pure so the counts can be tested. */
    function roleCardInfo(role, issues, tools) {
      const allTools = Array.isArray(tools) ? tools : []
      const toolsOn = selectedTools(role, allTools).length
      return {
        running: (Array.isArray(issues) ? issues : [])
          .filter(issue => issue.assignee === role?.id && issue.state === 'in_progress').length,
        limit: role?.load ?? 3,
        model: role?.model ?? '',
        toolsOn,
        toolsTotal: allTools.length,
      }
    }

    /**
     * Compact role identity: one glyph in the role's hue. Hovering (or opening
     * the card with the keyboard) names the role and lists its identity: id,
     * model, capacity and tool policy. The card is portalled because the issue
     * list clips its own overflow.
     */
    function RoleAvatar({ t, role, issues, tools, size, focusable }) {
      const [card, setCard] = React.useState(null)
      // A fixed card would detach from its avatar while the list scrolls.
      const visible = card !== null
      React.useEffect(() => {
        if (!visible) return undefined
        const onScroll = () => setCard(null)
        window.addEventListener('scroll', onScroll, true)
        return () => window.removeEventListener('scroll', onScroll, true)
      }, [visible])
      if (role === null || role === undefined) return null
      const px = size ?? 22
      const name = role.name || role.id || ''
      const info = roleCardInfo(role, issues, tools)
      const hue = avatarHue(role.id)
      const paint = {
        width: `${px}px`,
        height: `${px}px`,
        fontSize: `${Math.max(9, Math.round(px * 0.46))}px`,
        background: `hsl(${hue} 70% 92%)`,
        color: `hsl(${hue} 55% 32%)`,
      }
      const show = event => {
        if (typeof window === 'undefined') return
        const rect = event.currentTarget.getBoundingClientRect()
        const width = 258
        const below = rect.bottom + 6
        setCard({
          left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
          // Flip above the avatar when the card would fall off the bottom.
          top: below + 190 > window.innerHeight ? Math.max(8, rect.top - 196) : below,
        })
      }
      const hide = () => setCard(null)
      const row = (label, value) => h('div', { className: 'wb-avatar-card-row' },
        h('span', null, label), h('b', null, value))
      const prompt = typeof role.prompt === 'string' ? role.prompt.trim() : ''
      return h(React.Fragment, null,
        h('span', {
          className: 'wb-avatar wb-role-avatar',
          role: 'img',
          tabIndex: focusable === true ? 0 : undefined,
          'aria-label': `${name} (${role.id})`,
          style: paint,
          onMouseEnter: show,
          onMouseLeave: hide,
          onFocus: show,
          onBlur: hide,
        }, roleAvatarText(role)),
        card === null ? null : portalToBody(h('div', {
          className: 'wb-avatar-card',
          role: 'tooltip',
          style: { left: `${card.left}px`, top: `${card.top}px`, width: '258px' },
        },
        h('div', { className: 'wb-avatar-card-head' },
          h('span', {
            className: 'wb-avatar',
            style: { ...paint, width: '24px', height: '24px', fontSize: '12px' },
          }, roleAvatarText(role)),
          h('div', { className: 'wb-avatar-card-title' },
            h('b', null, name),
            h('div', { className: 'wb-avatar-card-id' }, role.id))),
        row(t('roleModel'), info.model === '' ? t('roleModelDefault') : info.model),
        row(t('roleLoad'), `${info.running}/${info.limit}`),
        row(t('roleTools'), info.toolsTotal === 0 ? '—' : `${info.toolsOn}/${info.toolsTotal}`),
        prompt === '' ? null : h('div', { className: 'wb-avatar-card-prompt' }, prompt))))
    }

    function CommentRow({ t, comment, state, shell }) {
      const isHuman = comment.actor === 'human'
      const sessionId = isHuman ? undefined : comment.actor
      const agent = sessionId === undefined ? undefined : (state?.agents ?? []).find(item => item.sessionId === sessionId)
      const role = (state?.roles ?? []).find(item => item.id === agent?.role)
      const title = sessionId === undefined ? undefined : shell?.titleOf?.(sessionId)
      const name = isHuman
        ? t('actorYou')
        : role?.name ?? title ?? (sessionId === undefined ? t('actorAgent') : shortId(sessionId))
      const identity = isHuman ? 'human' : 'agent'
      return h('div', { className: 'wb-comment', 'data-actor': identity },
        h('div', { className: 'wb-comment-head' },
          h('span', {
            className: 'wb-avatar',
            style: {
              width: '18px',
              height: '18px',
              fontSize: '10px',
              background: `hsl(${avatarHue(isHuman ? 'human' : role?.id ?? sessionId ?? 'agent')} 70% 92%)`,
              color: `hsl(${avatarHue(isHuman ? 'human' : role?.id ?? sessionId ?? 'agent')} 55% 32%)`,
            },
          }, isHuman ? avatarText(t('actorHuman')) : roleAvatarText(role ?? { name })),
          h('span', { className: 'wb-comment-actor' }, name),
          isHuman || sessionId === undefined
            ? null
            : h('span', { className: 'wb-comment-link' }, h(SessionRef, { t, shell, sessionId })),
          h('span', null, '·'),
          h('span', null, relTime(comment.ts))),
        h('div', { className: 'wb-comment-body' }, renderMarkdown(comment.body) ?? h('p', null, comment.body)))
    }

    const gateLabel = (t, gate) => tokenLabel(t, 'gate_', gate)
    /** What the gate did in plain words, e.g. "nothing could be woken"; '' when it has no line. */
    const gateOutcome = (t, gate) => {
      const key = `gateResult_${String(gate).replace(/[^A-Za-z0-9]+/g, '_')}`
      return t(key) === key ? '' : t(key)
    }

    /** Where a wake went, or why it went nowhere — the timeline and the event tab share it. */
    function decisionTarget(t, decision, shell) {
      const live = typeof decision.sessionId === 'string' && decision.sessionId !== ''
      if (decision.mode === 'none' || decision.mode === undefined) return t('targetNone')
      if (decision.mode === 'fresh') {
        return `${t('targetFresh')}${typeof decision.preset === 'string' ? ` · ${decision.preset}` : ''}`
      }
      return h('span', null, t('targetSession'), ' ', live ? h(SessionRef, { t, shell, sessionId: decision.sessionId }) : t('unknownSession'))
    }

    function DecisionRow({ t, decision, shell }) {
      const blocked = decision.suppressed === null || decision.suppressed === undefined ? null : decision.suppressed
      const target = decisionTarget(t, decision, shell)
      const kind = typeof decision.type === 'string' && decision.type !== '' ? eventLabel(t, decision.type) : ''
      const outcome = blocked === null ? '' : gateOutcome(t, blocked)
      const pill = h('span', { key: 'pill', className: 'wb-pill', 'data-tone': 'muted', 'data-dot': true }, `${t('suppressed')}: ${gateLabel(t, blocked)}`)
      return h('div', { className: 'wb-event' },
        h('div', { className: 'wb-event-icon' }, h(Glyph, { name: blocked === null ? 'bolt' : 'alert', size: 11 })),
        h('div', { className: 'wb-event-body' },
          h('span', { className: 'wb-devtag' }, `#${decision.seq}`),
          kind === '' ? null : h('span', null, kind),
          blocked === null
            ? [h('b', { key: 'level' }, levelLabel(t, decision.level)), h('span', { key: 'arrow' }, '→'), target]
            : [pill, outcome === '' ? null : h('span', { key: 'outcome' }, `→ ${outcome}`)]),
        h('span', { className: 'wb-devtag', style: { marginLeft: 'auto', whiteSpace: 'nowrap' } }, relTime(decision.decidedAt)))
    }

    /**
     * Who fired an event: the human, the workbench's own pump, or a session —
     * shown as its bot when the session is bound to one.
     */
    function eventActorLabel(t, event, roles) {
      const by = typeof event?.by === 'string' && event.by !== '' ? event.by : null
      if (by === null) return { text: t('eventsUnknownBy') }
      if (by === 'human') return { text: t('actorHuman') }
      if (by === 'workbench') return { text: t('eventsWorkbench') }
      const known = roles ?? []
      const role = known.find(item => item.id === event.byRole) ?? known.find(item => item.id === by)
      if (role !== undefined) return { text: role.name, role }
      return { text: shortId(by), sessionId: by }
    }

    /**
     * One bus event as a table row: the summary line is the row (time, event,
     * source, actor, project, wake outcome) and the folded body carries the
     * subject plus the payload. A native `<details>` keeps every row keyboard
     * reachable and lets the whole list stay one scroll box.
     */
    function EventRow({ t, event, shell, roles }) {
      const actor = eventActorLabel(t, event, roles)
      const decision = event.decision ?? null
      const project = event.project ?? null
      const projectName = project === null ? t('projectNone') : project.title ?? project.path ?? t('projectNone')
      const blocked = decision === null ? null : decision.suppressed ?? null
      const subject = event.subjectKind === null || event.subjectKind === undefined
        ? ''
        : `${event.subjectKind} ${shortId(event.subjectId)}`
      let payloadText = ''
      try {
        payloadText = JSON.stringify(event.payload ?? {}, null, 2)
      } catch {
        payloadText = ''
      }
      if (payloadText.length > 4000) payloadText = `${payloadText.slice(0, 4000)}\n…`
      return h('details', { className: 'wb-evrow', 'data-seq': event.seq },
        h('summary', { className: 'wb-evt-grid wb-evsummary' },
          h('span', { className: 'wb-evtime', title: new Date(event.ts).toLocaleString() }, relTime(event.ts)),
          h('span', { className: 'wb-evname' },
            h('span', { className: 'wb-devtag' }, `#${event.seq}`),
            h('span', { className: 'wb-evtype' }, eventLabel(t, event.type))),
          h('span', { className: 'wb-pill', 'data-tone': 'muted', title: `${t('eventsSource')}: ${String(event.source ?? '')}` }, String(event.source ?? '')),
          h('span', { className: 'wb-evactor', title: actor.sessionId ?? actor.text }, actor.text),
          h('span', { className: 'wb-evproject', title: project?.path ?? '' }, projectName),
          h('span', { className: 'wb-evcell' },
            decision === null
              ? h('span', null, t('eventsNoDecision'))
              : blocked === null
                ? h('span', { className: 'wb-evoutcome' },
                  h('b', null, levelLabel(t, decision.level)),
                  h('span', null, '→'),
                  decisionTarget(t, decision, shell))
                : h('span', { className: 'wb-evoutcome' },
                  h('span', { className: 'wb-pill', 'data-tone': 'warn', 'data-dot': true }, `${t('suppressed')}: ${gateLabel(t, blocked)}`),
                  h('span', null, levelLabel(t, decision.level)),
                  gateOutcome(t, blocked) === '' ? null : h('span', null, `→ ${gateOutcome(t, blocked)}`))),
          h('span', { className: 'wb-evt-caret', 'aria-hidden': 'true' }, '▸')),
        h('div', { className: 'wb-evt-detail' },
          subject === ''
            ? null
            : h('div', { className: 'wb-evt-subject' },
              h('span', { className: 'wb-evlabel' }, t('eventsSubject')),
              h('span', { className: 'wb-devtag' }, subject)),
          h('div', { className: 'wb-evpayload' }, h('span', { className: 'wb-evlabel' }, t('eventsPayload'))),
          h('pre', { className: 'wb-evjson' }, payloadText)))
    }

    /**
     * The event tab: every bus event, newest first, one project filter and a
     * cursor page at a time. Counts come from the same response as the rows, so
     * a chip can never disagree with the list it filters.
     */
    function EventsBody({ t, state, shell, onProject, onLoadMore }) {
      const items = state.events ?? []
      const projects = state.eventProjects ?? []
      const total = projects.reduce((sum, item) => sum + (item.count ?? 0), 0)
      const active = state.eventsProject ?? ''
      const choices = [{ key: '', title: t('projectAll'), count: total }]
        .concat(projects.filter(item => item.key !== '(none)'))
        .concat(projects.filter(item => item.key === '(none)').map(item => ({ ...item, title: t('projectNone') })))
      return h('div', { className: 'wb-events' },
        h('div', { className: 'wb-events-bar' },
          h('div', { className: 'wb-seg', role: 'group', 'aria-label': t('eventsProject') },
            choices.map(choice => h('button', {
              key: choice.key === '' ? '@all' : choice.key,
              type: 'button',
              className: 'wb-seg-item',
              'data-on': active === choice.key,
              'aria-pressed': active === choice.key,
              onClick: () => {
                if (choice.key !== active) onProject(choice.key)
              },
            }, choice.title, h('span', { className: 'wb-seg-count' }, String(choice.count ?? 0))))),
          h('span', { className: 'wb-evtotal' }, t('eventsTotal').replace('{count}', String(state.eventsTotal ?? 0)))),
        state.eventsError === undefined
          ? null
          : h('div', { className: 'wb-callout', 'data-tone': 'warn' }, h(Glyph, { name: 'alert', size: 14 }), h('span', null, state.eventsError)),
        items.length === 0
          ? h('div', { className: 'wb-evempty' }, state.eventsBusy === true ? t('eventsLoading') : t('eventsEmpty'))
          : h('div', { className: 'wb-evlist' },
            h('div', { className: 'wb-evtable' },
              h('div', { className: 'wb-evt-grid wb-evt-head' },
                h('span', null, t('eventsColTime')),
                h('span', null, t('eventsColEvent')),
                h('span', null, t('eventsSource')),
                h('span', null, t('eventsBy')),
                h('span', null, t('eventsProject')),
                h('span', null, t('eventsColWake')),
                h('span', { 'aria-hidden': 'true' })),
              items.map(event => h(EventRow, { key: event.id, t, event, shell, roles: state.roles })))),
        state.eventsHasMore === true
          ? h('div', { className: 'wb-evmore' },
            h('button', {
              type: 'button',
              className: 'wb-btn',
              disabled: state.eventsBusy === true,
              onClick: onLoadMore,
            }, state.eventsBusy === true ? t('eventsLoading') : t('eventsLoadMore')))
          : null)
    }

    const flowStateName = (t, id) => tokenLabel(t, 'state_', id)
    const flowStateMeaning = (t, id) => tokenLabel(t, 'flowStateMeaning_', id)
    const flowEventMeaning = (t, type) => tokenLabel(t, 'flowEventMeaning_', type)
    const flowTriggerName = (t, id) => tokenLabel(t, 'flowTrigger_', id)
    const flowTriggerHint = (t, id) => tokenLabel(t, 'flowTriggerHint_', id)
    const flowConsumerName = (t, id) => tokenLabel(t, 'flowConsumer_', id)
    const flowConsumerHint = (t, id) => tokenLabel(t, 'flowConsumerHint_', id)
    const flowConsumerScope = (t, id) => tokenLabel(t, 'flowConsumerScope_', id)
    const flowShort = (t, id) => tokenLabel(t, 'flowShort_', id)
    const flowCond = (t, id) => tokenLabel(t, 'flowCond_', id)
    const flowWakeName = (t, id) => tokenLabel(t, 'flowTarget_', id)
    function flowOptional(t, prefix, value) {
      if (typeof value !== 'string' || value === '') return ''
      const key = `${prefix}${value}`
      return t(key) === key ? '' : t(key)
    }
    /** One arrowhead definition; each diagram needs its own marker id. */
    function flowDefs(markerId) {
      return h('defs', null, h('marker', {
        id: markerId,
        markerWidth: 8,
        markerHeight: 8,
        refX: 6,
        refY: 3,
        orient: 'auto',
      }, h('path', { d: 'M0,0 L6,3 L0,6', className: 'wb-flow-arrowhead' })))
    }
    function flowBox({ x, y, w, h: height, title, sub, dashed, className, key }) {
      return h('g', {
        key, className: `wb-flow-box${className === undefined ? '' : ` ${className}`}`,
        'data-dashed': dashed === true ? 'true' : undefined,
      },
      h('rect', { x, y, width: w, height, rx: 9 }),
      h('text', {
        x: x + w / 2,
        y: sub === undefined ? y + height / 2 : y + height / 2 - 6,
        textAnchor: 'middle',
        dominantBaseline: 'middle',
        className: 'wb-flow-box-name',
      }, title),
      sub === undefined ? null : h('text', {
        x: x + w / 2,
        y: y + height / 2 + 8,
        textAnchor: 'middle',
        dominantBaseline: 'middle',
        className: 'wb-flow-box-sub',
      }, sub))
    }
    function flowEdge(d, markerId, dashed, key) {
      return h('path', {
        key, d,
        className: dashed === true ? 'wb-flow-edge wb-flow-edge-dashed' : 'wb-flow-edge',
        markerEnd: `url(#${markerId})`,
      })
    }
    /** A connector without an arrowhead (trunks and fan-in segments). */
    function flowLine(d, key) { return h('path', { key, d, className: 'wb-flow-edge' }) }
    function flowNumber(x, y, n, tone) {
      return h('g', { className: 'wb-flow-number', 'data-tone': tone },
        h('circle', { cx: x, cy: y, r: 8 }),
        h('text', { x, y: y + 3.5, textAnchor: 'middle' }, String(n)))
    }
    /** The designed requirement lifecycle, drawn as numbered moves. */
    function IssueStateDiagram({ t, data }) {
      const marker = 'wb-flow-arrow-state'
      const has = id => data.transitions.issue.some(edge => edge.id === id)
      const num = (id, x, y, tone) => (has(id) ? flowNumber(x, y, id, tone) : null)
      return h('div', { className: 'wb-flow-diagram' },
        h('svg', {
          className: 'wb-flow-svg',
          viewBox: '0 0 900 270',
          role: 'img',
          'aria-label': t('flowIssueStateDiagram'),
        },
        flowDefs(marker),
        flowBox({ x: 30, y: 70, w: 118, h: 34, title: flowStateName(t, 'pool') }),
        flowBox({ x: 188, y: 70, w: 118, h: 34, title: flowStateName(t, 'ready') }),
        flowBox({ x: 360, y: 70, w: 118, h: 34, title: flowStateName(t, 'in_progress') }),
        flowBox({ x: 532, y: 70, w: 118, h: 34, title: flowStateName(t, 'awaiting_acceptance') }),
        flowBox({ x: 712, y: 70, w: 118, h: 34, title: flowStateName(t, 'accepted') }),
        flowBox({ x: 360, y: 200, w: 118, h: 34, title: flowStateName(t, 'blocked') }),
        flowBox({ x: 712, y: 200, w: 118, h: 34, title: flowStateName(t, 'closed') }),
        flowEdge('M148 87 L188 87', marker),
        flowEdge('M306 87 L360 87', marker),
        flowEdge('M478 87 L532 87', marker),
        flowEdge('M650 87 L712 87', marker),
        flowEdge('M591 70 C560 24 450 24 419 70', marker),
        flowEdge('M771 104 C730 160 460 160 419 104', marker),
        flowEdge('M432 104 L432 200', marker),
        flowEdge('M456 200 L456 104', marker),
        flowEdge('M360 217 L247 217 L247 104', marker),
        flowEdge('M771 104 L771 200', marker),
        num(1, 168, 72), num(2, 333, 72), num(3, 505, 72), num(4, 681, 72),
        num(5, 505, 22), num(6, 595, 148), num(7, 444, 152),
        num(8, 468, 152), num(9, 252, 208), num(10, 783, 152)))
    }
    /** Subtask lifecycle: three moves, plus the two states no event produces. */
    function TaskStateDiagram({ t, data }) {
      const marker = 'wb-flow-arrow-task'
      return h('div', { className: 'wb-flow-diagram' },
        h('svg', {
          className: 'wb-flow-svg', style: { minWidth: '620px' },
          viewBox: '0 0 620 150',
          role: 'img',
          'aria-label': t('flowTaskStateDiagram'),
        },
        flowDefs(marker),
        flowBox({ x: 60, y: 55, w: 118, h: 34, title: flowStateName(t, 'queued') }),
        flowBox({ x: 240, y: 25, w: 118, h: 34, title: flowStateName(t, 'done') }),
        flowBox({ x: 240, y: 85, w: 118, h: 34, title: flowStateName(t, 'failed') }),
        flowBox({ x: 430, y: 25, w: 118, h: 34, title: flowStateName(t, 'running'), sub: t('flowMarkReserved'), dashed: true }),
        flowBox({ x: 430, y: 85, w: 118, h: 34, title: flowStateName(t, 'cancelled'), sub: t('flowMarkReserved'), dashed: true }),
        flowEdge('M20 72 L60 72', marker),
        flowEdge('M178 72 L240 42', marker),
        flowEdge('M178 72 L240 102', marker),
        flowNumber(40, 54, 1), flowNumber(209, 48, 2), flowNumber(209, 98, 3)))
    }
    /** Producers on the left, the write path and bus in the middle, consumers right. */
    function EventPipelineDiagram({ t, data }) {
      const marker = 'wb-flow-arrow-event'
      const triggers = data.triggers
      const consumers = data.consumers.filter(item => item.id !== 'state')
      return h('div', { className: 'wb-flow-diagram' },
        h('svg', {
          className: 'wb-flow-svg',
          viewBox: '0 0 900 320',
          role: 'img',
          'aria-label': t('flowEventDiagram'),
        },
        flowDefs(marker),
        triggers.map((item, index) => flowBox({
          key: item.id, x: 20,
          y: 30 + index * 50,
          w: 150,
          h: 34,
          title: flowTriggerName(t, item.id),
        })),
        flowBox({ x: 215, y: 115, w: 190, h: 80, title: t('flowWriteTitle'), sub: t('flowWriteHint') }),
        flowBox({ x: 445, y: 115, w: 150, h: 80, title: t('flowBusTitle'), sub: t('flowBusHint') }),
        consumers.map((item, index) => flowBox({
          key: item.id, x: 640,
          y: 30 + index * 70,
          w: 240,
          h: 36,
          title: flowConsumerName(t, item.id),
          sub: flowConsumerScope(t, item.id),
        })),
        flowBox({ x: 445, y: 245, w: 150, h: 40, title: t('flowDeadTitle'), sub: t('flowDeadHint'), dashed: true }),
        triggers.map((item, index) => flowLine(`M170 ${47 + index * 50} L195 ${47 + index * 50}`, item.id)),
        flowLine('M195 47 L195 247'),
        flowEdge('M195 155 L215 155', marker),
        flowEdge('M405 155 L445 155', marker),
        flowLine('M595 155 L610 155'),
        flowLine('M610 48 L610 258'),
        consumers.map((item, index) => flowEdge(`M610 ${48 + index * 70} L640 ${48 + index * 70}`, marker, false, item.id)),
        flowEdge('M520 195 L520 245', marker)))
    }
    function stateMarks(t, state) {
      const marks = []
      if (state.initial === true) marks.push(h('span', { key: 'initial', className: 'wb-pill', 'data-tone': 'info' }, t('flowMarkInitial')))
      if (state.terminal === true) marks.push(h('span', { key: 'terminal', className: 'wb-pill', 'data-tone': 'muted' }, t('flowMarkTerminal')))
      if (state.reserved === true) marks.push(h('span', { key: 'reserved', className: 'wb-pill', 'data-tone': 'warn' }, t('flowMarkReserved')))
      if (state.reopenable === true) marks.push(h('span', { key: 'reopen', className: 'wb-pill', 'data-tone': 'review' }, t('flowMarkReopenable')))
      for (const alias of state.aliases ?? []) {
        marks.push(h('span', { key: `alias-${alias}`, className: 'wb-pill', 'data-tone': 'muted' }, `${t('flowMarkAlias')} ${alias}`))
      }
      return marks
    }
    function StateDefinitionTable({ t, states }) {
      return h('div', { className: 'wb-flow-table wb-flow-state-table' },
        h('div', { className: 'wb-flow-row wb-flow-mhead' },
          h('span', null, t('flowState')),
          h('span', null, t('flowMeaning')),
          h('span', null, t('flowMarks'))),
        states.map(state => h('div', { key: state.id, className: 'wb-flow-row' },
          h('span', null, h('span', { className: 'wb-pill', 'data-tone': stateTone(state.id) }, flowStateName(t, state.id))),
          h('span', null, flowStateMeaning(t, state.id)),
          h('span', { className: 'wb-flow-states-inline' }, stateMarks(t, state)))))
    }
    function FlowTransitions({ t, edges, table }) {
      return h('div', { className: 'wb-flow-table wb-flow-moves' },
        h('div', { className: 'wb-flow-row wb-flow-mhead' },
          h('span', null, t('flowEdgeNo')),
          h('span', null, t('flowEvent')),
          h('span', null, t('flowFrom')),
          h('span', null, t('flowTo')),
          h('span', null, t('flowCondition'))),
        edges.map(edge => h('div', { key: `${table}-${edge.id}-${edge.condition}`, className: 'wb-flow-row' },
          h('span', { className: 'wb-flow-num' }, `#${edge.id}`),
          h('span', { className: 'wb-flow-event' }, eventLabel(t, edge.event)),
          h('span', { className: 'wb-flow-states-inline' },
            edge.from.length === 0
              ? t('flowCreated')
              : edge.from.map(id => h('span', { key: id, className: 'wb-pill', 'data-tone': stateTone(id) }, flowStateName(t, id)))),
          h('span', { className: 'wb-flow-states-inline' },
            h('span', { className: 'wb-pill', 'data-tone': stateTone(edge.to) }, flowStateName(t, edge.to))),
          h('span', { className: 'wb-flow-muted' }, flowCond(t, edge.condition)))))
    }
    function flowEffectText(t, effect) {
      const from = effect.from.length === 0 ? t('flowCreated') : effect.from.map(id => flowStateName(t, id)).join(' / ')
      const aggregate = effect.aggregate === 'issue' ? t('flowAggIssue') : t('flowAggTask')
      return `${aggregate}：${from} → ${flowStateName(t, effect.to)}`
    }
    function EventDefinitionTable({ t, events }) {
      return h('div', { className: 'wb-flow-table wb-flow-event-table' },
        h('div', { className: 'wb-flow-row wb-flow-mhead' },
          h('span', null, t('flowEvent')),
          h('span', null, t('flowMeaning')),
          h('span', null, t('flowStateEffect')),
          h('span', null, t('flowWake'))),
        events.map(item => {
          const note = flowOptional(t, 'flowWakeNote_', item.wakeNote)
          return h('div', { key: item.type, className: 'wb-flow-row' },
            h('span', { className: 'wb-flow-event' }, eventLabel(t, item.type)),
            h('span', null, flowEventMeaning(t, item.type)),
            h('span', { className: 'wb-flow-muted' },
              item.effects.length === 0
                ? t('flowNoStateChange')
                : item.effects.map(effect => flowEffectText(t, effect)).join('；')),
            h('span', { className: 'wb-flow-wake' },
              flowWakeName(t, item.wake),
              note === '' ? null : h('span', { className: 'wb-flow-muted' }, ` · ${note}`)))
        }))
    }
    /** Events × (triggers + consumers): the whole relationship on one grid. */
    function FlowMatrix({ t, data }) {
      const columns = [
        ...data.triggers.map(item => ({ id: item.id, group: 'trigger', name: flowShort(t, item.id), hint: flowTriggerHint(t, item.id) })),
        ...data.consumers.map(item => ({ id: item.id, group: 'consumer', name: flowShort(t, item.id), hint: flowConsumerHint(t, item.id) })),
      ]
      return h('div', { className: 'wb-flow-matrix' },
        h('div', { className: 'wb-flow-mrow wb-flow-mhead' },
          h('span', { className: 'wb-flow-mevent' }, t('flowEvent')),
          columns.map(column => h('span', {
            key: column.id,
            className: 'wb-flow-mcell',
            title: column.hint,
            'data-group': column.group,
          }, column.name))),
        data.events.map(item => h('div', { key: item.type, className: 'wb-flow-mrow' },
          h('span', { className: 'wb-flow-mevent' }, eventLabel(t, item.type)),
          columns.map(column => {
            const on = column.group === 'trigger' ? item.producers.includes(column.id) : item.consumers.includes(column.id)
            return h('span', {
              key: column.id,
              className: 'wb-flow-mcell',
              title: column.hint,
              'data-group': column.group,
              'data-on': on ? 'true' : undefined,
            }, on ? '●' : '·')
          }))))
    }
    function FlowDefinitions({ t, title, items, nameOf, hintOf }) {
      return h('div', { className: 'wb-flow-defs' },
        h('h3', { className: 'wb-subhead' }, title),
        items.map(item => h('div', { key: item.id, className: 'wb-flow-def' },
          h('b', null, nameOf(t, item.id)),
          h('span', { className: 'wb-flow-muted' }, hintOf(t, item.id)))))
    }
    /** The project's stages as configured, plus the designed stage transitions. */
    function StageFlowBody({ t, data }) {
      const stages = Array.isArray(data.stages) ? data.stages : []
      const edges = Array.isArray(data.stageFlow) ? data.stageFlow : []
      return h('div', { className: 'wb-flow-stages' },
        h('h3', { className: 'wb-subhead' }, t('flowStagesTitle')),
        h('p', { className: 'wb-hint' }, t('flowStagesHint')),
        h('div', { className: 'wb-stage-flow' }, stages.map((stage, index) => h(React.Fragment, { key: stage.id },
          index === 0 ? null : h('span', { className: 'wb-stage-flow-arrow', 'aria-hidden': 'true' }, '→'),
          h('div', { className: 'wb-stage-flow-card' },
            h('div', { className: 'wb-stage-flow-head' },
              h('b', null, `${index + 1}. ${stage.label}`),
              h('span', { className: 'wb-devtag' }, stage.id)),
            h('p', { className: 'wb-hint' },
              `${t('flowStageBot')}: ${typeof stage.bot === 'string' && stage.bot !== '' ? stage.bot : t('flowStageOwner')}`
              + ` · ${t('flowStageGate')}: ${stage.gate === 'reviewer' ? t('stagesGateReviewer') : stage.gate === 'human' ? t('stagesGateHuman') : t('stagesGateNone')}`),
            stage.gate === 'reviewer' ? h('p', { className: 'wb-hint' }, `${t('stagesReviewer')}: ${stage.reviewer ?? t('stagesReviewerInherit')}`) : null,
            Number.isInteger(stage.maxRounds) || Number.isInteger(stage.timeoutMs)
              ? h('p', { className: 'wb-hint' }, [
                Number.isInteger(stage.maxRounds) ? `${t('stagesMaxRounds')}: ${stage.maxRounds}` : null,
                Number.isInteger(stage.timeoutMs) ? `${t('stagesTimeoutMs')}: ${stage.timeoutMs}` : null,
              ].filter(Boolean).join(' · '))
              : null,
            Array.isArray(stage.criteria) && stage.criteria.length > 0
              ? h('ul', { className: 'wb-stage-flow-criteria' }, stage.criteria.map(criterion => h('li', { key: criterion.id },
                `${criterion.text}${criterion.command ? ` — ${t('stageCommand')}: ${criterion.command}` : ''}`)))
              : h('p', { className: 'wb-hint' }, t('stagesCriteriaEmpty')))))),
        edges.length === 0 ? null : h('div', { className: 'wb-flow-table wb-flow-stage-moves' },
          h('div', { className: 'wb-flow-row wb-flow-mhead' },
            h('span', null, t('flowEvent')),
            h('span', null, t('flowStageMove')),
            h('span', null, t('flowFrom')),
            h('span', null, t('flowTo')),
            h('span', null, t('flowCondition'))),
          edges.map((edge, index) => h('div', { key: `stage-${index}-${edge.event}-${edge.to}`, className: 'wb-flow-row' },
            h('span', { className: 'wb-flow-event' }, eventLabel(t, edge.event)),
            h('span', null, tokenLabel(t, 'flowStageMove_', edge.stage)),
            h('span', { className: 'wb-flow-states-inline' }, h('span', { className: 'wb-pill', 'data-tone': stateTone(edge.from) }, flowStateName(t, edge.from))),
            h('span', { className: 'wb-flow-states-inline' }, h('span', { className: 'wb-pill', 'data-tone': stateTone(edge.to) }, flowStateName(t, edge.to))),
            h('span', { className: 'wb-flow-muted' }, flowCond(t, edge.condition))))))
    }
    function StateFlowBody({ t, data }) {
      return h('div', { className: 'wb-flow-view' },
        h('p', { className: 'wb-flow-counts' }, t('flowStateCounts')
          .replace('{issue}', String(data.counts.issueStates))
          .replace('{task}', String(data.counts.taskStates))
          .replace('{moves}', String(data.transitions.issue.length + data.transitions.task.length))),
        data.stages === undefined ? null : StageFlowBody({ t, data }),
        h('h3', { className: 'wb-subhead' }, t('flowIssueDiagram')),
        IssueStateDiagram({ t, data }),
        h('p', { className: 'wb-hint' }, t('flowStateDiagramHint')),
        StateDefinitionTable({ t, states: data.states.issue }),
        h('h3', { className: 'wb-subhead' }, t('flowIssueTransitions')),
        FlowTransitions({ t, edges: data.transitions.issue, table: 'issue' }),
        h('h3', { className: 'wb-subhead' }, t('flowTaskDiagram')),
        TaskStateDiagram({ t, data }),
        StateDefinitionTable({ t, states: data.states.task }),
        FlowTransitions({ t, edges: data.transitions.task, table: 'task' }),
        h('p', { className: 'wb-hint' }, t('flowTaskReserved')),
        h('p', { className: 'wb-hint' }, t('flowPhaseHint')),
        h('p', { className: 'wb-hint' }, t('flowAliasHint')),
        h('p', { className: 'wb-hint' }, t('flowLegalHint')))
    }
    function EventFlowBody({ t, data }) {
      return h('div', { className: 'wb-flow-view' },
        h('p', { className: 'wb-flow-counts' }, t('flowEventCounts')
          .replace('{events}', String(data.counts.events))
          .replace('{triggers}', String(data.counts.triggers))
          .replace('{consumers}', String(data.counts.consumers))),
        h('h3', { className: 'wb-subhead' }, t('flowPipeline')),
        EventPipelineDiagram({ t, data }),
        h('p', { className: 'wb-hint' }, t('flowPipelineHint')),
        h('h3', { className: 'wb-subhead' }, t('flowMatrix')),
        FlowMatrix({ t, data }),
        h('p', { className: 'wb-hint' }, t('flowMatrixHint')),
        h('h3', { className: 'wb-subhead' }, t('flowEventDefinitions')),
        EventDefinitionTable({ t, events: data.events }),
        FlowDefinitions({ t, title: t('flowTriggers'), items: data.triggers, nameOf: flowTriggerName, hintOf: flowTriggerHint }),
        FlowDefinitions({ t, title: t('flowConsumers'), items: data.consumers, nameOf: flowConsumerName, hintOf: flowConsumerHint }),
        h('p', { className: 'wb-hint' }, t('flowInjectionHint')),
        h('p', { className: 'wb-hint' }, t('flowProtocolHint')),
        h('p', { className: 'wb-hint' }, t('flowReservedEventsHint')))
    }
    /**
     * The relations tab: the state model and the event model, both read-only and
     * both derived from the host's definitions rather than from the event log.
     */
    function FlowsBody({ t, state, onView }) {
      const view = state.flowsView === 'event' ? 'event' : 'state'
      const data = state.flows
      return h('div', { className: 'wb-flows' },
        h('div', { className: 'wb-events-bar' },
          h('div', { className: 'wb-seg', role: 'group', 'aria-label': t('flowsTitle') },
            [['state', t('flowViewState')], ['event', t('flowViewEvent')]].map(([key, label]) => h('button', {
              key,
              type: 'button',
              className: 'wb-seg-item',
              'data-on': view === key,
              'aria-pressed': view === key,
              onClick: () => onView(key),
            }, label))),
          h('span', { className: 'wb-evtotal' }, data === undefined || data.source !== 'project' ? t('flowSourceBuiltin') : t('flowSourceProject'))),
        state.flowsError === undefined
          ? null
          : h('div', { className: 'wb-callout', 'data-tone': 'warn' }, h(Glyph, { name: 'alert', size: 14 }), h('span', null, state.flowsError)),
        typeof data?.stagesError !== 'string' || data.stagesError === ''
          ? null
          : h('div', { className: 'wb-callout', 'data-tone': 'warn' }, h(Glyph, { name: 'alert', size: 14 }), h('span', null, `${t('stagesFileInvalid')}: ${data.stagesError}`)),
        data === undefined
          ? h('div', { className: 'wb-evempty' }, state.flowsBusy === true ? t('flowsLoading') : t('flowsEmpty'))
          : view === 'event'
            ? EventFlowBody({ t, data })
            : StateFlowBody({ t, data }))
    }
    /**
     * One text space for review notes and comments.
     *
     * It starts as a single line. Focus or content reveals the hint and the
     * actions, and the box grows with the text — attachments, skills and
     * mentions can join the same footer instead of inventing a second field.
     */
    function Composer(props) {
      const { value, placeholder, actions, onChange, onKeyDown, ariaLabel, tone, persistent } = props
      const always = persistent === true
      const [focused, setFocused] = React.useState(false)
      const ref = React.useRef(null)
      const text = typeof value === 'string' ? value : ''
      const open = focused || text.trim() !== ''
      React.useEffect(() => {
        const node = ref.current
        if (node === null || node === undefined) return
        node.style.height = 'auto'
        node.style.height = `${String(Math.min(node.scrollHeight, 160))}px`
      }, [text])
      return h('div', { className: 'wb-composer', 'data-open': open ? 'true' : 'false', 'data-tone': typeof tone === 'string' ? tone : undefined },
        h('textarea', {
          ref,
          rows: 1,
          value: text,
          placeholder,
          'aria-label': ariaLabel ?? placeholder,
          onChange,
          onFocus: () => setFocused(true),
          onBlur: event => {
            const next = event.relatedTarget
            if (next !== null && next !== undefined && event.currentTarget.parentElement.contains(next)) return
            setFocused(false)
          },
          onKeyDown,
        }),
        open || always
          ? h('div', { className: 'wb-composer-foot' }, h('div', { className: 'wb-actions' }, actions))
          : null)
    }

    /** Turn a session's team mode on or off through the shell's own remote. */

    /**
     * Every chip's rule lives here, not in the render: the list, the j/k keys
     * and the per-chip counters must agree on what "in progress" means, or the
     * number next to a chip contradicts the rows it opens.
     */
    function matchesFilter(item, filter, attentionById) {
      return filter === 'all'
        || (filter === 'needs_me' && attentionById.has(item.id))
        || (filter === 'pool' && (item.state === 'pool' || item.state === 'open'))
        || (filter === 'ready' && item.state === 'ready')
        || (filter === 'active' && (item.state === 'in_progress' || item.state === 'blocked'))
        || (filter === 'review' && item.state === 'awaiting_acceptance')
        || (filter === 'done' && (item.state === 'accepted' || item.state === 'done' || item.state === 'closed'))
    }

    /** How many requirements sit behind each state chip (project-scoped list). */
    function filterCounts(issues, attentionById) {
      const counts = { all: 0, needs_me: 0, pool: 0, ready: 0, active: 0, review: 0, done: 0 }
      for (const item of issues ?? []) {
        for (const key of Object.keys(counts)) {
          if (matchesFilter(item, key, attentionById)) counts[key] += 1
        }
      }
      return counts
    }

    /**
     * "Needs me" is virtual: it cuts across workflow states and depends on live
     * session data. The same rules drive rendering and j/k selection, so both
     * read from one function.
     */
    function visibleOf(state) {
      const attentionById = new Map()
      const pending = state.pending ?? {}
      const now = Date.now()
      for (const item of state.issues ?? []) {
        const reason = needsMeReason(item, state.agents, now, pendingDecision(pending, item))
        if (reason !== null) attentionById.set(item.id, reason)
      }
      const filter = state.filter ?? 'all'
      const query = (state.query ?? '').trim().toLowerCase()
      const matchesQuery = item => query === ''
        || [item.title, item.body, item.workspaceTitle, item.assignee, ...(item.labels ?? [])]
          .some(value => typeof value === 'string' && value.toLowerCase().includes(query))
      const matches = item => matchesQuery(item) && matchesFilter(item, filter, attentionById)
      return { attentionById, visible: (state.issues ?? []).filter(matches) }
    }

    // A container with 1–2px of sub-pixel overflow is not a scroll: hiding both
    // jump buttons is less noise than offering a one-pixel trip.
    const SCROLL_EDGE_TOLERANCE = 2

    /**
     * Where a scroll container sits right now. Pure so `node --test` can pin
     * the edges, the tolerance and the NaN/negative fallbacks without a browser.
     * `scrollable` is false for content that fits, which is what hides the buttons.
     */
    function scrollEdges(input) {
      const source = input !== null && typeof input === 'object' ? input : {}
      const size = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0)
      const clientHeight = size(source.clientHeight)
      const scrollHeight = Math.max(clientHeight, size(source.scrollHeight))
      const max = scrollHeight - clientHeight
      const scrollTop = Math.min(size(source.scrollTop), max)
      const scrollable = max > SCROLL_EDGE_TOLERANCE
      return {
        scrollable,
        atTop: !scrollable || scrollTop <= SCROLL_EDGE_TOLERANCE,
        atBottom: !scrollable || max - scrollTop <= SCROLL_EDGE_TOLERANCE,
      }
    }

    const NO_SCROLL_EDGES = Object.freeze({ scrollable: false, atTop: true, atBottom: true })

    /**
     * A smooth jump is motion, so it yields to the OS "reduce motion" setting:
     * `auto` lands on the same edge without the animation. Pure so the mapping
     * is testable without a browser.
     */
    function jumpBehavior(reducedMotion) {
      return reducedMotion === true ? 'auto' : 'smooth'
    }

    // Mounting a preset can fail after the session exists. The host records why
    // in `status.lastPresetError`; expose it so the panel can show it.
    function presetFailureText(status) {
      const text = status !== null && typeof status === 'object' ? status.lastPresetError : undefined
      return typeof text === 'string' && text !== '' ? text : undefined
    }

    /**
     * Why a queued requirement has not started yet, when its last start failed.
     *
     * The host keeps the failure per requirement (`listIssues().start`): a queue
     * that only says "waiting" cannot be told apart from a broken preset, which
     * is exactly the loop this state exists to end. `undefined` = no failure.
     */
    function startRetryText(start, t, now = Date.now()) {
      const error = start !== null && typeof start === 'object' ? start.error : undefined
      if (typeof error !== 'string' || error === '') return undefined
      const attempts = Number.isFinite(start.attempts) ? start.attempts : 0
      const waitMs = Number.isFinite(start.nextStartAt) ? start.nextStartAt - now : 0
      const when = waitMs > 0
        ? t('queueStartIn').replace('{seconds}', String(Math.ceil(waitMs / 1000)))
        : t('queueStartNext')
      return t('queueStartFailed')
        .replace('{count}', String(attempts))
        .replace('{error}', error)
        .replace('{when}', when)
    }

    function scrollToEdge(node, edge, behavior = 'smooth') {
      const top = edge === 'bottom' ? node.scrollHeight : 0
      if (typeof node.scrollTo === 'function') node.scrollTo({ top, behavior })
      else node.scrollTop = top
    }

    /**
     * The issue detail scroller plus its two floating jump buttons. Edges are
     * re-measured whenever the container scrolls, its content mutates (a comment
     * lands, a `<details>` opens), the window resizes, or another requirement is
     * selected — measuring once at mount goes stale on the first new comment.
     */
    function DetailScroll({ t, issueId, children }) {
      const ref = React.useRef(null)
      const [edges, setEdges] = React.useState(NO_SCROLL_EDGES)
      React.useEffect(() => {
        const node = ref.current
        if (node === null) return undefined
        let frame = 0
        const measure = () => {
          frame = 0
          const next = scrollEdges({ scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight })
          setEdges(prev => (prev.scrollable === next.scrollable && prev.atTop === next.atTop && prev.atBottom === next.atBottom ? prev : next))
        }
        const schedule = () => { if (frame === 0) frame = requestAnimationFrame(measure) }
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
        observer?.observe(node)
        const mutation = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null
        mutation?.observe(node, { childList: true, subtree: true, attributes: true })
        node.addEventListener('scroll', schedule, { passive: true })
        window.addEventListener('resize', schedule)
        measure()
        return () => {
          if (frame !== 0) cancelAnimationFrame(frame)
          observer?.disconnect()
          mutation?.disconnect()
          node.removeEventListener('scroll', schedule)
          window.removeEventListener('resize', schedule)
        }
      }, [issueId])
      const reducedMotion = () => typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
      const jump = edge => {
        if (ref.current === null) return
        scrollToEdge(ref.current, edge, jumpBehavior(reducedMotion()))
      }
      return h('div', { className: 'wb-detail-scroll-wrap' },
        h('div', { className: 'wb-detail-scroll', ref }, children),
        edges.scrollable && !edges.atTop
          ? h('button', {
            type: 'button',
            className: 'wb-detail-jump',
            'data-edge': 'top',
            title: t('scrollTop'),
            'aria-label': t('scrollTop'),
            onClick: () => { jump('top') },
          }, h(Glyph, { name: 'arrowUp', size: 14 }))
          : null,
        edges.scrollable && !edges.atBottom
          ? h('button', {
            type: 'button',
            className: 'wb-detail-jump',
            'data-edge': 'bottom',
            title: t('scrollBottom'),
            'aria-label': t('scrollBottom'),
            onClick: () => { jump('bottom') },
          }, h(Glyph, { name: 'arrowDown', size: 14 }))
          : null)
    }

    /** Human-readable conclusion for one `criteriaState` row. */
    function criteriaStatusText(t, status) {
      if (status === 'pass') return t('criteriaPassed')
      if (status === 'fail') return t('criteriaFailed')
      if (status === 'missing') return t('criteriaMissing')
      return t('criteriaWaiting')
    }

    /** Acceptance criteria rows, shared by the detail pane and the review card. */
    function CriteriaRows({ t, rows, dense }) {
      if (!Array.isArray(rows) || rows.length === 0) return null
      return h('ul', { className: 'wb-criteria-list', 'data-dense': dense === true ? 'true' : undefined },
        rows.map(row => h('li', { key: row.id, className: 'wb-criteria-row', 'data-status': row.status },
          h('span', { className: 'wb-criteria-text' },
            row.text,
            row.command === '' ? null : h('code', { className: 'wb-criteria-cmd' }, row.command)),
          h('span', { className: 'wb-criteria-kind' }, row.command === '' ? t('criteriaManual') : t('criteriaAuto')),
          h('span', { className: 'wb-criteria-status', 'data-status': row.status }, criteriaStatusText(t, row.status)))))
    }

    /**
     * The issue's acceptance criteria: read as a checklist, edit as the same
     * `text :: command` lines the compose drawer uses. Frozen while the host
     * waits for a verdict; a stale host keeps the draft instead of losing it.
     */
    function CriteriaSection({ t, issue, canEdit, frozen, onSave }) {
      const rows = criteriaState(issue)
      const [draft, setDraft] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const save = async () => {
        if (draft === null || saving) return
        setSaving(true)
        setError(null)
        try {
          await onSave(draft)
          setDraft(null)
        } catch (failure) {
          setError(staleCriteriaSignature(failure) ? t('criteriaRestart') : `${t('failed')}: ${messageOf(failure)}`)
        } finally {
          setSaving(false)
        }
      }
      const head = h('div', { className: 'wb-criteria-head' },
        h('h3', { className: 'wb-section-title' },
          h(Glyph, { name: 'check', size: 12 }),
          t('criteria'),
          h('span', { className: 'wb-devtag' }, String(rows.length))),
        canEdit
          ? h('button', {
            type: 'button',
            className: 'wb-btn',
            'data-tone': 'muted',
            disabled: saving,
            onClick: () => { setError(null); setDraft(criteriaText(issue.criteria)) },
          }, t('criteriaEdit'))
          : null)
      if (draft === null) {
        return h('section', { className: 'wb-criteria' },
          head,
          frozen ? h('p', { className: 'wb-hint' }, t('criteriaFrozen')) : null,
          rows.length === 0 ? h('p', { className: 'wb-hint' }, t('criteriaEmpty')) : h(CriteriaRows, { t, rows }))
      }
      return h('section', { className: 'wb-criteria' },
        head,
        h('textarea', {
          className: 'wb-issue-edit',
          rows: 3,
          autoFocus: true,
          spellCheck: false,
          value: draft,
          placeholder: t('composeCriteriaPlaceholder'),
          onChange: event => setDraft(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent?.isComposing === true) return
            if (event.key === 'Escape') { setDraft(null); setError(null) }
            else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
          },
        }),
        error === null ? null : h('p', { className: 'wb-issue-edit-error' }, error),
        h('div', { className: 'wb-issue-edit-foot' },
          h('button', { type: 'button', className: 'wb-btn', 'data-primary': true, disabled: saving, onClick: () => { void save() } }, t('criteriaSave')),
          h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: saving, onClick: () => { setDraft(null); setError(null) } }, t('criteriaCancel')),
          h('span', { className: 'wb-issue-edit-hint' }, t('bodyEditKeys'))))
    }

    /**
     * The requirement's text: a document to read, a textarea to edit.
     * A click on the prose starts the edit; a click on a link still follows it.
     */
    function IssueBody({ t, issue, canEdit, onSave }) {
      const [draft, setDraft] = React.useState(null)
      const [error, setError] = React.useState(null)
      const save = async () => {
        if (draft === null) return
        setError(null)
        try {
          await onSave(draft)
          setDraft(null)
        } catch (failure) {
          // A hot-reloaded panel can outrun the host half; say so instead of "failed".
          setError(staleUpdateSignature(failure) ? t('bodyEditNeedsRestart') : `${t('failed')}: ${messageOf(failure)}`)
        }
      }
      if (draft === null) {
        return h('div', {
          className: 'wb-issue-body',
          'data-editable': canEdit,
          role: canEdit ? 'button' : undefined,
          tabIndex: canEdit ? 0 : undefined,
          title: canEdit ? t('bodyEditHint') : undefined,
          onClick: canEdit ? event => { if (!event.target.closest?.('a')) setDraft(issue.body ?? '') } : undefined,
          onKeyDown: canEdit ? event => { if (event.key === 'Enter') { event.preventDefault(); setDraft(issue.body ?? '') } } : undefined,
        }, issue.body === '' || issue.body === undefined
          ? h('p', { className: 'wb-hint' }, t('noBody'))
          : renderMarkdown(issue.body))
      }
      return h('div', null,
        h('textarea', {
          className: 'wb-issue-edit',
          value: draft,
          autoFocus: true,
          spellCheck: false,
          onChange: event => setDraft(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent?.isComposing) return
            if (event.key === 'Escape') setDraft(null)
            else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
          },
        }),
        error === null ? null : h('p', { className: 'wb-issue-edit-error' }, error),
        h('div', { className: 'wb-issue-edit-foot' },
          h('button', { type: 'button', className: 'wb-btn', 'data-primary': true, onClick: () => { void save() } }, t('bodySave')),
          h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', onClick: () => setDraft(null) }, t('bodyCancel')),
          h('span', { className: 'wb-issue-edit-hint' }, t('bodyEditKeys'))))
    }

    // ---- loop facts: stages, progress, CI/PR, machine review, worktree --------

    /** Who a block waits for: 'agent' only when the host says so, else the human. */
    function blockNeeds(issue) {
      return issue?.blockedNeeds === 'agent' ? 'agent' : 'human'
    }

    /** Waiting at a stage gate: the verdict releases a stage, it is not the acceptance. */
    function stageGated(issue) {
      return issue?.state === 'awaiting_acceptance' && typeof issue.stage === 'string'
        && issue.stageGate !== null && typeof issue.stageGate === 'object' && issue.stageGate.stage === issue.stage
    }

    /** Stage facts for the header and the outputs fold; null without stages. */
    function stageInfo(issue, now = Date.now()) {
      if (typeof issue?.stage !== 'string') return null
      const defs = (Array.isArray(issue.stageDefs) ? issue.stageDefs : []).filter(item => typeof item?.id === 'string')
      const index = defs.findIndex(item => item.id === issue.stage)
      const outputs = issue.stageOutputs !== null && typeof issue.stageOutputs === 'object' ? issue.stageOutputs : {}
      const gated = stageGated(issue)
      const order = defs.length > 0 ? defs.map(item => item.id) : Object.keys(outputs)
      const before = id => (index === -1 || defs.length === 0 ? id !== issue.stage : order.indexOf(id) < index)
      // A host that predates `bot` in stageDefs has no `bot` key at all: null
      // means "unknown here", [] or '' means "configured to keep the owner".
      const nextDef = defs[index + 1]
      const nextBot = nextDef === undefined ? null : Object.hasOwn(nextDef, 'bot') ? (typeof nextDef.bot === 'string' ? nextDef.bot : '') : null
      return {
        id: issue.stage,
        label: defs[index]?.label ?? issue.stage,
        index: index === -1 ? null : index + 1,
        total: defs.length,
        round: Number.isInteger(issue.stageRounds?.[issue.stage]) ? issue.stageRounds[issue.stage] : 0,
        maxRounds: Number.isInteger(defs[index]?.maxRounds) ? defs[index].maxRounds : null,
        stayMs: typeof issue.stageStartedAt === 'number' ? Math.max(0, now - issue.stageStartedAt) : null,
        gate: gated ? (issue.stageGate.gate === 'reviewer' ? 'reviewer' : 'human') : null,
        stages: defs.map(item => ({ id: item.id, label: item.label ?? item.id, bot: typeof item.bot === 'string' ? item.bot : '' })),
        current: defs[index] === undefined ? null : {
          id: defs[index].id,
          bot: typeof defs[index].bot === 'string' ? defs[index].bot : '',
          reviewer: typeof defs[index].reviewer === 'string' ? defs[index].reviewer : '',
          gate: defs[index].gate === 'reviewer' || defs[index].gate === 'human' ? defs[index].gate : 'none',
          criteria: (Array.isArray(defs[index].criteria) ? defs[index].criteria : [])
            .filter(criterion => typeof criterion?.id === 'string' && typeof criterion?.text === 'string'),
        },
        next: nextDef === undefined ? null : { id: nextDef.id, label: nextDef.label ?? nextDef.id, bot: nextBot },
        outputs: order.filter(id => typeof outputs[id]?.text === 'string' && (before(id) || (gated && id === issue.stage)))
          .map(id => ({ id, label: defs.find(item => item.id === id)?.label ?? id, text: outputs[id].text, at: outputs[id].at ?? null, current: id === issue.stage })),
      }
    }

    /** Compact "time in stage": minutes, hours, then days. */
    function durationText(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
      if (ms < 3600e3) return `${Math.max(1, Math.round(ms / 60e3))}m`
      return ms < 86400e3 ? `${Math.round(ms / 3600e3)}h` : `${Math.round(ms / 86400e3)}d`
    }

    const CI_TONES = Object.freeze({ success: 'success', failure: 'danger', pending: 'warn', none: 'neutral' })
    const ciStatusOf = value => (value === 'success' || value === 'failure' ? value : 'pending')

    /** CI headline + linked PRs; status 'none' until a check has reported. */
    function ciView(issue) {
      const ci = issue?.ci !== null && typeof issue?.ci === 'object' ? issue.ci : null
      const prs = (Array.isArray(issue?.links?.prs) ? issue.links.prs : []).filter(pr => typeof pr?.url === 'string' && pr.url !== '')
      if (ci === null && prs.length === 0) return null
      const runs = (Array.isArray(ci?.runs) ? ci.runs : []).map(run => ({ name: String(run?.name ?? 'ci'), status: ciStatusOf(run?.conclusion), url: safeHref(run?.url) ?? '' }))
      return {
        status: runs.length === 0 ? 'none' : ciStatusOf(ci.conclusion),
        name: typeof ci?.name === 'string' ? ci.name : '',
        url: safeHref(ci?.url) ?? '',
        sha: typeof ci?.sha === 'string' ? ci.sha.slice(0, 7) : '',
        runs,
        prs: prs.map(pr => ({ url: safeHref(pr.url) ?? '', number: Number.isInteger(pr.number) ? pr.number : null, state: pr.state === 'merged' || pr.state === 'closed' ? pr.state : 'open', branch: typeof pr.branch === 'string' ? pr.branch : '' })),
      }
    }

    /**
     * Turn the host's worktree status into the two button faces. The host owns
     * git/CLI checks (docs/WORKTREE.md); this only picks the wording and tone.
     * `term` follows the hosting platform: GitHub is PR, GitLab/Gitea are MR.
     */
    function worktreeView(status, t) {
      if (status === null || typeof status !== 'object' || status.available !== true) return null
      const term = status.pr?.term === 'PR' ? 'PR' : 'MR'
      const local = status.local !== null && typeof status.local === 'object' ? status.local : {}
      const target = typeof local.target === 'string' ? local.target : ''
      let localKey
      let localTone
      let localEnabled = false
      switch (local.state) {
        case 'ready': localKey = 'worktreeMergeLocal'; localEnabled = true; break
        case 'merged': localKey = 'worktreeMergedLocal'; localTone = 'success'; break
        case 'conflict': localKey = 'worktreeMergeConflict'; localTone = 'danger'; break
        case 'dirty-worktree': localKey = 'worktreeDirtyWorktree'; localTone = 'danger'; break
        case 'dirty-main': localKey = 'worktreeDirtyMain'; localTone = 'danger'; break
        case 'not-on-target': localKey = 'worktreeNotOnTarget'; localTone = 'danger'; break
        case 'missing-branch': localKey = 'worktreeMissingBranch'; localTone = 'danger'; break
        case 'no-method': localKey = 'worktreeNoMethod'; localTone = 'danger'; break
        case 'not-accepted': localKey = 'worktreeNotAccepted'; localTone = 'muted'; break
        default: localKey = 'worktreeLocalUnavailable'; localTone = 'danger'
      }
      const pr = status.pr !== null && typeof status.pr === 'object' ? status.pr : {}
      let prKey
      let prTone
      let prEnabled = false
      let prAction = 'none'
      if (pr.state === 'open') {
        if (pr.canMerge === true && pr.action === 'merge') {
          prKey = 'worktreeMergePr'
          prEnabled = true
          prAction = 'merge-pr'
        } else {
          prKey = 'worktreePrCannotMerge'
          prTone = 'danger'
        }
      } else if (pr.state === 'merged') {
        prKey = 'worktreePrMerged'
        prTone = 'success'
      } else if (pr.state === 'closed') {
        if (pr.canCreate === true && pr.action === 'create') {
          prKey = 'worktreeRecreatePr'
          prEnabled = true
          prAction = 'create-pr'
        } else {
          prKey = 'worktreePrClosed'
          prTone = 'muted'
        }
      } else if (pr.state === 'none') {
        if (pr.canCreate === true && pr.action === 'create') {
          prKey = 'worktreeCreatePr'
          prEnabled = true
          prAction = 'create-pr'
        } else {
          prKey = 'worktreeCreatePr'
          prTone = 'muted'
        }
      } else if (pr.state === 'not-accepted') {
        prKey = 'worktreeNotAccepted'
        prTone = 'muted'
      } else {
        prKey = 'worktreePrUnavailable'
        prTone = 'danger'
      }
      return {
        term,
        target,
        local: {
          label: t(localKey).replace('{target}', target),
          tone: localTone,
          enabled: localEnabled,
          reason: typeof local.reason === 'string' && local.reason !== '' ? local.reason : null,
        },
        pr: {
          label: t(prKey).replace('{term}', term),
          tone: prTone,
          enabled: prEnabled,
          action: prAction,
          url: safeHref(pr.url) ?? '',
          number: Number.isInteger(pr.number) ? pr.number : null,
          reason: typeof pr.reason === 'string' && pr.reason !== '' ? pr.reason : null,
        },
      }
    }

    /** The agent-written progress record (baton_progress_update); null when empty. */
    const PROGRESS_ROWS = Object.freeze(['tried', 'blocker', 'next', 'notes'])
    function progressView(progress) {
      if (progress === null || typeof progress !== 'object') return null
      const rows = PROGRESS_ROWS.filter(key => typeof progress[key] === 'string' && progress[key].trim() !== '').map(key => ({ key, text: progress[key] }))
      const rejection = typeof progress.rejection?.note === 'string' && progress.rejection.note !== '' ? progress.rejection : null
      if (rows.length === 0 && rejection === null) return null
      return { rows, rejection, updatedAt: progress.updatedAt ?? null, bySessionId: progress.bySessionId ?? null }
    }

    /** The automatic review as the review card states it, or null. */
    function machineReviewView(issue) {
      const review = issue?.machineReview
      if (review?.verdict === 'accept' || review?.verdict === 'reject') {
        return { kind: review.verdict === 'accept' ? 'passed' : 'rejected', note: typeof review.note === 'string' ? review.note : '', sessionId: review.reviewerSessionId ?? null }
      }
      const request = issue?.reviewRequest
      if (request?.status === 'requested') return { kind: 'requested', note: '', sessionId: request.sessionId ?? null }
      if (request?.status === 'skipped') return { kind: 'skipped', note: typeof request.reason === 'string' ? request.reason : '', sessionId: null }
      return null
    }

    /** Header pills: stage position/round/stay, worktree branch (copies the path), CI. */
    function LoopPills({ t, issue, onCopy }) {
      const stage = stageInfo(issue)
      const ci = ciView(issue)
      const tree = typeof issue.worktree?.branch === 'string' ? issue.worktree : null
      const round = stage === null ? '' : t('stageRound').replace('{round}', String(stage.round)).replace('{max}', stage.maxRounds === null ? '∞' : String(stage.maxRounds))
      return h(React.Fragment, null,
        stage === null ? null : h('span', { className: 'wb-pill', 'data-tone': 'stage', title: t('stageHint') },
          `${t('stagePill')} ${stage.index === null ? '' : `${stage.index}/${stage.total} · `}${stage.label} · ${round}`,
          stage.stayMs === null ? '' : ` · ${t('stageStay').replace('{time}', durationText(stage.stayMs))}`),
        tree === null ? null : h('button', {
          type: 'button', className: 'wb-pill wb-pill-btn', title: `${tree.path ?? ''} · ${t('worktreeCopy')}`, onClick: () => onCopy(String(tree.path ?? '')),
        }, h(Glyph, { name: 'branch', size: 11 }), tree.branch),
        ci === null ? null : h(ci.url === '' ? 'span' : 'a', {
          className: 'wb-pill', 'data-tone': CI_TONES[ci.status], 'data-dot': true, title: t('ciHint'),
          ...(ci.url === '' ? {} : { href: ci.url, target: '_blank', rel: 'noreferrer noopener' }),
        }, `CI ${t(`ci_${ci.status}`)}${ci.name === '' ? '' : ` · ${ci.name}`}`))
    }

    /** Stage track, who runs the current stage, and the outputs of earlier stages. */
    function StageSection({ t, issue }) {
      const stage = stageInfo(issue)
      if (stage === null) return null
      const current = stage.current
      const next = stage.next
      const gateName = current?.gate === 'reviewer' ? t('stagesGateReviewer') : current?.gate === 'human' ? t('stagesGateHuman') : t('stagesGateNone')
      return h('section', { className: 'wb-loop' },
        h('h3', { className: 'wb-section-title' }, h(Glyph, { name: 'branch', size: 12 }), t('stageTitle')),
        stage.stages.length === 0 ? null : h('div', { className: 'wb-loop-row' }, stage.stages.map((item, n) => h('span', {
          key: item.id, className: 'wb-pill', 'data-tone': item.id === stage.id ? 'stage' : 'muted',
          title: item.bot === '' ? undefined : `${t('stagesBot')}: ${item.bot}`,
        }, `${n + 1}. ${item.label}`))),
        current === null ? null : h('p', { className: 'wb-hint' },
          `${t('stageRunsAs').replace('{bot}', current.bot === '' ? (issue.assignee ?? t('unassigned')) : current.bot)}`
          + ` · ${t('stageGateLine').replace('{gate}', gateName)}`
          + (current.gate === 'reviewer' ? ` (${current.reviewer === '' ? t('stagesReviewerInherit') : current.reviewer})` : '')),
        current !== null && current.criteria.length > 0
          ? h('div', { className: 'wb-stage-criteria' },
            h('span', { className: 'wb-field-name' }, t('stageCriteriaTitle')),
            current.criteria.map(criterion => h('div', { key: criterion.id, className: 'wb-stage-criterion-row' },
              h('span', { className: 'wb-devtag' }, criterion.id),
              h('span', null, criterion.text),
              typeof criterion.command === 'string' && criterion.command !== '' ? h('code', { className: 'wb-devtag' }, criterion.command) : null)))
          : null,
        next === null ? null : h('p', { className: 'wb-hint' }, next.bot === null
          ? t('stageNextPlain').replace('{stage}', next.label)
          : next.bot === '' || next.bot === issue.assignee
            ? t('stageNextSame').replace('{stage}', next.label)
            : t('stageNextBot').replace('{stage}', next.label).replace('{bot}', next.bot)),
        stage.outputs.length === 0 ? h('p', { className: 'wb-hint' }, t('stageNoOutputs')) : stage.outputs.map(item => h('details', { key: item.id, className: 'wb-fold' },
          h('summary', null, t(item.current ? 'stageOutputCurrent' : 'stageOutputOf').replace('{stage}', item.label), item.at === null ? null : h('span', { className: 'wb-devtag' }, relTime(item.at))),
          renderMarkdown(item.text))))
    }

    /** Read-only progress: the agent writes it with baton_progress_update (docs/PANEL-CLIENT.md). */
    function ProgressSection({ t, issue, shell }) {
      const view = progressView(issue.progress)
      if (view === null) return null
      // Routine progress stays folded; a blocker or a send-back is the reason to open it.
      const open = view.rejection !== null || view.rows.some(row => row.key === 'blocker')
      return h('details', { className: 'wb-loop wb-fold', open: open ? true : undefined },
        h('summary', { className: 'wb-section-title' }, h(Glyph, { name: 'edit', size: 12 }), t('progressTitle'),
          view.updatedAt === null ? null : h('span', { className: 'wb-devtag' }, relTime(view.updatedAt))),
        view.rejection === null ? null : h('div', { className: 'wb-callout', 'data-tone': 'warn' }, h(Glyph, { name: 'alert', size: 14 }),
          h('span', null, h('b', null, t('progressRejection')), ' ', view.rejection.note)),
        h('dl', { className: 'wb-progress' }, view.rows.map(row => h(React.Fragment, { key: row.key },
          h('dt', null, t(`progress_${row.key}`)), h('dd', null, renderMarkdown(row.text))))),
        h('p', { className: 'wb-hint' }, t('progressReadOnly'),
          view.bySessionId === null ? null : h(React.Fragment, null, ' · ', h(SessionRef, { t, shell, sessionId: view.bySessionId }))))
    }

    /** CI headline (failure in the danger tone) and the linked pull requests. */
    function LinksSection({ t, issue }) {
      const ci = ciView(issue)
      if (ci === null) return null
      const link = (url, text) => (url === '' ? h('span', null, text) : h('a', { href: url, target: '_blank', rel: 'noreferrer noopener' }, text))
      return h('section', { className: 'wb-loop' },
        h('h3', { className: 'wb-section-title' }, h(Glyph, { name: 'branch', size: 12 }), t('linksTitle')),
        h('div', { className: 'wb-callout', 'data-tone': ci.status === 'failure' ? 'danger' : ci.status === 'pending' ? 'warn' : undefined },
          h(Glyph, { name: ci.status === 'success' ? 'check' : ci.status === 'failure' ? 'alert' : 'clock', size: 14 }),
          h('span', null, h('b', null, `CI ${t(`ci_${ci.status}`)}`),
            ci.name === '' ? null : h(React.Fragment, null, ' · ', link(ci.url, ci.name)),
            ci.sha === '' ? null : h('code', { className: 'wb-devtag' }, ` ${ci.sha}`),
            ci.runs.length < 2 ? null : h('span', { className: 'wb-loop-row' }, ci.runs.map(run => h('span', { key: run.name, className: 'wb-pill', 'data-tone': CI_TONES[run.status] }, link(run.url, `${run.name} · ${t(`ci_${run.status}`)}`)))))),
        ci.prs.length === 0 ? h('p', { className: 'wb-hint' }, t('prNone')) : h('ul', { className: 'wb-pr-list' }, ci.prs.map(pr => h('li', { key: pr.url },
          h('span', { className: 'wb-pill', 'data-tone': pr.state === 'merged' ? 'review' : pr.state === 'closed' ? 'muted' : 'success' }, t(`pr_${pr.state}`)),
          link(pr.url, pr.number === null ? pr.url : `PR #${pr.number}`),
          pr.branch === '' ? null : h('code', { className: 'wb-devtag' }, pr.branch)))))
    }

    /** Secondary detail facts live behind one quiet toggle so the header stays skim-able. */
    function DetailMore({ t, children }) {
      const [open, setOpen] = React.useState(false)
      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'wb-more-btn',
          'aria-expanded': open,
          onClick: () => setOpen(value => !value),
        }, t(open ? 'less' : 'more'), h('span', { className: 'wb-caret', 'aria-hidden': 'true' }, open ? '▴' : '▾')),
        open ? h('div', { className: 'wb-detail-more' }, children) : null)
    }

    /** Row density is a rare view choice: keep it behind the toolbar's overflow menu. */
    function ViewMenu({ t, density, onDensity }) {
      const current = density ?? 'comfortable'
      const close = event => {
        const details = event.currentTarget.closest('details')
        if (details !== null) details.open = false
      }
      return h('details', {
        className: 'wb-viewmenu',
        onKeyDown: event => { if (event.key === 'Escape') event.currentTarget.open = false },
      },
      h('summary', { className: 'wb-viewmenu-btn', title: t('viewOptions'), 'aria-label': t('viewOptions') }, h(Glyph, { name: 'more', size: 14 })),
      h('div', { className: 'wb-viewmenu-backdrop', onClick: close }),
      h('div', { className: 'wb-viewmenu-pop', role: 'menu', 'aria-label': t('viewOptions') },
        [['comfortable', t('densityComfortable')], ['compact', t('densityCompact')]].map(([value, label]) =>
          h('button', {
            key: value,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': current === value,
            className: 'wb-viewmenu-item',
            'data-on': current === value,
            onClick: event => {
              close(event)
              if (value !== current) onDensity(value)
            },
          }, h('span', null, label), current === value ? h(Glyph, { name: 'check', size: 12 }) : null))))
    }

    /**
     * Manual worktree actions: merge the requirement branch into the main
     * workspace, or create/merge the hosting PR/MR. Hidden for non-worktree
     * requirements; every disabled state states its reason next to the button.
     */
    function WorktreeMergeSection({ t, issue, status, loading, error, unsupported, busy, onAction, onRefresh }) {
      if (issue === undefined || issue === null || issue.worktree === null || typeof issue.worktree !== 'object') return null
      const title = h('h3', { className: 'wb-section-title' }, h(Glyph, { name: 'branch', size: 12 }), t('worktreeMergeTitle'))
      const refresh = h('button', {
        type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: busy === true, onClick: onRefresh,
      }, t('worktreeRefresh'))
      if (unsupported === true) {
        return h('section', { className: 'wb-loop wb-merge' }, title, h('p', { className: 'wb-hint' }, t('worktreeActionsNeedsRestart')))
      }
      if (loading === true) {
        return h('section', { className: 'wb-loop wb-merge' }, title, h('p', { className: 'wb-hint' }, t('worktreeStatusLoading')))
      }
      if (typeof error === 'string' && error !== '') {
        return h('section', { className: 'wb-loop wb-merge' }, title,
          h('div', { className: 'wb-callout', 'data-tone': 'danger' }, h(Glyph, { name: 'alert', size: 14 }), h('span', null, error)),
          h('div', { className: 'wb-merge-row' }, refresh))
      }
      const view = worktreeView(status, t)
      if (view === null) {
        return h('section', { className: 'wb-loop wb-merge' }, title,
          h('p', { className: 'wb-hint' }, t('failed')),
          h('div', { className: 'wb-merge-row' }, refresh))
      }
      const reason = (text, tone) => (typeof text === 'string' && text !== ''
        ? h('span', { className: 'wb-merge-reason', 'data-tone': tone }, text)
        : null)
      return h('section', { className: 'wb-loop wb-merge' },
        title,
        h('div', { className: 'wb-merge-row' },
          h('button', {
            type: 'button', className: 'wb-btn', 'data-tone': view.local.tone,
            disabled: busy === true || view.local.enabled !== true,
            title: view.local.reason ?? undefined,
            onClick: view.local.enabled === true ? () => onAction('merge') : undefined,
          }, view.local.label),
          reason(view.local.reason, view.local.tone)),
        h('div', { className: 'wb-merge-row' },
          h('button', {
            type: 'button', className: 'wb-btn', 'data-tone': view.pr.tone,
            disabled: busy === true || view.pr.enabled !== true,
            title: view.pr.reason ?? undefined,
            onClick: view.pr.enabled === true ? () => onAction(view.pr.action) : undefined,
          }, view.pr.label),
          view.pr.url === '' ? null : h('a', {
            className: 'wb-merge-link', href: view.pr.url, target: '_blank', rel: 'noreferrer noopener',
          }, `${t('worktreeViewPr').replace('{term}', view.term)}${view.pr.number === null ? '' : ` #${view.pr.number}`}`),
          reason(view.pr.reason, view.pr.tone)),
        h('div', { className: 'wb-merge-row' }, refresh))
    }

    function PageBody(props) {
      const t = props.t
      const state = usePanel()
      const remote = props.remote
      const shell = props.shell
      const presetFailure = presetFailureText(state.status)

      // Session titles arrive after the first session-list projection; bump a
      // tick when the shell updates so a title replaces the short id in place.
      const [, setSessionTick] = React.useState(0)
      React.useEffect(() => {
        if (shell === undefined) return undefined
        return shell.subscribe(() => setSessionTick(value => value + 1))
      }, [shell])

      // Notices report one completed action; leaving them up forever pushes the
      // list down and reads like a permanent error bar.
      React.useEffect(() => {
        const notice = state.notice
        if (notice === undefined) return undefined
        const timer = setTimeout(() => {
          if (panel.get().notice === notice) panel.set({ notice: undefined })
        }, 4000)
        return () => clearTimeout(timer)
      }, [state.notice])

      // The event tab pages from a seq cursor, so it loads page one when the tab
      // is first opened (or after the project filter moves) rather than on every
      // render; `eventsLoaded` is what makes that idempotent.
      React.useEffect(() => {
        if ((state.tab ?? 'req') !== 'events') return
        if (state.eventsLoaded === true || state.eventsBusy === true) return
        void loadEvents(remote, t, { reset: true })
      }, [state.tab, state.eventsLoaded, state.eventsBusy, remote, t])

      // The relations tab holds one derived snapshot per project; load it when
      // the tab (or the project under it) changes, not on every render.
      React.useEffect(() => {
        if ((state.tab ?? 'req') !== 'flows') return
        if (state.flowsBusy === true) return
        const scope = state.project ?? ''
        if (state.flowsProject === scope && (state.flows !== undefined || state.flowsError !== undefined)) return
        void loadFlows(remote, t)
      }, [state.tab, state.project, state.flows, state.flowsProject, state.flowsBusy, state.flowsError, remote, t])

      const openEvents = (options = {}) => {
        panel.set({ eventsLoaded: false })
        void loadEvents(remote, t, options)
      }

      const draftEntry = issueId => (state.drafts ?? {})[issueId] ?? { c: '', r: '' }
      const setDraft = (issueId, field, text) => {
        const drafts = writeDraft(panel.get().drafts, issueId, field, text)
        panel.set({ drafts })
        persistDrafts(panelStorage(), drafts)
      }
      const clearDraft = (issueId, field) => {
        const drafts = writeDraft(panel.get().drafts, issueId, field, '')
        panel.set({ drafts })
        persistDrafts(panelStorage(), drafts)
      }

      const sendComment = async () => {
        if (state.issueId === null || draftEntry(state.issueId).c.trim() === '') return
        panel.set({ busy: true, error: undefined })
        try {
          await callRpc(remote.addComment(state.issueId, draftEntry(state.issueId).c.trim()))
          clearDraft(state.issueId, 'c')
          await refreshSelectedIssue(remote, t, state.issueId)
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      // One write for the inline editor: the host emits `issue.updated`, so the
      // state machine, the wake policy and the activity stream all see the edit.
      const saveBody = async text => {
        if (state.issueId === null) return
        await callRpc(remote.updateIssue(state.issueId, '', text))
        await refreshSelectedIssue(remote, t, state.issueId)
      }

      /**
       * Save the detail pane's acceptance criteria; empty text clears them.
       *
       * A dedicated RPC instead of `updateIssue`: the board read truncates the
       * body, so resending it from here would silently shorten long requirements.
       */
      const saveCriteria = async text => {
        const current = panel.get()
        if (current.issueId === null) return
        await callRpc(remote.setCriteria(current.issueId, JSON.stringify(parseCriteriaText(text))))
        await refreshSelectedIssue(remote, t, current.issueId)
      }

      const copyPrompt = async () => {
        const ok = await copyText(t('emptyPrompt'))
        panel.set({ copied: ok })
      }

      /** Hand the requirement to an agent; the host queue decides when it starts. */
      const assignIssue = async roleId => {
        const target = typeof roleId === 'string' ? roleId : state.assignTo.trim()
        if (state.issueId === null || target === '') return
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.assignIssue(state.issueId, target))
          const role = panel.get().roles.find(item => item.id === target)
          panel.set({ busy: false, assignTo: '', notice: t('assignedTo').replace('{role}', role?.name ?? target) })
          await refreshSelectedIssue(remote, t, state.issueId)
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      /** Human verdict: accept finishes it, reject reopens the work with the note.
       * `override` skips the host's evidence gate (the panel's "accept anyway"). */
      const review = async (verdict, override) => {
        if (state.issueId === null) return
        const note = draftEntry(state.issueId).r.trim()
        panel.set({ busy: true, error: undefined })
        try {
          try {
            await callRpc(remote.reviewIssue(state.issueId, verdict, note, override === true))
          } catch (error) {
            // A host that predates the override argument still takes three.
            if (!staleOverrideSignature(error)) throw error
            await callRpc(remote.reviewIssue(state.issueId, verdict, note))
            panel.set({ notice: t('overrideNeedsRestart') })
          }
          panel.set({ busy: false })
          clearDraft(state.issueId, 'r')
          await refreshSelectedIssue(remote, t, state.issueId)
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      const issue = state.issue
      const filter = state.filter ?? 'all'
      const { attentionById, visible } = visibleOf(state)
      const workerStatus = issue === undefined ? undefined : sessionStatus(state.agents, issue.leadSessionId)

      // j/k walks the visible list, Enter re-opens the selection, / jumps to
      // search. Typing anywhere keeps its own keys; panel-wide shortcuts never
      // steal keystrokes from a composer.
      const searchRef = React.useRef(null)
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onKeyDown = event => {
          if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
          const current = panel.get()
          const target = event.target
          const tag = target === null || target === undefined ? '' : target.tagName
          const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
          if (event.key === 'Escape' && typing && tag === 'INPUT') {
            if (searchRef.current !== null) searchRef.current.blur()
            if ((current.query ?? '') !== '') panel.set({ query: '' })
            return
          }
          if (typing) return
          if ((current.tab ?? 'req') !== 'req' || current.composing === true) return
          if (event.key === '/') {
            event.preventDefault()
            if (searchRef.current !== null) searchRef.current.focus()
            return
          }
          if (event.key !== 'j' && event.key !== 'k' && event.key !== 'Enter') return
          const list = visibleOf(current).visible
          if (list.length === 0) return
          if (event.key === 'Enter') {
            if (current.issueId !== null) {
              event.preventDefault()
              void openIssue(remote, t, current.issueId)
            }
            return
          }
          event.preventDefault()
          const index = list.findIndex(item => item.id === current.issueId)
          const nextIndex = index === -1
            ? (event.key === 'j' ? 0 : list.length - 1)
            : Math.min(Math.max(index + (event.key === 'j' ? 1 : -1), 0), list.length - 1)
          const next = list[nextIndex]
          void openIssue(remote, t, next.id)
          if (typeof document !== 'undefined' && typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              const row = document.querySelector('[data-issue-id="' + next.id + '"]')
              if (row !== null && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
            })
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [remote, t])
      const projectChoices = state.projects.map(project => ({
        key: projectKey(project),
        title: projectTitle(t, project),
        count: project.count ?? 0,
      }))
      const pinnedProjects = otherRecentProjects(state.recentProjects, state.project)
        .map(key => projectChoices.find(item => item.key === key))
        .filter(item => item !== undefined)
      const currentProject = projectChoices.find(item => item.key === state.project)

      /** One click on a project, whether it is pinned or inside the hover menu. */
      async function chooseProject(value) {
        const recent = value === ''
          ? (state.recentProjects ?? [])
          : pushRecentProject(state.recentProjects, value)
        panel.set({ project: value, projectOpen: false, recentProjects: recent })
        persistProject(panelStorage(), value)
        if (value !== '') persistRecentProjects(panelStorage(), recent)
        await refresh(remote, t)
      }

      /** One-click assign from the list: the row's picker does not need the detail pane. */
      async function assignFromRow(remote, t, issueId, roleId) {
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.assignIssue(issueId, roleId))
          await refresh(remote, t)
          const role = panel.get().roles.find(item => item.id === roleId)
          // The row leaves the pool filter the moment it is assigned, so say what
          // happened instead of letting the row vanish without explanation.
          panel.set({ busy: false, notice: t('assignedTo').replace('{role}', role?.name ?? roleId) })
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      /** Inbox shortcut: accept without a note; a rejection still needs words. */
      async function acceptFromRow(issueId, notice = 'acceptNotice') {
        panel.set({ busy: true, error: undefined, notice: undefined })
        let legacy = false
        try {
          try {
            await callRpc(remote.reviewIssue(issueId, 'accept', '', false))
          } catch (error) {
            if (!staleOverrideSignature(error)) throw error
            await callRpc(remote.reviewIssue(issueId, 'accept', ''))
            legacy = true
          }
          await refresh(remote, t)
          panel.set({ busy: false, notice: legacy ? t('overrideNeedsRestart') : t(notice) })
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      /** Inbox shortcut: release a blocked requirement back to the queue. */
      async function unblockFromRow(issueId) {
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.unblockIssue(issueId, ''))
          await refresh(remote, t)
          panel.set({ busy: false, notice: t('unblockedNotice') })
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      const onQuick = (action, issueId) => {
        if (action === 'accept' || action === 'release') {
          void acceptFromRow(issueId, action === 'release' ? 'stageReleasedNotice' : 'acceptNotice')
          return
        }
        if (action === 'open') {
          // The answer belongs to the conversation's own composer; the board only
          // gets the human there without opening the requirement first.
          const item = panel.get().issues.find(entry => entry.id === issueId)
          const sessionId = item?.leadSessionId ?? item?.mainSessionId
          if (typeof sessionId === 'string' && sessionId !== '' && shell !== undefined && typeof shell.open === 'function') shell.open(sessionId)
          return
        }
        void unblockFromRow(issueId)
      }
      const quickOf = item => {
        if (filter !== 'needs_me') return undefined
        if (item.state === 'awaiting_acceptance') return stageGated(item) ? 'release' : 'accept'
        if (item.state === 'blocked') return 'unblock'
        return pendingDecision(panel.get().pending ?? {}, item) === undefined ? undefined : 'open'
      }

      /** End the selected requirement so the slot it holds is free again. */
      async function unblockRequirement() {
        const current = panel.get()
        if (current.issueId === null) return
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.unblockIssue(current.issueId, ''))
          await refreshSelectedIssue(remote, t, current.issueId)
          panel.set({ busy: false, notice: t('unblockedNotice') })
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      async function closeRequirement() {
        const current = panel.get()
        if (current.issueId === null) return
        const confirmed = typeof window.confirm === 'function'
          ? window.confirm(t('closeHint'))
          : true
        if (!confirmed) return
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.closeIssue(current.issueId, ''))
          await refresh(remote, t)
          panel.set({ busy: false, notice: t('closedNotice'), ...(panel.get().issueId === current.issueId ? { issueId: null, issue: undefined } : {}) })
        } catch (error) {
          panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        }
      }

      /** One manual worktree action (merge local, create PR/MR, merge PR/MR). */
      async function runWorktreeAction(action) {
        const current = panel.get()
        const issueId = current.issueId
        if (typeof issueId !== 'string' || issueId === '') return
        panel.set({ worktreeBusy: true, error: undefined, notice: undefined })
        try {
          const result = await callRpc(remote.worktreeAction(issueId, action))
          await refreshSelectedIssue(remote, t, issueId)
          if (panel.get().issueId !== issueId) {
            panel.set({ worktreeBusy: false })
            return
          }
          const term = result?.pr?.term === 'PR' ? 'PR' : 'MR'
          let notice = t('worktreeActionDone')
          if (action === 'merge' && result?.local?.state === 'merged') {
            notice = t('worktreeMergedNotice').replace('{target}', result.local.target ?? '')
          } else if (action === 'create-pr') {
            notice = t('worktreePrCreatedNotice').replace('{term}', term)
          } else if (action === 'merge-pr') {
            notice = result?.pr?.state === 'merged'
              ? t('worktreePrMergedNotice').replace('{term}', term)
              : t('worktreePrMergeRequestedNotice').replace('{term}', term)
          }
          panel.set({ worktreeBusy: false, notice })
        } catch (error) {
          panel.set({ worktreeBusy: false })
          if (panel.get().issueId !== issueId) return
          panel.set({ error: `${t('failed')}: ${messageOf(error)}` })
          await loadWorktreeStatus(remote, t, issueId, issueGeneration)
        }
      }

      async function refreshWorktreeStatus() {
        const current = panel.get()
        if (typeof current.issueId !== 'string' || current.issueId === '') return
        await loadWorktreeStatus(remote, t, current.issueId, issueGeneration)
      }

      // A Ready requirement is either about to start, parked behind a busy
      // owner, or waiting out a failed start; say which, otherwise it looks stuck.
      const queueCallout = issue !== undefined && issue.state === 'ready'
        ? (() => {
          const owner = issue.assignee ?? ''
          const role = state.roles.find(item => item.id === owner)
          const limit = role?.load ?? 3
          const running = state.issues.filter(item => item.assignee === owner && item.state === 'in_progress').length
          const startFailure = startRetryText(issue.start, t)
          const text = startFailure !== undefined
            ? startFailure
            : running >= limit
              ? t('queueWaiting').replace('{role}', role?.name ?? owner).replace('{running}', String(running)).replace('{limit}', String(limit))
              : t('queueHint')
          return h('div', { className: 'wb-callout', 'data-tone': 'warn' },
            h(Glyph, { name: 'clock', size: 14 }),
            h('span', null, text))
        })()
        : null

      // A block always has a reason; hiding it leaves the user with a red pill
      // and no idea what to do, so the reason and the way out sit together.
      const blockedCallout = issue !== undefined && issue.state === 'blocked'
        ? h('div', { className: 'wb-callout', 'data-tone': 'warn' },
          h(Glyph, { name: 'alert', size: 14 }),
          h('span', null,
            h('b', null, t('blockedTitle')),
            ' ',
            issue.blockedReason === null || issue.blockedReason === undefined || issue.blockedReason === ''
              ? t('blockedNoReason')
              : issue.blockedReason,
            ' ',
            issue.resumeState === 'ready' ? t('blockedQueue') : t('blockedWork'),
            ' ',
            h('span', { className: 'wb-pill', 'data-tone': blockNeeds(issue) === 'agent' ? 'info' : 'danger' }, t(blockNeeds(issue) === 'agent' ? 'blockedNeedsAgent' : 'blockedNeedsHuman'))),
          h('button', {
            type: 'button',
            className: 'wb-btn',
            disabled: state.busy,
            onClick: () => { void unblockRequirement() },
          }, t('unblockAction')))
        : null

      // A session blocked on an answer cannot move until a human does something,
      // and the workflow state cannot show it: say what it is waiting for and
      // hand the user the one click that reaches the conversation.
      const waiting = issue === undefined ? undefined : pendingDecision(state.pending ?? {}, issue)
      const waitingSession = issue === undefined ? undefined : issue.leadSessionId ?? issue.mainSessionId
      const decisionCallout = waiting === undefined
        ? null
        : h('div', { className: 'wb-callout', 'data-tone': 'warn' },
          h(Glyph, { name: 'alert', size: 14 }),
          h('span', null,
            h('b', null, t('sessionDecision')),
            ' ',
            pendingText(waiting, t)),
          shell === undefined || typeof shell.open !== 'function' || typeof waitingSession !== 'string' || waitingSession === ''
            ? null
            : h('button', {
              type: 'button',
              className: 'wb-btn',
              onClick: () => { shell.open(waitingSession) },
            }, t('decisionAction')))

      // A requirement the human parked with "no agent" will never be claimed by
      // the automatic assigner, so the pool must say why instead of looking stuck.
      const heldCallout = issue !== undefined && issue.autoAssign === false && (issue.state === 'pool' || issue.state === 'open')
        ? h('div', { className: 'wb-callout' },
          h(Glyph, { name: 'clock', size: 14 }),
          h('span', null, h('b', null, t('heldTitle')), ' ', t('heldHint')))
        : null

      // A requirement that reached `in_progress` never leaves it on its own: the
      // session that was supposed to work on it can die without submitting, so
      // the manual release valve stays one click away in the header. The same
      // valve drops an invalid or unwanted `pool` requirement.
      const canClose = canCloseIssue(issue)

      const ownerRole = issue === undefined || issue.assignee === null || issue.assignee === undefined
        ? undefined
        : state.roles.find(item => item.id === issue.assignee)
      const ownerName = issue === undefined || issue.assignee === null || issue.assignee === undefined
        ? t('unassigned')
        : ownerRole?.name ?? issue.assignee

      // Assigning is part of reading the requirement, so it sits in the header's
      // More panel instead of a card in the middle of the page; picking a role is the action.
      const assignControl = issue !== undefined && (issue.state === 'pool' || issue.state === 'open')
        ? h('label', { className: 'wb-select-wrap', title: t('assignHint') },
          h('span', null, t('assignTitle')),
          h('select', {
            value: '',
            'aria-label': t('assignTitle'),
            onChange: event => {
              const roleId = event.target.value
              if (roleId !== '') void assignIssue(roleId)
            },
          }, [h('option', { key: '@pick', value: '' }, t('assignQuick'))]
            .concat(state.roles.filter(role => role.disabled !== true).map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))))
        : null

      // The review card shows the same checklist the detail pane does; a single
      // non-passing row disables plain acceptance, and "accept anyway" records
      // the human override on the host.
      // A stage gate releases one stage: the requirement-level criteria are not
      // checked there, so the card shows neither them nor "accept anyway".
      const gated = stageGated(issue)
      const gateStage = gated ? stageInfo(issue) : null
      const machine = issue === undefined || issue.state !== 'awaiting_acceptance' ? null : machineReviewView(issue)
      const reviewRows = issue === undefined || gated ? [] : criteriaState(issue)
      const reviewBlocked = reviewRows.some(row => row.status !== 'pass')
      const reviewActions = issue === undefined ? [] : reviewButtons(draftEntry(issue.id).r).map(key => h('button', {
        key,
        type: 'button',
        className: 'wb-btn',
        'data-primary': key === 'accept' ? true : undefined,
        disabled: state.busy || (key === 'accept' && reviewBlocked),
        title: key === 'accept' && reviewBlocked ? t('criteriaAcceptBlocked') : undefined,
        onClick: () => { void review(key) },
      }, t(gated ? (key === 'accept' ? 'stageRelease' : 'stageReject') : key === 'accept' ? 'accept' : 'reject')))
      if (reviewBlocked) {
        reviewActions.push(h('button', {
          key: 'accept-anyway',
          type: 'button',
          className: 'wb-btn',
          'data-tone': 'muted',
          disabled: state.busy,
          onClick: () => { void review('accept', true) },
        }, t('acceptAnyway')))
      }

      // Verification is the one action that has to be impossible to miss, and it
      // belongs next to the reply box: accept or send back, with the note.
      const reviewCard = issue !== undefined && issue.state === 'awaiting_acceptance'
        ? h('div', { className: 'wb-review' },
          h('div', { className: 'wb-review-head' },
            h(Glyph, { name: 'alert', size: 13 }),
            h('span', null, gated ? t('stageGateTitle').replace('{stage}', gateStage.label) : t('review')),
            h('span', { className: 'wb-review-need' }, t(gated ? 'stageGateNeed' : machine?.kind === 'passed' ? 'machinePassedNeed' : 'reviewNeedsYou'))),
          gated ? h('p', { className: 'wb-review-hint' }, t('stageGateHint'), gateStage.gate === 'reviewer' ? ` ${t('stageGateReviewer')}` : '') : null,
          machine === null ? null : h('div', { className: 'wb-review-hint', 'data-kind': machine.kind },
            h('b', null, t(`machine_${machine.kind}`)), machine.note === '' ? null : ` · ${machine.note}`,
            machine.sessionId === null ? null : h(React.Fragment, null, ' · ', h(SessionRef, { t, shell, sessionId: machine.sessionId }))),
          reviewRows.length === 0
            ? null
            : h('div', { className: 'wb-review-criteria' }, h(CriteriaRows, { t, rows: reviewRows, dense: true })),
          h(Composer, {
            value: draftEntry(issue.id).r,
            tone: 'review',
            persistent: true,
            placeholder: `${t(gated ? 'stageGatePlaceholder' : 'reviewPlaceholder')} · ${t('reviewHintShort')}`,
            onChange: event => setDraft(issue.id, 'r', event.target.value),
            // Writing a note is usually a rejection: Enter sends it back and a
            // separate click is only needed to accept (user request).
            onKeyDown: event => {
              if (event.nativeEvent?.isComposing === true) return
              if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey) return
              if (draftEntry(issue.id).r.trim() === '') return
              event.preventDefault()
              if (!state.busy) void review('reject')
            },
            // Accepting needs no note, so it is the only button by default.
            // Rejection always carries a note, so its button appears with the
            // first character typed (user request: one click to accept, one
            // click to send back once you have explained why).
            actions: reviewActions,
          }))
        : null

      // Comments and wake decisions are one history; splitting them into two
      // panels is what made the old page read like a debug console.
      const activity = activityOf(state.comments, state.decisions)

      // Counts describe the project-scoped list, not the current search: a chip
      // answers "how many requirements are in this state", so typing a query
      // must not rewrite the numbers on the other chips.
      const counts = filterCounts(state.issues, attentionById)
      const statusOptions = [
        ['all', t('filterAll')],
        ['needs_me', t('filterNeedsMe')],
        ['pool', t('filterPool')],
        ['ready', t('filterReady')],
        ['active', t('filterActive')],
        ['review', t('filterReview')],
        ['done', t('filterDone')],
      ]

      return h('div', { className: 'wb-panel', role: 'region', 'aria-label': t('title'), 'data-density': state.density ?? 'comfortable' },
          h(HeadBar, {
            t,
            state,
            onRefresh: () => {
              if ((state.tab ?? 'req') === 'events') openEvents({ reset: true })
              else void refresh(remote, t)
            },
            onRestart: () => { void restartWorkbench(remote, t) },
            onTab: key => {
              panel.set({ tab: key, error: undefined })
              if (key === 'roles') void refresh(remote, t)
              if (key === 'settings') void loadSettings(remote, t, panel.get().settingsWorkspace ?? '')
            },
            onCompose: () => panel.set({
              composing: true,
              newTitle: '',
              newBody: '',
              // The drawer shows its own error line, so start it clean instead of
              // replaying whatever failed before the human opened it.
              error: undefined,
              // Every compose starts from "no explicit agent" so a previous pick
              // cannot silently apply to the next requirement.
              newAssignee: '',
              newCriteria: '',
              // Follow the selected workspace's worktreeMode default.
              newWorktree: undefined,
              // Start from the project the board is filtered to, otherwise the
              // first registered workspace, so the usual case needs no extra click.
              newWorkspace: (state.project ?? '') !== ''
                ? state.project
                : (state.workspaceOptions ?? []).length > 0 ? projectKey(state.workspaceOptions[0]) : '',
            }),
          }),
          (state.tab ?? 'req') !== 'req' ? null : h('div', { className: 'wb-toolbar' },
            h('div', { className: 'wb-search-wrap' },
              h(Glyph, { name: 'search', size: 13 }),
              h('input', {
                ref: searchRef,
                className: 'wb-search',
                type: 'search',
                value: state.query ?? '',
                placeholder: t('searchPlaceholder'),
                'aria-label': t('searchPlaceholder'),
                onChange: event => panel.set({ query: event.target.value }),
              })),
            h('div', { className: 'wb-seg', role: 'group', 'aria-label': t('issues') },
              statusOptions.map(([key, label]) => h('button', {
                key,
                type: 'button',
                className: 'wb-seg-item',
                'data-on': filter === key,
                'aria-pressed': filter === key,
                onClick: () => panel.set({ filter: key }),
              }, label, COUNTED_CHIPS.includes(key)
                ? h('span', { className: 'wb-seg-count' }, String(counts[key]))
                : null))),
            h('div', { className: 'wb-toolbar-end' },
              pinnedProjects.length === 0 ? null : h('div', {
                className: 'wb-recent',
                role: 'group',
                'aria-label': t('recentProjects'),
              },
              pinnedProjects.map(item => h('button', {
                key: item.key,
                type: 'button',
                className: 'wb-recent-item',
                title: `${item.title} · ${item.count}`,
                onClick: () => { void chooseProject(item.key) },
              }, item.title))),
              state.projects.length === 0 ? null : h('div', {
                className: 'wb-project',
                onMouseEnter: () => panel.set({ projectOpen: true }),
                onMouseLeave: () => panel.set({ projectOpen: false }),
                onKeyDown: event => {
                  if (event.key === 'Escape') panel.set({ projectOpen: false })
                },
              },
              h('button', {
                type: 'button',
                className: 'wb-project-trigger',
                'aria-haspopup': 'listbox',
                'aria-expanded': state.projectOpen === true,
                'aria-label': t('project'),
                onClick: () => panel.set({ projectOpen: true }),
              },
              h(Glyph, { name: 'folder', size: 12 }),
              h('span', { className: 'wb-project-name' },
                currentProject === undefined ? t('projectAll') : currentProject.title),
              h('span', { className: 'wb-caret' }, '▾')),
              state.projectOpen !== true ? null : h('div', {
                className: 'wb-project-menu',
              },
              h('div', {
                className: 'wb-project-menu-inner',
                role: 'listbox',
                'aria-label': t('project'),
              },
              [{
                key: '',
                title: t('projectAll'),
                count: state.projects.reduce((sum, item) => sum + (item.count ?? 0), 0),
              }].concat(projectChoices).map(item => h('button', {
                key: item.key === '' ? '@all' : item.key,
                type: 'button',
                role: 'option',
                'aria-selected': (state.project ?? '') === item.key,
                className: 'wb-project-item',
                'data-on': (state.project ?? '') === item.key,
                onClick: () => { void chooseProject(item.key) },
              },
              h('span', { className: 'wb-project-item-name' }, item.title),
              h('span', { className: 'wb-project-count' }, String(item.count)))))),
              h(ViewMenu, {
                t,
                density: state.density,
                onDensity: value => {
                  panel.set({ density: value })
                  persistDensity(panelStorage(), value)
                },
              })))),
          state.notice === undefined ? null : h('div', { className: 'wb-notice' }, state.notice),
          state.error === undefined ? null : h('div', { className: 'wb-error' }, state.error),
          presetFailure === undefined ? null : h('div', { className: 'wb-error' }, `${t('presetFailed')}${presetFailure}`),
          (state.tab ?? 'req') === 'events'
            ? h(EventsBody, {
              t,
              state,
              shell,
              // The chips are the only project filter on this tab; switching one
              // restarts from page one so the counts and the rows always agree.
              onProject: key => {
                panel.set({ eventsProject: key, eventsLoaded: false })
                void loadEvents(remote, t, { reset: true, project: key })
              },
              onLoadMore: () => { void loadEvents(remote, t) },
            })
            : (state.tab ?? 'req') === 'settings'
            ? h(SettingsBody, { t, state, remote })
            : (state.tab ?? 'req') === 'flows'
            ? h(FlowsBody, { t, state, onView: view => panel.set({ flowsView: view }) })
            : (state.tab ?? 'req') === 'roles'
            ? h('div', { className: 'wb-body' },
              h('div', { className: 'wb-list', style: listWidthStyle(state) },
                state.roles.length === 0
                  ? h('div', { className: 'wb-empty' }, t('roleEmpty'))
                  : state.roles.map(role => h('div', {
                    key: role.id,
                    className: 'wb-row',
                    'data-active': role.id === state.roleId,
                    'data-disabled': role.disabled === true,
                    onClick: () => panel.set({
                      roleId: role.id,
                      roleDraft: roleDraftOf(role, state.tools ?? []),
                      roleError: undefined,
                      notice: undefined,
                    }),
                  },
                    h('div', { className: 'wb-row-head' },
                      h(RoleAvatar, {
                        t,
                        role,
                        issues: state.issues,
                        tools: state.tools,
                        size: 24,
                        focusable: true,
                      }),
                      h('div', { className: 'wb-role-line' },
                        h('div', { className: 'wb-row-title wb-role-name' }, role.name ?? role.id),
                        h('div', { className: 'wb-row-meta wb-role-pills' },
                          h('span', { className: 'wb-pill' }, role.id),
                          h('span', { className: 'wb-pill' }, `${t('roleRunning')} ${String((state.issues ?? []).filter(item => item.assignee === role.id && item.state === 'in_progress').length)}/${String(role.load ?? 3)}`),
                          h('span', { className: 'wb-pill' }, (() => {
                            const total = (state.tools ?? []).length
                            const open = selectedTools(role, state.tools ?? []).length
                            return open >= total ? t('roleAllTools') : `${t('roleTools')} ${open}/${total}`
                          })()),
                          h('span', {
                            className: 'wb-pill wb-role-pill-scope',
                            'data-scope': role.scope === 'project' ? 'project' : 'global',
                          }, role.scope === 'project'
                            ? `${t('roleProject')} · ${projectTitle(t, role)}`
                            : t('roleGlobal')),
                          role.disabled === true ? h('span', { className: 'wb-pill wb-role-pill-off' }, t('roleDisabledOn')) : null))))),
                  h('div', { className: 'wb-role-listfoot' },
                    h('button', {
                      type: 'button',
                      className: 'wb-btn wb-role-new',
                      disabled: state.busy === true,
                      onClick: () => panel.set({
                        roleId: '',
                        roleDraft: newRoleDraft(state.roles ?? [], state.tools ?? []),
                        roleError: undefined,
                        notice: undefined,
                      }),
                    }, `＋ ${t('roleNew')}`))),
              h(SplitHandle, { t }),
              h('div', { className: 'wb-detail' }, h(RoleBody, { key: state.roleId ?? '', t, state, remote })))
            : state.issues.length === 0
            ? h('div', { className: 'wb-body wb-body-empty' },
              h(EmptyCard, { t, copied: state.copied === true, onCopy: () => { void copyPrompt() } }))
            : h('div', { className: 'wb-body' },
              h('div', { className: 'wb-list', style: listWidthStyle(state) },
                visible.length === 0
                  ? h('div', { className: 'wb-empty' }, t('noMatch'))
                  : visible.map(item => h(IssueRow, {
                    key: item.id,
                    t,
                    issue: item,
                    roles: state.roles,
                    issues: state.issues,
                    tools: state.tools,
                    active: item.id === state.issueId,
                    attention: attentionById.get(item.id),
                    pending: pendingDecision(state.pending ?? {}, item),
                    onOpen: () => { void openIssue(remote, t, item.id) },
                    onAssign: (issueId, roleId) => { void assignFromRow(remote, t, issueId, roleId) },
                    // The top project select already scopes the list, so repeating
                    // the project on every row is noise there (user request).
                    hideProject: !showsProjectLabel(state),
                    quick: quickOf(item),
                    onQuick,
                  }))),
              h(SplitHandle, { t }),
              h('div', { className: 'wb-detail' },
                issue === undefined
                  ? h('div', { className: 'wb-pick' },
                    h(Glyph, { name: 'branch', size: 18 }),
                    h('span', null, t('pickIssue')))
                  : h(React.Fragment, null,
                    h('div', { className: 'wb-detail-head' },
                      h('div', { className: 'wb-title-row' },
                        h(IssueIdChip, { t, id: issue.id }),
                        h('div', { className: 'wb-title' }, issue.title),
                        h('div', { className: 'wb-title-side' },
                          issue.workspaceTitle === null || issue.workspaceTitle === undefined
                            ? null
                            : h(React.Fragment, null,
                              h('span', { className: 'wb-detail-project', title: issue.workspacePath ?? '' }, projectTitle(t, issue)),
                              h('span', { className: 'wb-detail-sep', 'aria-hidden': true }, '·')),
                          h('span', null, relTime(issue.createdAt)))),
                      h('div', { className: 'wb-detail-meta' },
                        h('span', { className: 'wb-pill', 'data-tone': stateTone(issue.state), 'data-dot': true },
                          stateLabel(t, issue.state)),
                        h('span', { className: 'wb-pill wb-owner', title: t('assignee') },
                          issue.assignee === null || issue.assignee === undefined
                            ? null
                            : h(RoleAvatar, {
                              t,
                              role: ownerRole ?? { id: issue.assignee, name: ownerName, avatar: '' },
                              issues: state.issues,
                              tools: state.tools,
                              size: 16,
                            }),
                          h('span', { className: 'wb-owner-name' }, ownerName)),
                        issue.leadSessionId === undefined || issue.leadSessionId === null
                          ? issue.mainSessionId === undefined || issue.mainSessionId === null
                            ? h('span', { className: 'wb-pill' }, t('unbound'))
                            : h('span', { className: 'wb-pill' },
                              t('bound'), ' ',
                              h(SessionRef, { t, shell, sessionId: issue.mainSessionId }))
                          : h('span', {
                            className: 'wb-pill',
                            'data-tone': workerStatus === 'running' ? 'success' : workerStatus === 'idle' ? 'warn' : 'muted',
                            'data-dot': true,
                          }, `${workerStatus === 'running'
                            ? t('sessionLive')
                            : workerStatus === 'idle' ? t('sessionIdle') : t('sessionEnded')} `,
                          h(SessionRef, { t, shell, sessionId: issue.leadSessionId })),
                        h(DetailMore, { key: issue.id, t },
                          unavailableSessionOrigin(t, issue, workerStatus) === null
                            ? null
                            : h('span', { className: 'wb-pill' }, unavailableSessionOrigin(t, issue, workerStatus)),
                          h('span', {
                            className: 'wb-pill',
                            title: t('wakesHint').replace('{count}', String(issue.wakeCount)),
                          }, h(Glyph, { name: 'bolt', size: 11 }), `${t('wakes')} ${issue.wakeCount}`),
                          issue.phase === null || issue.phase === undefined
                            ? null
                            : h('span', { className: 'wb-pill' }, t(`phase_${issue.phase}`)),
                          h(LoopPills, {
                            t,
                            issue,
                            onCopy: async path => panel.set({ notice: (await copyText(path)) ? t('worktreeCopied') : t('failed') }),
                          }),
                          issue.labels.map(label => h('span', { key: label, className: 'wb-tag' }, `#${label}`)),
                          assignControl,
                          canClose
                            ? h('button', {
                              type: 'button',
                              className: 'wb-btn',
                              'data-tone': 'muted',
                              style: { marginLeft: 'auto' },
                              onClick: () => { void closeRequirement() },
                            }, t('closeAction'))
                            : null))),
                    h(DetailScroll, { t, issueId: issue.id },
                      h(IssueBody, {
                        key: issue.id,
                        t,
                        issue,
                        canEdit: issue.state !== 'closed' && !state.busy,
                        onSave: text => saveBody(text),
                      }),
                      (Array.isArray(issue.criteria) && issue.criteria.length > 0)
                        || issue.state === 'in_progress' || issue.state === 'pool' || issue.state === 'ready'
                        ? h(CriteriaSection, {
                          key: issue.id,
                          t,
                          issue,
                          canEdit: issue.state !== 'awaiting_acceptance' && issue.state !== 'closed' && !state.busy,
                          frozen: issue.state === 'awaiting_acceptance',
                          onSave: text => saveCriteria(text),
                        })
                        : null,
                      h(StageSection, { t, issue }),
                      h(ProgressSection, { key: `p:${issue.id}`, t, issue, shell }),
                      typeof issue.acceptedNote !== 'string' || issue.acceptedNote === '' ? null : h('div', { className: 'wb-callout' }, h(Glyph, { name: 'check', size: 14 }), h('span', null, h('b', null, t('acceptNote')), ' ', issue.acceptedNote)),
                      h(LinksSection, { t, issue }),
                      h(WorktreeMergeSection, {
                        key: `wt:${issue.id}`,
                        t,
                        issue,
                        status: state.worktreeStatusFor === issue.id ? state.worktreeStatus : undefined,
                        loading: state.worktreeStatusFor === issue.id && state.worktreeStatusLoading === true,
                        error: state.worktreeStatusFor === issue.id ? state.worktreeStatusError : undefined,
                        unsupported: state.worktreeUnsupported === true,
                        busy: state.busy === true || state.worktreeBusy === true,
                        onAction: action => { void runWorktreeAction(action) },
                        onRefresh: () => { void refreshWorktreeStatus() },
                      }),
                      blockedCallout,
                      decisionCallout,
                      heldCallout,
                      queueCallout,
                      h('h3', { className: 'wb-section-title' },
                        h(Glyph, { name: 'comment', size: 12 }),
                        t('activity'),
                        h('span', { className: 'wb-devtag' }, String(activity.length))),
                      activity.length === 0
                        ? h('p', { className: 'wb-hint' }, t('noActivity'))
                        : h('div', { className: 'wb-timeline' },
                          groupActivity(activity).map(item => item.kind === 'comment'
                            ? h(CommentRow, { key: item.key, t, comment: item.comment, state, shell })
                            : item.kind === 'group'
                            ? h('details', { key: item.key, className: 'wb-event wb-event-group' },
                              h('summary', { className: 'wb-event-summary' },
                                h('span', { className: 'wb-event-icon' }, h(Glyph, { name: 'bolt', size: 12 })),
                                h('span', null, t('autoWakes').replace('{count}', String(item.items.length))),
                                h('span', { className: 'wb-devtag' }, '#' + item.items[0].decision.seq + '–#' + item.items[item.items.length - 1].decision.seq)),
                              item.items.map(sub => h(DecisionRow, { key: sub.key, t, decision: sub.decision, shell })))
                            : h(DecisionRow, { key: item.key, t, decision: item.decision, shell })))),
                    h('div', { className: 'wb-detail-foot' },
                      reviewCard,
                      // One input at a time: while the requirement waits for a
                      // verdict the review card (note + 打回 / 通过验收) is the only
                      // box. Two composers stacked looked like the same thing twice
                      // (user request 2026-11-21 18:17). The comment draft is kept,
                      // so it reappears once the verdict lands.
                      showsCommentBox(issue) ? h(Composer, {
                        value: draftEntry(issue.id).c,
                        placeholder: `${t('commentPlaceholder')} · ${t('composerShortcut')}`,
                        onChange: event => setDraft(issue.id, 'c', event.target.value),
                        onKeyDown: event => {
                          if (event.nativeEvent?.isComposing === true) return
                          if (event.key !== 'Enter' || event.shiftKey) return
                          if (draftEntry(issue.id).c.trim() === '') return
                          event.preventDefault()
                          void sendComment()
                        },
                        actions: [
                          h('button', {
                            key: 'send',
                            type: 'button',
                            className: 'wb-btn',
                            'data-primary': true,
                            disabled: state.busy || draftEntry(issue.id).c.trim() === '',
                            onClick: () => { void sendComment() },
                          }, t('sendShort')),
                        ],
                      }) : null)))),
          state.composing ? h(ComposeCard, { t, state, remote, panel }) : null)
    }

    // ---- settings tab -------------------------------------------------------

    /**
     * Form order, then [label, help, checkbox text] per field; the host sends
     * scope, kind, limits and enum options. A field must ship with its help line.
     */
    const SETTINGS_TEXT = Object.freeze({
      autoAssignRole: ['settingsAutoAssign', 'settingsHelpAutoAssign'],
      agentLoadDefault: ['settingsAgentLoad', 'settingsHelpAgentLoad'],
      wakePreset: ['settingsWakePreset', 'settingsHelpWakePreset'],
      reliveLimit: ['settingsReliveLimit', 'settingsHelpReliveLimit'],
      reliveCooldownMs: ['settingsReliveCooldown', 'settingsHelpReliveCooldown'],
      perIssueWakeBudget: ['settingsWakeBudget', 'settingsHelpWakeBudget'],
      worktreeMode: ['settingsWorktree', 'settingsHelpWorktree'],
      autoReviewer: ['settingsAutoReviewer', 'settingsHelpAutoReviewer'], mrReviewer: ['settingsMrReviewer', 'settingsHelpMrReviewer'], mrWatch: ['settingsMrWatch', 'settingsHelpMrWatch'],
      humanFinalAcceptance: ['settingsHumanFinal', 'settingsHelpHumanFinal', 'settingsHumanFinalOn'],
      reviewerDifferentModel: ['settingsReviewerModel', 'settingsHelpReviewerModel', 'settingsReviewerModelOn'],
      requireCiPass: ['settingsRequireCi', 'settingsHelpRequireCi', 'settingsRequireCiOn'],
      maxDepth: ['settingsMaxDepth', 'settingsHelpMaxDepth'],
      maxConcurrentWakes: ['settingsMaxWakes', 'settingsHelpMaxWakes'],
      reliveSweepMs: ['settingsSweep', 'settingsHelpSweep'],
      devMode: ['settingsDevMode', 'settingsHelpDevMode', 'settingsDevModeOn'],
    })
    const SETTINGS_FORM_KEYS = Object.freeze(Object.keys(SETTINGS_TEXT))

    /** Which control a settings field gets; every closed list is a native `<select>`. */
    function settingsControlKind(field) {
      if (field?.key === 'autoAssignRole') return 'role'
      if (field?.key === 'wakePreset') return 'preset'
      if (field?.key === 'autoReviewer' || field?.key === 'mrReviewer') return 'reviewer'
      if (field?.kind === 'enum') return Array.isArray(field.options) && field.options.length > 0 ? 'enum' : 'text'
      return field?.kind === 'bool' ? 'check' : field?.kind === 'int' ? 'number' : 'text'
    }

    /**
     * Form state for one layer: a project edits its own values on top of the
     * global ones, so untouched fields show what actually applies there.
     */
    function settingsFormValues(global, project, layer) {
      const merged = { ...(global ?? {}), ...(layer === 'project' ? project ?? {} : {}) }
      const values = {}
      for (const key of SETTINGS_FORM_KEYS) {
        if (merged[key] !== undefined && merged[key] !== null) values[key] = String(merged[key])
      }
      return values
    }

    /** Workspace rows can carry an id or only a path; the path is the stable key. */
    function settingsWorkspaceKey(item) {
      if (item === null || item === undefined) return ''
      return typeof item.path === 'string' && item.path !== '' ? item.path : (item.id ?? '')
    }

    /**
     * One project field counts as custom when the file holds it and the form
     * still differs from the global value. Typing the global value back has the
     * same effect as resetting, because saving drops equal values.
     */
    function settingsOverridden(global, project, key, draft) {
      const values = project?.values ?? {}
      if (!Object.prototype.hasOwnProperty.call(values, key)) return false
      const text = value => (value === undefined || value === null ? '' : String(value))
      return text(draft?.[key]) !== text(global?.[key])
    }

    /**
     * Per-project stage pipeline editor (settings tab, project layer only).
     * Structured stage cards edit a local draft; Save builds the exact
     * `.baton/stages.json` body and the host validates it with parseStagesFile.
     * A file that fails to parse drops to a raw textarea until the repair saves.
     */
    function StageEditor({ t, state, remote }) {
      const workspace = state.settingsWorkspace ?? ''
      const loaded = workspace !== '' && state.stagesWorkspace === workspace
      const busy = state.stagesBusy === true || state.settingsBusy === true
      const head = h('div', { className: 'wb-card-title' }, t('stagesTitle'))
      const reload = () => { void loadStages(remote, t, workspace) }
      const save = () => { void saveStages(remote, t) }
      const failure = state.stagesError === undefined ? null : h('div', { className: 'wb-error' }, state.stagesError)
      if (!loaded) {
        return h('div', { className: 'wb-card wb-stages-editor' }, head,
          state.stagesError === undefined
            ? h('p', { className: 'wb-hint' }, state.stagesBusy === true ? t('settingsLoading') : t('stagesLoadFirst'))
            : failure)
      }
      const data = state.stages
      if (data === undefined || data === null) {
        return h('div', { className: 'wb-card wb-stages-editor' }, head,
          h('p', { className: 'wb-hint' }, busy ? t('settingsLoading') : t('stagesLoadFirst')),
          failure,
          h('div', { className: 'wb-actions' },
            h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: busy, onClick: reload }, t('stagesReload'))))
      }
      const callout = typeof data.error === 'string' && data.error !== ''
        ? h('div', { className: 'wb-callout', 'data-tone': 'warn' }, h(Glyph, { name: 'alert', size: 14 }), h('span', null, `${t('stagesFileInvalid')}: ${data.error}`))
        : null
      const file = h('p', { className: 'wb-hint' }, `${t('stagesFile')} ${data.file ?? '.baton/stages.json'}`)
      const actions = h('div', { className: 'wb-actions' },
        h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: busy, onClick: reload }, t('stagesReload')),
        h('button', { type: 'button', className: 'wb-btn', 'data-primary': true, disabled: busy, onClick: save }, t('stagesSave')))

      if (state.stagesRaw === true || (typeof data.error === 'string' && data.error !== '')) {
        return h('div', { className: 'wb-card wb-stages-editor' }, head, file,
          h('p', { className: 'wb-hint' }, t('stagesEditorHint')),
          h('p', { className: 'wb-hint' }, t('stagesRawHint')),
          callout,
          h('textarea', {
            className: 'wb-stages-json',
            rows: 16,
            spellCheck: false,
            value: state.stagesText ?? '',
            'aria-label': t('stagesTitle'),
            onChange: event => panel.set({ stagesText: event.target.value, stagesError: undefined }),
          }),
          actions, failure)
      }

      const draft = state.stagesDraft?.stages ?? []
      const roles = Array.isArray(state.settings?.roles) ? state.settings.roles : []
      const patch = stages => panel.set({ stagesDraft: { stages }, stagesError: undefined })
      const update = (index, key, value) => patch(draft.map((stage, n) => (n === index ? { ...stage, [key]: value } : stage)))
      const updateCriterion = (index, n, key, value) => update(index, 'criteria', draft[index].criteria.map((item, i) => (i === n ? { ...item, [key]: value } : item)))
      const moveStage = (index, delta) => {
        const target = index + delta
        if (target < 0 || target >= draft.length) return
        const next = draft.slice()
        const [item] = next.splice(index, 1)
        next.splice(target, 0, item)
        patch(next)
      }
      const roleOptions = (current, emptyLabel) => [
        h('option', { key: '@empty', value: '' }, emptyLabel),
        ...roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))),
        ...(current !== '' && !roles.some(role => role.id === current)
          ? [h('option', { key: current, value: current }, `${current} (${t('stagesMissingBot')})`)]
          : []),
      ]
      const stageCard = (stage, index) => {
        const updateCriteria = criteria => update(index, 'criteria', criteria)
        const missingBot = stage.bot !== '' && !roles.some(role => role.id === stage.bot)
        const missingReviewer = stage.gate === 'reviewer' && stage.reviewer !== '' && !roles.some(role => role.id === stage.reviewer)
        return h('div', { className: 'wb-stage-card', key: `stage-${index}` },
          h('div', { className: 'wb-stage-card-head' },
            h('b', null, `${index + 1}. ${stage.label.trim() === '' ? t('stagesStage') : stage.label.trim()}`),
            h('div', { className: 'wb-actions' },
              h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: index === 0, title: t('stagesMoveUp'), 'aria-label': t('stagesMoveUp'), onClick: () => moveStage(index, -1) }, '↑'),
              h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: index === draft.length - 1, title: t('stagesMoveDown'), 'aria-label': t('stagesMoveDown'), onClick: () => moveStage(index, 1) }, '↓'),
              h('button', { type: 'button', className: 'wb-btn', 'data-tone': 'muted', onClick: () => patch(draft.filter((_, n) => n !== index)) }, t('stagesRemove')))),
          h('div', { className: 'wb-grid' },
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesId')),
              h('input', { type: 'text', value: stage.id, placeholder: 'dev', spellCheck: false, onChange: event => update(index, 'id', event.target.value) })),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesLabel')),
              h('input', { type: 'text', value: stage.label, onChange: event => update(index, 'label', event.target.value) })),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesBot')),
              h('select', { value: stage.bot, onChange: event => update(index, 'bot', event.target.value) }, roleOptions(stage.bot, t('stagesBotInherit')))),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesGate')),
              h('select', { value: stage.gate, onChange: event => update(index, 'gate', event.target.value) },
                h('option', { value: 'none' }, t('stagesGateNone')),
                h('option', { value: 'reviewer' }, t('stagesGateReviewer')),
                h('option', { value: 'human' }, t('stagesGateHuman')))),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesReviewer')),
              h('select', { value: stage.reviewer, onChange: event => update(index, 'reviewer', event.target.value) }, roleOptions(stage.reviewer, t('stagesReviewerInherit')))),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesMaxRounds')),
              h('input', { type: 'number', min: 1, max: 50, step: 1, value: stage.maxRounds, placeholder: '∞', onChange: event => update(index, 'maxRounds', event.target.value) })),
            h('label', { className: 'wb-field' },
              h('span', null, t('stagesTimeoutMs')),
              h('input', { type: 'number', min: 1000, max: 2592000000, step: 1000, value: stage.timeoutMs, placeholder: '∞', onChange: event => update(index, 'timeoutMs', event.target.value) }))),
          missingBot || missingReviewer
            ? h('p', { className: 'wb-hint wb-stage-warn' }, t('stagesMissingBotHelp'))
            : null,
          h('div', { className: 'wb-stage-criteria' },
            h('span', { className: 'wb-field-name' }, t('stagesCriteria')),
            stage.criteria.map((criterion, n) => h('div', { className: 'wb-stage-criterion', key: `criterion-${n}` },
              h('input', {
                type: 'text', value: criterion.text, placeholder: t('stagesCriterionText'), 'aria-label': t('stagesCriterionText'),
                onChange: event => updateCriterion(index, n, 'text', event.target.value),
              }),
              h('input', {
                type: 'text', value: criterion.command, placeholder: t('stagesCriterionCommand'), 'aria-label': t('stagesCriterionCommand'),
                onChange: event => updateCriterion(index, n, 'command', event.target.value),
              }),
              h('button', {
                type: 'button', className: 'wb-btn', 'data-tone': 'muted', title: t('stagesRemoveCriterion'), 'aria-label': t('stagesRemoveCriterion'),
                onClick: () => updateCriteria(stage.criteria.filter((_, i) => i !== n)),
              }, '×'))),
            h('button', {
              type: 'button', className: 'wb-btn', 'data-tone': 'muted',
              onClick: () => updateCriteria([...stage.criteria, { text: '', command: '' }]),
            }, t('stagesAddCriterion'))))
      }

      return h('div', { className: 'wb-card wb-stages-editor' }, head, file,
        h('p', { className: 'wb-hint' }, t('stagesEditorHint')),
        draft.length === 0
          ? h('p', { className: 'wb-hint' }, t('stagesEmptyHint'))
          : draft.map(stageCard),
        h('div', { className: 'wb-actions' },
          h('button', {
            type: 'button', className: 'wb-btn', 'data-tone': 'muted', disabled: busy || draft.length >= 12, onClick: () => patch([...draft, {
              id: '', label: '', bot: '', reviewer: '', gate: 'none', maxRounds: '', timeoutMs: '', criteria: [],
            }]),
          }, t('stagesAdd'))),
        actions, failure)
    }

    /**
     * Settings tab. The scope is a flat row of tabs: "Global" first, then one
     * tab per workspace. The global layer lives in this instance's store; the
     * project layer lives in `<workspace>/.agents/baton-loop.json` and records
     * only what differs from the global layer.
     */
    function SettingsBody(props) {
      const t = props.t
      const state = props.state
      const remote = props.remote
      const data = state.settings

      // Restored tab: the payload is not cached, so read it on first paint.
      React.useEffect(() => {
        if (state.settings === undefined) void loadSettings(remote, t, state.settingsWorkspace ?? '')
      }, [])

      if (data === null || data === undefined || typeof data !== 'object') {
        return h('div', { className: 'wb-settings' },
          h('div', { className: 'wb-pick' },
            h(Glyph, { name: 'clock', size: 18 }),
            h('span', null, state.settingsBusy === true ? t('settingsLoading') : t('settingsEmpty'))))
      }

      const workspace = state.settingsWorkspace ?? ''
      const layer = workspace === '' ? 'global' : 'project'
      const draft = state.settingsDraft ?? settingsFormValues(data.global, data.project?.values, layer)
      const project = data.project ?? null
      const workspaces = Array.isArray(data.workspaces) ? data.workspaces : []
      const roles = Array.isArray(data.roles) ? data.roles : []
      const presets = (Array.isArray(data.presets) ? data.presets : [])
        .filter(preset => preset !== null && preset !== undefined && typeof preset.id === 'string')
      const fields = (Array.isArray(data.fields) ? data.fields : [])
        .filter(field => (layer === 'project' ? field.scope === 'both' : true))
      const globalText = key => {
        const value = data.global === undefined || data.global === null ? undefined : data.global[key]
        return value === undefined || value === null ? '' : String(value)
      }
      const label = field => t(SETTINGS_TEXT[field.key]?.[0] ?? field.key)
      const setDraft = (key, value) => panel.set({
        settingsDraft: { ...draft, [key]: value },
        settingsError: undefined,
      })
      const overridden = key => layer === 'project' && settingsOverridden(data.global, project, key, draft)

      const scopes = [{ key: '', label: t('settingsGlobal') }]
      const seen = new Set([''])
      for (const item of workspaces) {
        const key = settingsWorkspaceKey(item)
        if (key === '' || seen.has(key)) continue
        seen.add(key)
        scopes.push({ key, label: item.title ?? key })
      }

      const presetControl = () => {
        const value = draft.wakePreset ?? ''
        if (presets.length === 0) {
          return h('input', {
            type: 'text',
            value,
            onChange: event => setDraft('wakePreset', event.target.value),
          })
        }
        const options = presets.slice()
        if (value !== '' && !options.some(preset => preset.id === value)) {
          options.push({ id: value, name: value, missing: true })
        }
        // A native single-choice dropdown: the presets are a closed list and the
        // user asked for a select box rather than radio buttons.
        return h('select', {
          value,
          onChange: event => setDraft('wakePreset', event.target.value),
        }, options.map(preset => h('option', {
          key: preset.id,
          value: preset.id,
          title: preset.missing === true ? t('settingsPresetMissing') : (preset.description ?? ''),
        }, preset.missing === true ? `${preset.name} (${t('settingsPresetMissing')})` : (preset.name ?? preset.id))))
      }

      const control = field => {
        const value = draft[field.key] ?? ''
        const kind = settingsControlKind(field)
        const select = (current, options, map = next => next) => h('select', { value: current, onChange: event => setDraft(field.key, map(event.target.value)) }, options)
        if (kind === 'preset') return presetControl()
        // Reviewer: "off" is written as `none` (empty would only mean "inherit");
        // a stored id that is no longer a bot stays visible as its own option.
        if (kind === 'reviewer') {
          const current = value === '' ? 'none' : value
          return select(current, [h('option', { key: '@off', value: 'none' }, t('settingsReviewerOff'))]
            .concat(roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))
            .concat(current === 'none' || roles.some(role => role.id === current) ? [] : [h('option', { key: current, value: current }, `${current} (${t('settingsPresetMissing')})`)]),
            // Off while the global layer is already off keeps the inherited value, so no override is written.
            next => (next === 'none' && ['', 'none'].includes(globalText(field.key)) ? globalText(field.key) : next))
        }
        if (kind === 'enum') return select(value, field.options.map(option => h('option', { key: option, value: option }, tokenLabel(t, `settingsOption_${field.key}_`, option))))
        if (kind === 'role') {
          return select(value, [h('option', { key: '@auto', value: 'auto' }, t('settingsAuto')), h('option', { key: '@none', value: 'none' }, t('settingsNone'))]
            .concat(roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role)))))
        }
        if (kind === 'check') {
          return h('label', { className: 'wb-check' },
            h('input', {
              type: 'checkbox',
              checked: value === true || value === 'true',
              onChange: event => setDraft(field.key, event.target.checked),
            }),
            h('span', null, t(SETTINGS_TEXT[field.key]?.[2] ?? 'settingsEnabled')))
        }
        if (kind === 'number') {
          return h('input', {
            type: 'number',
            value,
            min: field.min ?? undefined,
            max: field.max ?? undefined,
            step: 1,
            onChange: event => setDraft(field.key, event.target.value),
          })
        }
        return h('input', { type: 'text', value, onChange: event => setDraft(field.key, event.target.value) })
      }

      const renderField = field => {
        const custom = overridden(field.key)
        const help = SETTINGS_TEXT[field.key]?.[1]
        return h('div', { className: 'wb-field', key: field.key },
          h('div', { className: 'wb-field-head' },
            h('span', { className: 'wb-field-name' }, label(field)),
            custom ? h('span', { className: 'wb-pill wb-settings-custom' }, t('settingsCustom')) : null,
            custom
              ? h('button', {
                type: 'button',
                className: 'wb-reset',
                title: t('settingsResetHint'),
                'aria-label': t('settingsResetHint'),
                onClick: () => setDraft(field.key, globalText(field.key)),
              }, '\u21ba')
              : null),
          control(field),
          help === undefined ? null : h('p', { className: 'wb-field-help' }, t(help)))
      }

      return h('div', { className: 'wb-settings' },
        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-card-title' }, t('settingsTitle')),
          h('p', { className: 'wb-hint' }, t('settingsIntro')),
          h('div', { className: 'wb-seg wb-settings-scope' }, scopes.map(scope => h('button', {
            key: scope.key === '' ? '@global' : scope.key,
            type: 'button',
            className: 'wb-seg-item',
            'data-on': workspace === scope.key,
            onClick: () => {
              if (workspace !== scope.key) void loadSettings(remote, t, scope.key)
            },
          }, scope.label))),
          workspaces.length === 0 ? h('p', { className: 'wb-hint' }, t('settingsNoProjects')) : null,
          layer === 'global'
            ? h('p', { className: 'wb-hint' }, t('settingsGlobalHint'))
            : h(React.Fragment, null,
              project === null || project.error === null || project.error === undefined
                ? null
                : h('div', { className: 'wb-error' }, `${t('settingsReadError')}: ${project.error}`),
              h('p', { className: 'wb-hint' }, `${t('settingsFile')} ${project?.file ?? ''}`),
              h('p', { className: 'wb-hint' }, t('settingsInheritHint')))),
        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-card-title' },
            layer === 'global' ? t('settingsGlobal') : (project?.title ?? t('settingsProject'))),
          fields.length === 0
            ? h('p', { className: 'wb-hint' }, t('settingsEmpty'))
            : h('div', { className: 'wb-grid' }, fields.map(renderField)),
          h('div', { className: 'wb-actions' },
            h('button', {
              type: 'button',
              className: 'wb-btn',
              'data-tone': 'muted',
              disabled: state.settingsBusy === true,
              onClick: () => { void loadSettings(remote, t, workspace) },
            }, t('settingsReload')),
            h('button', {
              type: 'button',
              className: 'wb-btn',
              'data-primary': true,
              disabled: state.settingsBusy === true || (layer === 'project' && workspace === ''),
              onClick: () => { void saveSettings(remote, t) },
            }, t('settingsSave'))),
          state.settingsError === undefined ? null : h('div', { className: 'wb-error' }, state.settingsError)),
        layer === 'project' && workspace !== '' ? h(StageEditor, { t, state, remote }) : null,
        state.settingsBusy === true ? h('p', { className: 'wb-hint' }, t('settingsLoading')) : null)
    }

    function RoleBody(props) {
      const { t, state, remote } = props
      const empty = newRoleDraft(state.roles ?? [], state.tools ?? [])
      const draft = state.roleDraft ?? empty
      // A multi-field update (scope + workspace) must spread the same draft once;
      // two `set` calls would both spread the stale closure and lose the first.
      const change = patch => panel.set({ roleDraft: { ...draft, ...patch }, roleError: undefined })
      const set = (key, value) => change({ [key]: value })
      const isNewBot = textOf(draft.originalPolicy?.id) === ''
      // Only registered workspaces: a legacy issue bucket (id null) is not a
      // project the host reloads bots for, so a bot saved there would vanish
      // from the list. Project robots belong to real workspaces.
      const workspaceOptions = (Array.isArray(state.workspaceOptions) ? state.workspaceOptions : [])
        .filter(workspace => typeof workspace.id === 'string' && workspace.id !== '')
      const roleForDraft = (state.roles ?? []).find(role => role.id === textOf(draft.id))
      // The picker is a small fixed popover, not a field: anchored under the
      // avatar button, dismissed by Escape or a click on the transparent backdrop.
      const [picker, setPicker] = React.useState(null)
      const [toolQuery, setToolQuery] = React.useState('')
      React.useEffect(() => {
        if (picker === null) return undefined
        const onKey = event => {
          if (event.key === 'Escape') setPicker(null)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [picker])
      const pickAvatar = glyph => {
        set('avatar', glyph)
        setPicker(null)
      }
      const openPicker = event => {
        if (picker !== null) {
          setPicker(null)
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        const width = 302
        const height = 330
        const below = rect.bottom + 8
        setPicker({
          width,
          left: Math.max(8, Math.min(rect.left - 8, window.innerWidth - width - 8)),
          // Flip above the button when the grid would fall off the bottom.
          top: below + height > window.innerHeight ? Math.max(8, rect.top - height - 8) : below,
        })
      }
      const save = async () => {
        panel.set({ busy: true, roleError: undefined })
        try {
          const names = Array.isArray(state.tools) ? state.tools : []
          const scope = draft.scope === 'project' ? 'project' : 'global'
          const workspace = textOf(draft.workspace)
          if (scope === 'project' && workspace === '') {
            panel.set({ busy: false, roleError: t('roleWorkspaceRequired') })
            return
          }
          const policy = roleSavePolicy(draft, names, state.roles ?? [])
          if (policy.error) {
            panel.set({ busy: false, roleError: t(policy.error) })
            return
          }
          const { allow, deny } = policy
          const args = [
            draft.id.trim(), draft.name.trim(), draft.prompt,
            allow.join(','), deny.join(','), (draft.model ?? '').trim(),
            Number(draft.load) >= 1 ? Math.floor(Number(draft.load)) : 0,
            (draft.avatar ?? '').trim(),
            draft.mcp === null || draft.mcp === undefined ? '' : JSON.stringify(draft.mcp),
            draft.skills === null || draft.skills === undefined ? '' : JSON.stringify(draft.skills),
            draft.disabled === true, scope, workspace,
          ]
          let result
          try {
            result = await botRpc(remote, 'botSave', 'roleSave', ...args)
          } catch (error) {
            // A hot-swapped client can meet an older host. Descriptors grew in
            // two steps (mcp/skills, then disabled/scope/workspace); if the user
            // did not choose anything the old call cannot carry, fall back to
            // the ten- then eight-argument call. Otherwise say what is needed.
            const scopeStale = staleScopeSignature(error)
            if (!scopeStale && !staleAccessSignature(error)) throw error
            // An eight-argument host rejects first on mcp/skills, so check the
            // newer fields regardless of which descriptor mismatch was reported.
            if (roleScopeChanged(draft)) {
              panel.set({ busy: false, roleError: t('roleScopeNeedsRestart') })
              return
            }
            if (!scopeStale && roleAccessChanged(draft)) {
              panel.set({ busy: false, roleError: t('roleAccessNeedsRestart') })
              return
            }
            try {
              result = await botRpc(remote, 'botSave', 'roleSave', ...(scopeStale ? args.slice(0, 10) : args.slice(0, 8)))
            } catch (inner) {
              if (!staleAccessSignature(inner)) throw inner
              if (roleAccessChanged(draft)) {
                panel.set({ busy: false, roleError: t('roleAccessNeedsRestart') })
                return
              }
              result = await botRpc(remote, 'botSave', 'roleSave', ...args.slice(0, 8))
            }
          }
          const saved = result.bot ?? result.role
          if (panel.get().roleDraft === draft) {
            panel.set({ roleDraft: rebaseSavedRoleDraft(draft, saved, names) })
          }
          await refresh(remote, t)
          panel.set({ busy: false, roleId: draft.id.trim(), notice: t('roleSaved').replace('{name}', draft.name.trim() || draft.id.trim()) })
        } catch (error) {
          panel.set({ busy: false, roleError: `${t('failed')}: ${messageOf(error)}` })
        }
      }
      const remove = () => removeRoleDraft(remote, t, draft)

      // Tool policy: the picker is driven by the host's live registry, so a
      // ticked name is always one `tools.restrict()` accepts. Everything is
      // ticked by default — a role that does not restrict anything is the norm,
      // and "untick what it must not do" is one gesture instead of an allow/deny
      // mode switch the user found confusing.
      const names = policyTools(state.tools)
      const ticked = new Set(Array.isArray(draft.allow) ? draft.allow : [])
      const shownTools = filterToolNames(names, toolQuery)
      const shownToolSet = new Set(shownTools)
      const visibleGroups = toolGroups(names)
        .map(group => ({ ...group, shownTools: group.tools.filter(name => shownToolSet.has(name)) }))
        .filter(group => group.shownTools.length > 0)
      const changeTools = selected => panel.set({ roleDraft: changeRoleTools(draft, selected, names), roleError: undefined })
      const toggleTool = name => {
        const next = new Set(ticked)
        if (next.has(name)) next.delete(name)
        else next.add(name)
        changeTools(names.filter(item => next.has(item)))
      }
      // One button per group: when the whole group is ticked it clears the
      // group, otherwise it ticks every tool in it. Other groups are untouched.
      const toggleToolGroup = group => {
        const allOn = group.tools.every(name => ticked.has(name))
        const next = new Set(ticked)
        for (const name of group.tools) {
          if (allOn) next.delete(name)
          else next.add(name)
        }
        changeTools(names.filter(item => next.has(item)))
      }

      // MCP/skills: null = every item, an array is a whitelist. Same tick-grid
      // gesture as tools, but without the allow/deny mode split.
      const mcpCatalog = Array.isArray(state.mcpServers) ? state.mcpServers : []
      const skillCatalog = Array.isArray(state.skills)
        ? state.skills.map(skill => skill?.name).filter(name => typeof name === 'string' && name !== '')
        : []
      const skillDescriptions = new Map((Array.isArray(state.skills) ? state.skills : [])
        .filter(skill => typeof skill?.name === 'string')
        .map(skill => [skill.name, typeof skill.description === 'string' ? skill.description : '']))
      const mcpTicked = new Set(selectedAccess(draft.mcp, mcpCatalog))
      const skillTicked = new Set(selectedAccess(draft.skills, skillCatalog))
      const accessCard = ({ field, catalog, ticked: on, title, hint, empty, descriptions }) => h('div', { className: 'wb-card' },
        h('div', { className: 'wb-role-sec-head' },
          h('div', { className: 'wb-role-sec-title' },
            h('div', { className: 'wb-card-title' }, t(title)),
            h('span', { className: 'wb-role-count' }, on.size === 0 ? t('roleToolsNone') : String(on.size))),
          h('div', { className: 'wb-role-toolbar' },
            h('button', {
              type: 'button',
              className: 'wb-btn',
              disabled: state.busy || catalog.length === 0,
              onClick: () => panel.set({ roleDraft: { ...draft, [field]: null }, roleError: undefined }),
            }, t('roleToolsAll')),
            h('button', {
              type: 'button',
              className: 'wb-btn',
              'data-tone': 'muted',
              disabled: state.busy || catalog.length === 0,
              onClick: () => panel.set({ roleDraft: { ...draft, [field]: [] }, roleError: undefined }),
            }, t('roleToolsClear')))),
        h('p', { className: 'wb-hint wb-role-lead' }, t(hint)),
        catalog.length === 0
          ? h('p', { className: 'wb-hint' }, t(empty))
          : h('div', { className: 'wb-checks' },
            catalog.map(name => h('label', {
              key: name,
              className: 'wb-check',
              'data-on': on.has(name),
              title: descriptions === undefined ? undefined : descriptions.get(name) ?? undefined,
            },
            h('input', {
              type: 'checkbox',
              checked: on.has(name),
              onChange: () => {
                const next = new Set(on)
                if (next.has(name)) next.delete(name)
                else next.add(name)
                panel.set({
                  roleDraft: { ...draft, [field]: roleAccessNext(draft, field, catalog, catalog.filter(item => next.has(item))) },
                  roleError: undefined,
                })
              },
            }),
            h('span', null, name)))))

      const running = (state.issues ?? []).filter(issue => issue.assignee === draft.id && issue.state === 'in_progress')
      const queued = (state.issues ?? []).filter(issue => issue.assignee === draft.id && issue.state === 'ready')
      const models = Array.isArray(state.models) ? state.models : []
      const preview = {
        id: draft.id.trim() || 'role',
        name: draft.name.trim() || draft.id.trim() || '?',
        avatar: draft.avatar ?? '',
      }
      const previewHue = avatarHue(preview.id)
      const hasIdentity = preview.avatar.trim() !== '' || draft.name.trim() !== '' || draft.id.trim() !== ''
      const currentGlyph = preview.avatar.trim() === '' ? '' : avatarText(preview.avatar)
      // Keep an existing hand-picked glyph selectable even when it is not in the
      // preset grid; picking it again normalises the stored value to one glyph.
      const choices = currentGlyph !== '' && !AVATAR_PRESETS.includes(currentGlyph)
        ? [currentGlyph, ...AVATAR_PRESETS]
        : AVATAR_PRESETS
      const pickerNode = picker === null ? null : portalToBody(h(React.Fragment, null,
        h('div', { className: 'wb-avatar-pop-backdrop', onClick: () => setPicker(null) }),
        h('div', {
          className: 'wb-avatar-pop',
          role: 'dialog',
          'aria-label': t('roleAvatarPick'),
          style: { left: `${picker.left}px`, top: `${picker.top}px`, width: `${picker.width}px` },
        },
        h('div', { className: 'wb-avatar-pop-head' },
          h('span', null, t('roleAvatarPick')),
          h('button', {
            type: 'button',
            className: 'wb-btn',
            'data-tone': 'muted',
            title: t('close'),
            'aria-label': t('close'),
            onClick: () => setPicker(null),
          }, h(Glyph, { name: 'close', size: 12 }))),
        h('div', { className: 'wb-avatar-grid' },
          choices.map(glyph => h('button', {
            key: glyph,
            type: 'button',
            className: 'wb-avatar-choice',
            'data-on': currentGlyph === glyph,
            'aria-pressed': currentGlyph === glyph,
            'aria-label': glyph,
            title: glyph,
            onClick: () => pickAvatar(glyph),
          }, glyph))),
        h('div', { className: 'wb-avatar-pop-foot' },
          h('button', {
            type: 'button',
            className: 'wb-btn',
            'data-tone': 'muted',
            onClick: () => pickAvatar(''),
          }, t('roleAvatarUseName'))))))

      return h('div', { className: 'wb-detail-body wb-role' },
        h('div', { className: 'wb-card wb-role-basics' },
          h('div', { className: 'wb-card-title' }, t('roleBasics')),
          h('p', { className: 'wb-hint wb-role-lead' }, t('roleHint')),
          // Profile hero: the avatar anchors the identity and the two identity
          // fields stack beside it; the prompt keeps a field of its own below.
          h('div', { className: 'wb-role-hero' },
            h('div', { className: 'wb-role-hero-avatar' },
              h('button', {
                type: 'button',
                className: 'wb-avatar-pick',
                title: t('roleAvatarChange'),
                'aria-label': t('roleAvatarChange'),
                'aria-haspopup': 'dialog',
                'aria-expanded': picker !== null,
                onClick: openPicker,
              },
              hasIdentity
                ? h('span', {
                  className: 'wb-avatar',
                  style: {
                    width: '52px',
                    height: '52px',
                    fontSize: '22px',
                    background: `hsl(${previewHue} 70% 92%)`,
                    color: `hsl(${previewHue} 55% 32%)`,
                  },
                }, roleAvatarText(preview))
                : h('span', {
                  className: 'wb-avatar wb-avatar-empty',
                  style: { width: '52px', height: '52px' },
                  'aria-hidden': true,
                }),
              h('span', { className: 'wb-avatar-badge', 'aria-hidden': 'true' },
                h(Glyph, { name: 'edit', size: 8 }))),
              h('button', { type: 'button', className: 'wb-btn wb-role-avatar-change', onClick: openPicker }, t('roleAvatarChange'))),
            h('div', { className: 'wb-role-hero-fields' },
              h('label', { className: 'wb-field' },
                h('span', null, t('roleName')),
                h('input', { type: 'text', value: draft.name ?? '', onChange: event => set('name', event.target.value) })),
              h('div', { className: 'wb-role-idline', title: t('roleIdHint') },
                h('span', { className: 'wb-role-id-label' }, t('roleId')),
                h('code', { className: 'wb-role-id-value' }, draft.id ?? '')))),
          h('p', { className: 'wb-hint wb-role-avatar-hint' }, t('roleAvatarHint')),
          h('div', { className: 'wb-role-attrs' },
            isNewBot
              ? h('label', { className: 'wb-field wb-role-scope' },
                h('span', null, t('roleScope')),
                h('select', {
                  className: 'wb-role-scope-select',
                  value: draft.scope === 'project' ? textOf(draft.workspace) : '',
                  onChange: event => {
                    const value = event.target.value
                    change(value === ''
                      ? { scope: 'global', workspace: '' }
                      : { scope: 'project', workspace: value })
                  },
                },
                h('option', { value: '' }, t('roleScopeGlobal')),
                workspaceOptions.map(workspace => h('option', {
                  key: projectKey(workspace),
                  value: projectKey(workspace),
                }, `${t('roleScopeProject')} · ${projectTitle(t, workspace)}`))),
                h('p', { className: 'wb-hint' }, t('roleScopeHint')))
              : h('div', { className: 'wb-role-scope-read' },
                h('span', { className: 'wb-hint' }, t('roleScope')),
                h('span', { className: 'wb-pill wb-role-pill-scope' },
                  draft.scope === 'project'
                    ? `${t('roleProject')} · ${projectTitle(t, roleForDraft ?? { path: textOf(draft.workspace) })}`
                    : t('roleGlobal')),
                h('p', { className: 'wb-hint' }, t('roleScopeFixedHint'))),
            h('label', { className: 'wb-role-disabled', title: t('roleDisabledHint') },
              h('input', {
                type: 'checkbox',
                checked: draft.disabled === true,
                onChange: event => set('disabled', event.target.checked),
              }),
              h('span', null, t('roleDisabled')))),
          h('label', { className: 'wb-field wb-role-prompt' },
            h('span', null, t('rolePrompt')),
            h('textarea', { rows: 4, value: draft.prompt ?? '', onChange: event => set('prompt', event.target.value) }))),

        h('div', { className: 'wb-card wb-role-capacity-card' },
          h('div', { className: 'wb-card-title' }, t('roleCapacity')),
          h('div', { className: 'wb-grid wb-role-capacity' },
            h('div', { className: 'wb-role-cap' },
              h('label', { className: 'wb-field' },
                h('span', null, t('roleLoad')),
                h('input', {
                  type: 'number',
                  min: 1,
                  step: 1,
                  value: draft.load ?? '',
                  placeholder: t('roleLoadAuto'),
                  onChange: event => set('load', event.target.value === '' ? '' : Number(event.target.value)),
                })),
              h('p', { className: 'wb-hint' }, t('roleLoadHint'))),
            h('div', { className: 'wb-role-cap' },
              h('label', { className: 'wb-field' },
                h('span', null, t('roleModel')),
                h('select', {
                  value: draft.model ?? '',
                  onChange: event => set('model', event.target.value),
                },
                h('option', { value: '' }, t('roleModelDefault')),
                models.map(model => h('option', {
                  key: `${model.provider}/${model.model}`,
                  value: model.model,
                }, `${model.name ?? model.model} · ${model.provider}`)))),
              h('p', { className: 'wb-hint' }, draft.model === '' ? t('roleModelHint') : `${t('roleModel')}: ${draft.model}`))),
          h('div', { className: 'wb-role-divider' }),
          h('h4', { className: 'wb-subhead' }, `${t('roleRunning')} · ${running.length}`),
          running.length === 0 && queued.length === 0
            ? h('p', { className: 'wb-hint wb-role-no-running' }, t('roleNoRunning'))
            : h('ul', { className: 'wb-role-list' },
              running.map(issue => h('li', { key: issue.id },
                h('span', { className: 'wb-dot', 'data-tone': 'live' }),
                h('span', { className: 'wb-role-list-title' }, issue.title),
                h('span', { className: 'wb-pill' }, t(`state_${issue.state}`)))),
              queued.map(issue => h('li', { key: issue.id },
                h('span', { className: 'wb-dot' }),
                h('span', { className: 'wb-role-list-title' }, issue.title),
                h('span', { className: 'wb-pill' }, t('roleQueued')))))),

        accessCard({ field: 'mcp', catalog: mcpCatalog, ticked: mcpTicked, title: 'roleMcp', hint: 'roleMcpHint', empty: 'roleMcpEmpty' }),
        accessCard({ field: 'skills', catalog: skillCatalog, ticked: skillTicked, title: 'roleSkills', hint: 'roleSkillsHint', empty: 'roleSkillsEmpty', descriptions: skillDescriptions }),
        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-role-sec-head' },
            h('div', { className: 'wb-role-sec-title' },
              h('div', { className: 'wb-card-title' }, t('roleTools')),
              h('span', { className: 'wb-role-count' }, ticked.size === 0 ? t('roleToolsNone') : String(ticked.size))),
            h('div', { className: 'wb-role-toolbar' },
              h('button', {
                type: 'button',
                className: 'wb-btn',
                disabled: state.busy || names.length === 0,
                onClick: () => changeTools([...names]),
              }, t('roleToolsAll')),
              h('button', {
                type: 'button',
                className: 'wb-btn',
                'data-tone': 'muted',
                disabled: state.busy || names.length === 0,
                onClick: () => changeTools([]),
              }, t('roleToolsClear')))),
          h('p', { className: 'wb-hint wb-role-lead' }, t('roleToolsHint')),
          h('p', { className: 'wb-hint wb-role-lead' }, t('roleToolsMcpNote')),
          names.length === 0 ? null : h('div', { className: 'wb-search-wrap wb-role-toolsearch' },
            h(Glyph, { name: 'search', size: 12 }),
            h('input', {
              className: 'wb-search',
              type: 'search',
              value: toolQuery,
              placeholder: t('roleToolsSearch'),
              'aria-label': t('roleToolsSearch'),
              onChange: event => setToolQuery(event.target.value),
            })),
          names.length === 0
            ? h('p', { className: 'wb-hint' }, t('roleToolsEmpty'))
            : visibleGroups.length === 0
            ? h('p', { className: 'wb-hint' }, t('roleToolsNoMatch'))
            : h('div', { className: 'wb-tool-groups' }, visibleGroups.map(group => h('div', { key: group.id, className: 'wb-tool-group' },
              h('div', { className: 'wb-tool-group-head' },
                h('div', { className: 'wb-tool-group-title' }, `${group.label ?? t(group.id)} · ${group.tools.length}`),
                h('button', {
                  type: 'button',
                  className: 'wb-btn',
                  'data-tone': 'muted',
                  disabled: state.busy,
                  onClick: () => toggleToolGroup(group),
                }, t(group.tools.every(name => ticked.has(name)) ? 'roleToolsClear' : 'roleToolsAll'))),
              h('div', { className: 'wb-checks wb-tool-checks' },
                group.shownTools.map(name => h('label', {
                  key: name,
                  className: 'wb-check',
                  'data-on': ticked.has(name),
                },
                h('input', {
                  type: 'checkbox',
                  checked: ticked.has(name),
                  onChange: () => toggleTool(name),
                }),
                h('span', null, name)))))))),


        state.roleError === undefined ? null : h('div', { className: 'wb-error' }, state.roleError),
        h('div', { className: 'wb-actions wb-role-actions' },
          h('button', { type: 'button', className: 'wb-btn', 'data-primary': true, disabled: state.busy, onClick: () => { void save() } }, t('roleSave')),
          draft.id.trim() === '' ? null : h('button', {
            type: 'button',
            className: 'wb-btn',
            'data-tone': 'muted',
            onClick: () => { void remove() },
          }, t('roleDelete'))),
        pickerNode)
    }

    // ---- pure helpers exposed for node --test ----

    const core = {
      HeadBar, WorkbenchPage, ComposeCard,
      /** Whether the runtime mirror matches the host manifest (drift detector). */
      descriptorDrift(hostDescriptors) {
        // A RemoteNamespaceService exposes no public `descriptors`, so an empty or
        // absent list means "nothing to compare" — not "the host agrees". Warning on
        // it fired on every real boot (2026-11-22) and buried genuine drift.
        if (!Array.isArray(hostDescriptors) || hostDescriptors.length === 0) return null
        const shape = descriptors => descriptors.map(descriptor => `${descriptor.method}:${descriptor.parameters.length}`).sort()
        const mine = shape(WORKBENCH_INVOCATIONS)
        const theirs = shape(hostDescriptors ?? [])
        return mine.length === theirs.length && mine.every((row, index) => row === theirs[index]) ? null : { mine, theirs }
      },
      /** Clamp the resizable left pane; null means "no stored width". */
      clampListWidth,
      /** Pinned recent projects in the toolbar (newest first, max 3). */
      RECENT_PROJECTS_KEY,
      RECENT_PROJECTS_LIMIT,
      readRecentProjects,
      pushRecentProject,
      persistRecentProjects,
      /** Whether issue rows repeat the project name (top select on "all projects"). */
      showsProjectLabel,
      /** Project chips, minus the one already shown on the trigger. */
      otherRecentProjects,
      showsCommentBox,
      /** Whether the detail header offers "end this requirement" for this state. */
      canCloseIssue,
      /** The click-to-copy requirement id chip and its pure face/tooltip helper. */
      IssueIdChip, IssueRow,
      idChipView,
      issueCode,
      /** Detail scroll edges: can it scroll, and is it already at an edge? */
      scrollEdges,
      /** Scroll animation is skipped when the OS asks for less motion. */
      jumpBehavior,
      /** Why the last session could not mount its preset, for the error bar. */
      presetFailureText,
      /** Why a queued requirement's last start attempt failed, for its callout. */
      startRetryText,
      /** The verdict buttons the review card shows for a given note. */
      reviewButtons,
      /** Remember the project filter so a reload does not silently widen the list. */
      PROJECT_KEY,
      readProject,
      DRAFTS_KEY,
      /** Everything a human was mid-way through typing survives a bundle swap. */
      COMPOSE_KEY,
      SELECTION_KEY,
      ROLE_DRAFT_KEY,
      /** Compose picker: the "no agent" sentinel and the call it maps to. */
      NO_ASSIGNEE,
      composeAssignment,
      composeWorktreeDefault,
      composeWorktreeChoice,
      staleCreateSignature,
      staleUpdateSignature,
      staleCriteriaSignature,
      staleWorktreeSignature,
      staleOverrideSignature,
      /** Acceptance criteria: panel text both ways plus per-criterion state. */
      criteriaText,
      parseCriteriaText,
      criteriaState,
      readCompose,
      persistCompose,
      readSelection,
      persistSelection,
      FILTER_KEY,
      readFilter,
      persistFilter,
      /** Chips that print their requirement count (all but "accepted"). */
      COUNTED_CHIPS,
      matchesFilter,
      filterCounts,
      visibleOf,
      createPanelStore,
      /** Tab ids and the settings tab's pure form helpers. */
      TABS,
      tabOf,
      SETTINGS_FORM_KEYS,
      SETTINGS_TEXT,
      settingsControlKind,
      settingsFormValues,
      settingsWorkspaceKey,
      settingsOverridden,
      loadSettings,
      saveSettings,
      /** Stage pipeline editor: loader/saver, draft conversion and the card component. */
      loadStages,
      saveStages,
      toStageDrafts,
      stagesFromDrafts,
      stagesFileText,
      StageEditor,
      refresh,
      openIssue,
      reopenSelection,
      /** Session header: the requirement bound to a session, and the jump back. */
      issueForSession,
      jumpToIssue,
      sessionJump: { request: requestJump, take: takeJump, subscribe: subscribeJump },
      refreshSelectedIssue,
      loadWorktreeStatus,
      submitCompose,
      restartWorkbench,
      waitForHost,
      readRoleDraft,
      persistRoleDraft,
      draftSignature,
      persistDraftState,
      DENSITY_KEY,
      readDrafts,
      writeDraft,
      persistDrafts,
      readDensity,
      persistDensity,
      groupActivity,
      persistProject,
      /** Restart restore: read/apply the last visible `main` panel. */
      LAST_VIEW_KEY,
      readLastView,
      persistLastView,
      restoreLastView,
      /** Restart restore: replay/record the shell sidebar's collapse state. */
      SIDEBAR_KEY,
      sidebarState,
      readSidebarPreference,
      persistSidebarPreference,
      watchSidebar,
      watchPanelRowClicks,
      panel,
      /** Markdown rendering for issue bodies and comments (no HTML strings). */
      parseMarkdown,
      parseInline,
      safeHref,
      /** Semantic tone for a workflow state, shared by rows and the detail head. */
      stateTone,
      /** Merge comments and gate decisions into one time-ordered activity feed. */
      activityOf,
      /** Decision row wording: level/gate/event labels plus the gate's outcome line. */
      levelLabel, gateLabel, eventLabel, gateOutcome,
      /** One decision row, exported so its wording can be asserted without a browser. */
      DecisionRow,
      /** Where a wake went: user, fresh session, or a named session (shared wording). */
      decisionTarget,
      /** Event tab: one bus event, the list, its actor name and its cursor loader. */
      eventActorLabel,
      EventRow,
      EventsBody,
      loadEvents,
      /** Relations tab: the state/event model views, their diagrams and wording. */
      FlowsBody,
      StateFlowBody,
      StageFlowBody,
      EventFlowBody,
      FlowMatrix,
      IssueStateDiagram,
      EventPipelineDiagram,
      loadFlows,
      flowStateName,
      flowStateMeaning,
      flowEventMeaning,
      flowTriggerName,
      flowConsumerName,
      flowCond,
      flowWakeName,
      /** Why a requirement needs a human, or null (drives the "Needs me" chip). */
      needsMeReason,
      /** Loop facts the detail pane reads off `getIssue` (stages, progress, CI/PR, review, blocks). */
      blockNeeds, stageGated, stageInfo, durationText, ciView, progressView, machineReviewView,
      LoopPills, StageSection, ProgressSection, LinksSection, DetailMore, ViewMenu, worktreeView, WorktreeMergeSection,
      /** The shell's live pending interactions, joined to a requirement's session. */
      pendingSummary,
      pendingDecisions,
      pendingFeed,
      pendingDecision,
      pendingText,
      /** 'running' | 'idle' | undefined for a session id against the live list. */
      sessionStatus,
      unavailableSessionOrigin,
      botRpc,
      selectedTools, filterToolNames, RoleBody,
      deniedTools,
      roleDraftPolicy,
      newRoleId,
      newRoleDraft,
      staleScopeSignature,
      roleScopeChanged,
      isMcpTool,
      policyTools,
      toolGroups,
      RoleBody,
      changeRoleTools,
      rolePolicyForSave,
      roleSavePolicy,
      rebaseSavedRoleDraft,
      removeRoleDraft,
      selectedAccess,
      roleAccessNext,
      roleAccessChanged,
      sameAccess,
      staleAccessSignature,
      /** Role identity: avatar fallback, select label, and the hover-card facts. */
      roleAvatarText,
      avatarPresets: AVATAR_PRESETS,
      roleOptionLabel,
      roleCardInfo,
      IDLE_GRACE_MS,
      /** Canonical project key, shared by the project chips and the compose picker. */
      projectKey,
      SPEC: WORKBENCH_SPEC,
      INVOCATIONS: WORKBENCH_INVOCATIONS,
      REMOTE: WORKBENCH_REMOTE,
      /** Reduce one panel action into the next state (used by tests). */
      reduceUi(state, action) {
        if (action.type === 'open') return { ...state, open: true }
        if (action.type === 'close') return { ...state, open: false }
        if (action.type === 'select') return { ...state, issueId: action.issueId }
        return state
      },
    }

    const name = 'workbench'
    const inject = ['slots', 'locale', 'remote']

    /**
     * Opt-in diagnostics: the panel entry can be invisible in a profile whose
     * shell does not declare a seat, and a browser bundle has nowhere else to
     * report why. Open the app with `?wbdebug=1` to get the trace in the DOM.
     */
    const DEBUG = /[?&]wbdebug=1(?:&|$)/.test(globalThis.location?.search ?? '')

    function dbg(message) {
      if (!DEBUG) return
      try {
        const el = document.createElement('div')
        el.dataset.wbDebug = '1'
        el.style.cssText = 'position:fixed;left:0;bottom:0;z-index:9999;font-size:10px;background:#000;color:#0f0;max-width:100%'
        el.textContent = message
        document.body.appendChild(el)
      } catch {}
    }

    /**
     * Load the package-local chunks before anything else in apply().
     *
     * They are data only (dictionaries, stylesheet) and live next to this bundle,
     * so the host serves them from `/plugins/dsh-baton-loop/<name>?rev=<main rev>`.
     * A chunk URL is frozen for the rev it was fetched with, so editing a chunk
     * only takes effect after the main file is touched: that bumps the rev and
     * makes the host re-read every chunk (see
     * `docs/HANDOFF-2026-11-21-file-size-split.md`).
     *
     * Neither chunk may break the panel: a missing dictionary leaves the bound
     * `t()` returning keys, a missing stylesheet leaves the panel unstyled.
     * Both are logged, never thrown into apply().
     */
    async function loadChunks(ctx) {
      const warn = message => {
        try {
          ctx.logger?.warn(`[workbench] ${message}`)
        } catch {}
      }
      if (typeof require.async !== 'function') {
        warn('host does not support require.async; chunks unavailable')
        return
      }
      try {
        const chunk = await require.async('./client.dicts.js')
        if (chunk?.DICTS === undefined) warn('dictionary chunk has no DICTS export')
        else DICTS = chunk.DICTS
      } catch (error) {
        warn(`dictionary chunk failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      try {
        const chunk = await require.async('./client.styles.js')
        if (typeof chunk?.stylesheet === 'function') stylesheet = chunk.stylesheet
        else warn('stylesheet chunk has no stylesheet export')
        if (chunk?.GLYPHS !== undefined) GLYPH_PATHS = chunk.GLYPHS
      } catch (error) {
        warn(`stylesheet chunk failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    async function apply(ctx) {
      dbg('apply:enter')
      await loadChunks(ctx)
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'workbench: dictionaries')
      ctx.effect(() => installStyles(), 'workbench: stylesheet')

      try {
        await ctx.remote.$mount(WORKBENCH_REMOTE)
      } catch (error) {
        dbg(`mount:failed ${error instanceof Error ? error.message : String(error)}`)
        console.warn('[workbench] remote surface unavailable:', error)
        return
      }

      // The shell already publishes "this session waits for a human" (questions,
      // plan reviews, approvals). The installed client exposes it on
      // `uiSession.sessionStatus` (each row carries `pendingInteraction`); the
      // source checkout exposes the older `pendingInteractions` map. Join both
      // shapes here so a plugin update does not depend on which one is loaded.
      // Optional service: a client without ui-session keeps the panel and simply
      // never badges a session.
      ctx.inject(['uiSession'], uiScope => {
        const feed = pendingFeed(uiScope.uiSession)
        if (feed === undefined) {
          dbg('pending:feed-missing')
          return
        }
        const publish = () => panel.set({ pending: pendingDecisions(feed.getSnapshot()) })
        publish()
        uiScope.effect(() => feed.subscribe(publish), 'workbench: pending decisions')
      })

      // `remote.workbench` only resolves inside a scope that injects it: reading
      // it off the plugin context itself throws "cannot get property ... without inject".
      ctx.inject(['remote.workbench'], scope => {
        dbg('inject:resolved')
        const remote = scope.remote?.workbench
        try {
          teams = scope.remote?.agentTeams
        } catch {
          // Reading an unmounted remote namespace throws inside its dependency
          // check; the panel then degrades to read-only instead of failing to load.
          teams = undefined
        }
        if (remote === undefined) return
        const slots = scope.get('slots')
        if (slots === undefined) return
        // Nothing to compare is not drift: see `core.descriptorDrift`.
        const drift = core.descriptorDrift(remote.descriptors)
        if (drift !== null) console.warn('[workbench] wire descriptor drift:', drift)
        const t = scope.locale.bind(NS)
        const sessionShell = createSessionShell(scope)
        // `layout` resolves after this scope (optional service); the header
        // action reads the current value at click time, so a late layout still
        // opens the page.
        const layoutRef = { current: undefined }

        // A `main` panel is the shell's own full page: the centre column renders
        // it, and the sidebar row registered under the same id selects it. That
        // is how the shipped Plugins page and the plugin market work, and it
        // keeps the panel inside the shell's chrome instead of floating over it.
        const disposePage = slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ t, remote, shell: sessionShell }),
        }, WorkbenchPage)
        dbg('register:page-ok')

        const disposeRow = slots.inject('sidebar.panellist', () => slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: PANEL_ORDER,
          label: () => t('entry'),
          locale: NS,
        }, PanelIcon))
        dbg('register:row-arm')

        // Session header: "back to the requirement". Registered through
        // `slots.inject` because the seat is declared only once a conversation
        // mounts; the action itself hides when the session is bound to nothing.
        const disposeBack = slots.inject(SESSION_ACTION_SLOT, () => slots.register({
          name: SESSION_ACTION_SLOT,
          id: 'issue-back',
          order: SESSION_BACK_ORDER,
          locale: NS,
          inject: () => ({ t, remote, open: issue => jumpBack(layoutRef.current, issue) }),
        }, IssueBackAction))
        dbg('register:session-action-arm')

        scope.effect(() => () => {
          try {
            if (typeof disposeBack === 'function') disposeBack()
          } finally {
            try {
              if (typeof disposeRow === 'function') disposeRow()
            } finally {
              if (typeof disposePage === 'function') disposePage()
            }
          }
        }, 'workbench: page, row and session action')

        // The layout store is in memory only, so a restart always lands on the
        // last conversation with an open sidebar. Put the user back on the
        // workbench page when that is where they were (the `main` panel above
        // is registered, so the id resolves) and replay their sidebar
        // preference. `layout` stays an optional service — a profile without
        // `ui-layout` must not keep the panel PENDING.
        scope.inject(['layout'], layoutScope => {
          const layout = layoutScope.layout
          layoutRef.current = layout
          const storage = panelStorage()
          const stopView = restoreLastView(layout, storage)
          // The sidebar preference is shell-wide, not panel-scoped: it is
          // restored whatever page the shell opens.
          const doc = typeof document !== 'undefined' ? document : undefined
          const stopSidebar = watchSidebar(layout, storage, doc)
          const stopRowClicks = watchPanelRowClicks(layout, doc)
          layoutScope.effect(() => () => {
            if (layoutRef.current === layout) layoutRef.current = undefined
            stopView()
            stopSidebar()
            stopRowClicks()
          }, 'workbench: last view')
        })
      })
    }

    return { name, inject, apply, core }
  },
})
