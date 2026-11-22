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
          arg('prompt', STRING, 'Prompt prepended to every wake message.'),
          arg('allow', STRING, 'Comma separated tool allowlist; empty for none.'),
          arg('deny', STRING, 'Comma separated tool denylist; empty for none.'),
          arg('model', STRING, 'Optional provider/model override; empty for the default.'),
          arg('load', NUMBER, 'How many requirements this agent may run at once; 0 keeps the default.'),
          arg('avatar', STRING, 'One emoji or character for compact places; empty uses the name\'s first character.'),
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
          arg('prompt', STRING, 'Prompt prepended to every wake message.'),
          arg('allow', STRING, 'Comma separated tool allowlist; empty for none.'),
          arg('deny', STRING, 'Comma separated tool denylist; empty for none.'),
          arg('model', STRING, 'Optional provider/model override; empty for the default.'),
          arg('load', NUMBER, 'How many requirements this agent may run at once; 0 keeps the default.'),
          arg('avatar', STRING, 'One emoji or character for compact places; empty uses the name\'s first character.'),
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

    const BOT_TOOL_ALIASES = Object.freeze({ wb_role_list: 'wb_bot_list', wb_role_save: 'wb_bot_save', wb_role_bind: 'wb_bot_bind' })
    function sameBotTool(a, b) {
      return (Object.hasOwn(BOT_TOOL_ALIASES, a) ? BOT_TOOL_ALIASES[a] : a) === (Object.hasOwn(BOT_TOOL_ALIASES, b) ? BOT_TOOL_ALIASES[b] : b)
    }

    function selectedTools(role, tools) {
      const allow = Array.isArray(role?.allow) ? role.allow : []
      const deny = Array.isArray(role?.deny) ? role.deny : []
      return tools.filter(name => allow.length > 0
        ? allow.some(item => sameBotTool(item, name))
        : !deny.some(item => sameBotTool(item, name)))
    }

    function deniedTools(draft, tools) {
      const selected = Array.isArray(draft?.allow) ? draft.allow : []
      const unknown = (Array.isArray(draft?.deny) ? draft.deny : [])
        .filter(name => !tools.some(item => sameBotTool(item, name)))
      return [...new Set([...unknown, ...tools.filter(name => !selected.some(item => sameBotTool(item, name)))])]
    }

    function roleDraftPolicy(role, tools) {
      return {
        allow: selectedTools(role, tools),
        deny: Array.isArray(role?.deny) ? [...role.deny] : [],
        originalPolicy: {
          id: textOf(role?.id),
          allow: Array.isArray(role?.allow) ? [...role.allow] : [],
          deny: Array.isArray(role?.deny) ? [...role.deny] : [],
        },
        toolsChanged: false,
      }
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
          const unknown = original.allow.filter(name => !tools.some(item => sameBotTool(item, name)))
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

    const DICTS = {
      en: {
        entry: 'Baton Loop · Workbench', title: 'Baton Loop · Workbench',
        subtitle: 'Your super workbench. Why should it be only a chat box?', close: 'Close',
        compose: '+ New requirement', composeTitle: 'New requirement',
        composeFieldTitle: 'Title', composeFieldBody: 'Body',
        composeTitlePlaceholder: 'One line: what has to be done',
        composeBodyPlaceholder: 'Context, expected outcome, acceptance. Markdown allowed.',
        composeFieldWorkspace: 'Project (required)', composeFieldWorkspaceOptional: 'Project (optional)',
        composeNoWorkspace: 'No project is known yet: the requirement will use the plugin\'s configured directory.',
        composeFieldAgent: 'Bot to follow up', composeAgentAuto: 'Automatic assignment',
        composeAgentNone: 'No bot (keep it in the pool)',
        composeNoAgent: 'No bots are defined yet: create one on the Bots tab, or choose "no bot".',
        composeHeldNeedsRestart: 'The running host is older than this panel: restart DSH, then create the requirement again to keep it in the pool. The other two choices work now.',
        composeCreate: 'Create', composeCancel: 'Cancel',
        composeDrawerHint: 'Automatic assignment hands it to an available bot; "no bot" keeps it in the pool until you assign it.',
        createdNotice: 'Requirement created.', createdHeld: 'Requirement created and kept in the pool.',
        createdAssigned: 'Requirement created and assigned to {role}.', refresh: 'Refresh',
        restart: 'Restart DSH',
        restartHint: 'Relaunch the host so changes to the host half load. The page reloads onto the new process, which no longer writes to the old terminal output.',
        restarting: 'Restarting…',
        restartDenied: 'Restarting from the panel is off: this host is not in development mode (`devMode: true` on the workbench entry).',
        restartTimeout: 'The host did not come back; restart it by hand.', loading: 'Loading…',
        busy: 'Working…', failed: 'Action failed',
        emptyTitle: 'No requirements yet',
        emptyBody: 'An requirement is a requirement, not a card you fill in here: an agent opens it from its session, so the work keeps a home.',
        emptyStep1: 'Open a session and ask the agent to create an requirement.',
        emptyStep2: 'It appears here. Comment on it — with a bound session, the comment wakes that session.',
        emptyStep3: 'Dispatch a task from the requirement when another session should pick part of it up.',
        emptyCopy: 'Copy a prompt for the agent', emptyCopied: 'Copied — paste it into a session',
        emptyPrompt: 'Open a workbench requirement for this work: call wb_issue_create with a clear title, a body that states context, expected outcome and acceptance, and the labels that apply. Then tell me the requirement id.',
        project: 'Project', projectAll: 'All projects',
        recentProjects: 'Recent projects', projectNone: 'unassigned',
        filterAll: 'All', filterPool: 'Pool',
        filterReady: 'Ready', filterActive: 'In progress',
        filterReview: 'To accept', filterDone: 'Accepted',
        filterNeedsMe: 'Needs me', sessionIdle: 'session idle',
        noWorkerSession: 'no worker session', assignTitle: 'Owner',
        assignQuick: 'Assign…', assignedTo: 'Assigned to {role}; it is now in Ready.',
        sessionLive: 'session running', sessionEnded: 'session unavailable',
        sessionOrigin: 'Origin: {origin}', sessionOriginUnknown: 'unknown',
        closeTitle: 'End this requirement',
        closeHint: 'Ending a requirement frees the slot it holds. Use it when the worker session is gone and nobody will submit — otherwise the next requirement in line waits forever.',
        blockedTitle: 'Blocked:', blockedNoReason: 'no reason recorded.',
        blockedQueue: 'Clearing the block puts it back in the queue.',
        blockedWork: 'Clearing the block reopens the work.', unblockAction: 'Clear block',
        unblockedNotice: 'Block cleared; the requirement resumed.', closeAction: 'End requirement',
        closedNotice: 'Requirement ended; its slot is free again.', assignee: 'Owner',
        unassigned: 'unassigned', phase_dev: 'dev',
        phase_test: 'test', accept: 'Accept',
        reject: 'Send back', review: 'Review',
        reviewHint: 'The owner submitted this requirement. Accepting finishes it; sending it back reopens the work with your note.',
        reviewPlaceholder: 'What should change before this is accepted? (optional)',
        assignHint: 'Nobody owns it yet. Pick a bot: the requirement moves to Ready, and a dedicated session starts when that bot has a slot.',
        assignPlaceholder: 'bot or preset name',
        queueWaiting: '{role} is running {running} requirement(s) (limit {limit}), so this one waits; it starts when a slot frees.',
        queueHint: 'Waiting for a free slot on its owner.', heldTitle: 'No auto-assignment:',
        heldHint: 'it stays in the pool until you pick a bot to follow up.', noMatch: 'Nothing matches this filter.',
        state_pool: 'pool', state_ready: 'ready',
        state_in_progress: 'in progress', state_awaiting_acceptance: 'to accept',
        state_accepted: 'accepted', state_open: 'open',
        state_in_progress: 'in progress', state_blocked: 'blocked',
        state_done: 'done', state_closed: 'closed',
        state_queued: 'queued', state_running: 'running',
        state_failed: 'failed', state_cancelled: 'cancelled',
        comments: 'Comments', commentsHint: '{count} comments',
        searchPlaceholder: 'Search title, body or label', densityCompact: 'Compact',
        densityComfortable: 'Comfortable', densityHint: 'Switch row density',
        quickAccept: 'Accept', quickUnblock: 'Unblock',
        acceptNotice: 'Requirement accepted.', autoWakes: '{count} automatic wake-ups',
        noComments: 'No comments yet. The first comment is usually what wakes the agent.', noBody: 'No description.',
        bodyEditHint: 'Click to edit the text', bodySave: 'Save',
        bodyCancel: 'Cancel', bodyEditKeys: '⌘Enter saves · Esc cancels',
        bodyEditNeedsRestart: 'The running host is older than this panel: restart DSH to edit the text.',
        activity: 'Activity', noActivity: 'Nothing has happened yet. A comment starts the timeline.',
        composerShortcut: 'Enter sends · Shift+Enter adds a line', sendShort: 'Send',
        commentPlaceholder: 'Write a comment as yourself…',
        commentHint: 'A comment is an issue.commented event. With a bound session it wakes that session; otherwise it waits in the unrouted queue.',
        send: 'Send comment', actorHuman: 'human',
        actorAgent: 'agent', actorYou: 'you',
        openSession: 'Open session', reviewHintShort: 'Enter sends back',
        reviewNeedsYou: 'Needs you', dispatch: '② Ask a session for a one-off task',
        dispatchHint: 'A child task, not an owner: it goes on the bus, the target session works on it, and the result returns to whoever dispatched it. The requirement stage does not change.',
        dispatchPrompt: 'What should the agent do for this requirement?', dispatchFresh: 'New session',
        dispatchFreshHint: 'Opens a fresh session with its own preset', dispatchReuse: 'Bound session',
        dispatchReuseHint: 'The session already bound to this requirement',
        dispatchNoSession: 'This requirement has no bound session yet — a fresh one will be opened.',
        bound: 'bound session', unbound: 'no bound session',
        boundHint: 'Comments go to the follower session of this requirement; they never open a new one.',
        unboundHint: 'No follower session yet: comments are only recorded and never start a session.', wakes: 'wakes',
        wakesHint: 'Woken {count} times', decisions: 'Wake decisions',
        noDecisions: 'No wake decision yet — comment once and it appears here.',
        decisionsHint: 'One row per event: what the bus decided, and what stopped it.', suppressed: 'blocked',
        gate_depth: 'cascade too deep', gate_quiet_hours: 'quiet hours',
        gate_budget: 'requirement budget spent', gate_concurrency: 'all wake slots busy',
        gate_unrouted: 'nothing matched', gateResult_unrouted: 'nothing could be woken: no follower session or matching rule yet',
        gate_duplicate: 'already delivered', gate_self_trigger: 'the session woke itself',
        event_issue_created: 'requirement created', event_issue_assigned: 'requirement assigned', event_issue_started: 'requirement started', event_issue_commented: 'comment added',
        event_issue_submitted: 'submitted for review', event_issue_blocked: 'requirement blocked', event_issue_unblocked: 'blocker removed', event_issue_closed: 'requirement closed',
        event_issue_reviewed: 'review decision', event_issue_recovery: 'requirement resumed', event_issue_relocated: 'requirement moved', event_issue_updated: 'text edited', event_task_dispatched: 'subtask dispatched',
        event_task_completed: 'subtask completed', event_task_failed: 'subtask failed', event_task_recovery: 'subtask resumed', event_external_received: 'external event',
        levelL_target: 'producer named the target', levelL0: 'task completion', levelL1: 'task thread',
        levelL2: 'requirement session', levelL3: 'rule', levelL4: 'unrouted',
        targetNone: 'nobody', targetFresh: 'new session', targetSession: 'session', unknownSession: 'unknown session',
        issues: 'requirements', tabRoles: 'Bots',
        tabSettings: 'Settings', settingsTitle: 'Settings',
        settingsIntro: 'These knobs shape how this instance wakes sessions. A project layer overrides them only for requirements in that workspace.',
        settingsLoading: 'Loading settings…', settingsEmpty: 'No settings loaded yet.',
        settingsGlobal: 'Global', settingsProject: 'Project',
        settingsGlobalHint: 'Global values apply everywhere. Saving writes them into this instance\'s storage.',
        settingsPickProject: 'Project', settingsNoProjects: 'No workspace yet: open one in DSH first.',
        settingsFile: 'File:',
        settingsInheritHint: 'Only values that differ from the global layer are stored here; the rest inherit.',
        settingsSave: 'Save settings', settingsSaved: 'Settings saved.',
        settingsNeedsRestart: 'Settings cannot be safely saved by this host. Restart DSH and reload the settings.',
        settingsReload: 'Reload', settingsReadError: 'Cannot read the project file',
        settingsAutoAssign: 'Auto-assign new requirements', settingsAuto: 'First available bot',
        settingsNone: 'Off (leave in the pool)', settingsAgentLoad: 'Default concurrency for new bots',
        settingsWakePreset: 'Session preset', settingsReliveLimit: 'Max automatic revivals',
        settingsReliveCooldown: 'Revival cooldown (ms)', settingsWakeBudget: 'Wake budget per requirement',
        settingsMaxDepth: 'Max cascade depth', settingsMaxWakes: 'Max concurrent wakes',
        settingsSweep: 'Heartbeat interval (ms)', settingsDevMode: 'Development mode (panel restart button)',
        settingsDevModeHint: 'Draws "Restart DSH" in the panel header: it relaunches this host process so host-half edits load. Only turn it on for an instance you started yourself from a terminal.',
        settingsDevModeOn: 'Show the restart button', settingsCustom: 'Overridden',
        settingsResetHint: 'Back to the global value; saving drops it from this project file.',
        settingsPresetMissing: 'Not in the host preset list',
        settingsHelpAutoAssign: 'Who picks up a requirement nobody assigned: the first bot in order, nobody (it stays in the pool), or one named bot.',
        settingsHelpAgentLoad: 'How many requirements a new bot may run at once. A saved bot keeps its own load; leave a bot\'s field empty to follow this default.',
        settingsHelpWakePreset: 'Every wake opens a fresh session from this preset, which decides the tools and skills it gets.',
        settingsHelpReliveLimit: 'How many times a stalled requirement may be restarted automatically before the workbench stops and waits for a person.',
        settingsHelpReliveCooldown: 'Minimum gap between two automatic restarts of the same requirement, in milliseconds.',
        settingsHelpWakeBudget: 'Total wake-ups one requirement may cause; anything beyond is blocked.',
        settingsHelpMaxDepth: 'How many sessions deep a wake may cascade when sessions wake each other.',
        settingsHelpMaxWakes: 'How many sessions this instance may wake at the same time.',
        settingsHelpSweep: 'How often the workbench looks for stalled requirements, in milliseconds. 0 turns the heartbeat off.',
        settingsHelpDevMode: 'Shows "Restart DSH" in the panel header so host-half edits load. Only for an instance you started from a terminal.',

        roleTitle: 'Bots',
        roleHint: 'A bot is a global named definition with an avatar, prompt, concurrency budget, optional model and tool policy. Requirements assigned to it start a dedicated session; each wake carries its prompt. Bots can only narrow the global tool set; adding tools needs a preset. Hover an avatar to see its identity.',
        roleId: 'id (used by assignment)', roleName: 'display name',
        roleAvatar: 'avatar',
        roleAvatarHint: 'Click the avatar to pick one; it is shown alone where the name does not fit. With no pick, the first character of the name is used.',
        roleAvatarPick: 'Choose an avatar', roleAvatarChange: 'Change avatar',
        roleAvatarUseName: 'Use the first character of the name', rolePrompt: 'prompt',
        roleBasics: 'Basics', roleTools: 'Tool policy',
        roleToolsHint: 'Everything is ticked by default: untick what this bot must not use. A bot can only narrow the global tool set; adding tools needs a preset.',
        roleAllTools: 'all tools', roleToolsAll: 'Tick all',
        roleToolsClear: 'Untick all', roleAllTools: 'all tools',
        roleToolsAll: 'Tick all', roleToolsClear: 'Untick all',
        roleAllTools: '全部工具', roleToolsAll: '全选',
        roleToolsClear: '全不选',
        roleToolsEmpty: 'The host reported no tool names (headless profile or no tools service), so there is nothing to tick yet.',
        rolePolicyReload: 'Tool policy cannot be safely saved. Select the bot again and reload the tool catalog; your current draft may need to be copied first.',
        rolePolicyExisting: 'Select the existing bot before editing it, to preserve its tool policy.',
        rolePolicyEmptyAllow: 'This bot has an allow-only policy. At least one tool must remain selected; an empty allow list would grant all tools.',
        roleToolsNone: 'nothing ticked', roleModel: 'model',
        roleModelHint: 'Leave it on the default to inherit from the session.', roleModelDefault: 'default model',
        roleCapacity: 'Capacity', roleLoad: 'requirements at once', roleLoadAuto: 'Default',
        roleLoadHint: 'Extra requirements wait in Ready until a slot frees up. Leave it empty to follow the default from Settings.', roleRunning: 'In progress now',
        roleQueued: 'queued', roleNoRunning: 'Nothing running right now.',
        roleSave: 'Save bot', roleDelete: 'Delete bot',
        roleSaved: 'Saved {name}.', roleDeleted: 'Bot deleted.',
        roleEmpty: 'No bots yet. Fill the form on the right and save.', rolePolicyNone: 'all tools',
        roleBind: 'Bot for this session', roleUnbind: 'no bot (all tools)',
        tabAgents: 'Sessions', noAgents: 'No agent is running right now. Open a session and it appears here.',
        pickAgent: 'Pick an agent on the left.', agentStatus: 'status',
        agentPreset: 'preset', agentTeam: 'team',
        teamOn: 'team on', teamOff: 'team off',
        teamUnknown: 'team n/a', teamBoard: 'Team board',
        noTeamTasks: 'This session runs without Agent Teams, so it has no team board.', teamEnable: '开启团队',
        teamDisable: '关闭团队', teamCreateHint: '团队任务挂在 lead 会话上。在这里建一条，团队里任一会话都能认领。',
        teamSubject: '任务主题', teamCreate: '新建任务',
        teamClaim: '认领', teamComplete: '完成',
        teamUnavailable: '这个实例没有挂载 Agent Teams，所以这里只能看、不能管。',
        teamHint: 'Team tasks belong to one lead session; the agent management itself stays in DSH — this page only reads it.',
        teamTaskId: 'task', teamTaskStatus: 'status',
        teamTaskOwner: 'owner', teamTaskReady: 'ready',
        sessionShort: 'session', events: 'events',
        dead: 'dead letters', pickIssue: 'Pick an requirement on the left.',
        splitter: 'Resize the list and the detail',
        splitterHint: 'Drag to resize; double-click or press Home to reset.',
      },
      zh: {
        entry: 'Baton Loop · 工作台', title: 'Baton Loop · 工作台',
        subtitle: '你的超级工作台，何必只能是个对话框？', close: '关闭',
        compose: '＋ 新建需求', composeTitle: '新建需求',
        composeFieldTitle: '标题', composeFieldBody: '正文',
        composeTitlePlaceholder: '一句话说清要做什么', composeBodyPlaceholder: '写清背景、期望结果和验收标准。支持 Markdown。',
        composeFieldWorkspace: '所属工作区（必填）', composeFieldWorkspaceOptional: '所属工作区（可选）',
        composeNoWorkspace: '还没有可用的工作区：需求会使用插件配置的工作目录。', composeFieldAgent: '指定机器人跟进',
        composeAgentAuto: '自动分配', composeAgentNone: '不分配（留在需求池）',
        composeNoAgent: '还没有定义机器人：可以先在「机器人」页创建，或选「不分配」留在需求池。',
        composeHeldNeedsRestart: '当前宿主比这个面板旧：重启 DSH 后再创建，才能把需求留在需求池；另外两项现在就能用。', composeCreate: '创建',
        composeCancel: '取消', composeDrawerHint: '「自动分配」交给一个可用的机器人；选「不分配」则留在需求池，等你手动指派。',
        createdNotice: '需求已创建。', createdHeld: '需求已创建，留在需求池。',
        createdAssigned: '需求已创建，指派给 {role}。', refresh: '刷新',
        restart: '重启 DSH', restartHint: '重新拉起宿主，让改过的 host 半代码生效；新进程起来后页面会自动刷新（它不再写原来的终端输出）。',
        restarting: '正在重启…', restartDenied: '面板重启没有开启：这个宿主不在开发模式（工作台 entry 上设 `devMode: true` 才开启）。',
        restartTimeout: '宿主没有再起来，请手动重启。', loading: '加载中…',
        busy: '处理中…', failed: '操作失败',
        emptyTitle: '还没有需求', emptyBody: '需求由 agent 在自己的会话里创建，工作才有归属——这里不是手填的卡片。',
        emptyStep1: '打开一个会话，让 agent 建一条需求。', emptyStep2: '它出现在这里。点开写评论——这条需求绑了会话时，评论会唤醒那个会话。',
        emptyStep3: '想让别的会话接手时，从这条需求 派一个任务。', emptyCopy: '复制一段话给 agent',
        emptyCopied: '已复制，去会话里贴给 agent',
        emptyPrompt: '为这件工作开一条工作台需求：调用 wb_issue_create，标题写清楚，正文写清背景、期望结果和验收标准，并打上合适的标签。建完把 需求 id 告诉我。', project: '项目',
        projectAll: '全部项目', recentProjects: '最近项目',
        projectNone: '未归属', filterAll: '全部',
        filterPool: '需求池', filterReady: '待开始',
        filterActive: '进行中', filterReview: '待人验收',
        filterDone: '已验收', filterNeedsMe: '需要我',
        sessionIdle: '会话空闲', noWorkerSession: '无跟进会话',
        assignTitle: '负责人', assignQuick: '指派给…',
        assignedTo: '已指派给 {role}，需求进入「待开始」。', sessionLive: '会话在运行',
        sessionEnded: '会话不可用', sessionOrigin: '来源：{origin}',
        sessionOriginUnknown: '未知', closeTitle: '结束这条需求',
        closeHint: '结束会释放它占着的槽位。跟进会话已经结束、又没人会提交时才用——否则排在后面的需求会一直等下去。', blockedTitle: '受阻原因：',
        blockedNoReason: '没有记录原因。', blockedQueue: '解除后会回到队列等待。',
        blockedWork: '解除后会继续原来的工作。', unblockAction: '解除受阻',
        unblockedNotice: '已解除受阻，需求继续推进。', closeAction: '结束需求',
        closedNotice: '需求已结束，槽位放开了。', assignee: '跟进人',
        unassigned: '未分配', phase_dev: '开发',
        phase_test: '测试', accept: '通过验收',
        reject: '打回', review: '验收',
        reviewHint: '跟进人已提交这条需求。通过即完成；打回会带着你的批注重新进入进行中。', reviewPlaceholder: '要改什么才能通过验收？（可选）',
        assignHint: '还没有负责人。选一个机器人：需求进「待开始」，轮到时自动开一个专属会话来干，之后的评论都唤醒它。', assignPlaceholder: '机器人或预设名',
        queueWaiting: '{role} 正在跑 {running} 个需求（并发上限 {limit}），所以这条在排队；等上面那条完成或验收后会自动开始。', queueHint: '等待跟进人空出槽位。',
        heldTitle: '不自动分配：', heldHint: '需求会留在需求池，直到你选一个机器人跟进。',
        noMatch: '这个筛选下没有需求。', state_pool: '需求池',
        state_ready: '待开始', state_in_progress: '进行中',
        state_awaiting_acceptance: '待人验收', state_accepted: '已验收',
        state_open: '需求池', state_in_progress: '进行中',
        state_blocked: '受阻', state_done: '已完成',
        state_closed: '已关闭', state_queued: '排队中',
        state_running: '运行中', state_failed: '失败',
        state_cancelled: '已取消', comments: '评论',
        commentsHint: '{count} 条评论', searchPlaceholder: '搜索标题、正文或标签',
        densityCompact: '紧凑', densityComfortable: '舒适',
        densityHint: '切换列表密度', quickAccept: '通过验收',
        quickUnblock: '解除阻塞', acceptNotice: '需求已验收。',
        autoWakes: '{count} 次自动唤醒', noComments: '还没有评论。第一条评论通常就是唤醒 agent 的那一下。',
        noBody: '没有正文。', bodyEditHint: '点击编辑正文',
        bodySave: '保存', bodyCancel: '取消',
        bodyEditKeys: '⌘Enter 保存 · Esc 取消', bodyEditNeedsRestart: '当前宿主比这个面板旧：重启 DSH 后才能编辑正文。',
        activity: '动态', noActivity: '还没有动态。发第一条评论就会出现在这里。',
        composerShortcut: '回车发送 · Shift+回车换行', sendShort: '发送',
        commentPlaceholder: '以你的身份写一条评论…', commentHint: '评论是一条 issue.commented 事件。这条需求绑了会话就唤醒它，否则进未路由队列等着。',
        send: '发送评论', actorHuman: '人',
        actorAgent: 'agent', actorYou: '你',
        openSession: '打开会话', reviewHintShort: '回车打回',
        reviewNeedsYou: '需要你决定', dispatch: '② 让某个会话顺手做件小事（子任务）',
        dispatchHint: '这是子任务，不是负责人：任务送上总线，目标会话去做，做完回执给派发者。需求的阶段不会因此改变。', dispatchPrompt: '要 agent 为这条需求 做什么？',
        dispatchFresh: '新会话', dispatchFreshHint: '开一个新会话，用自己的 preset',
        dispatchReuse: '绑定会话', dispatchReuseHint: '这条需求 已经绑定的会话',
        dispatchNoSession: '这条需求 还没绑定会话——会开一个新会话。', bound: '已绑定会话',
        unbound: '未绑定会话', boundHint: '评论发给这条需求的跟进会话，不会新建会话。',
        unboundHint: '还没有跟进会话：评论只会记录，不会新建会话。', wakes: '唤醒次数',
        wakesHint: '已唤醒 {count} 次', decisions: '唤醒决策',
        noDecisions: '还没有决策——评论一次就会出现。', decisionsHint: '每条事件一行：总线决定了什么、被什么拦住。',
        suppressed: '已拦截', gate_depth: '级联过深',
        gate_quiet_hours: '静默时段', gate_budget: '需求 预算用完',
        gate_concurrency: '唤醒名额已满', gate_unrouted: '没有匹配去向', gateResult_unrouted: '无处可唤醒：当时还没有跟进会话，也没有命中的规则',
        gate_duplicate: '已投递过', gate_self_trigger: '会话自触发（不唤醒自己）',
        event_issue_created: '需求创建', event_issue_assigned: '需求指派', event_issue_started: '需求开局', event_issue_commented: '新评论',
        event_issue_submitted: '提交待验收', event_issue_blocked: '需求阻塞', event_issue_unblocked: '解除阻塞', event_issue_closed: '需求关闭',
        event_issue_reviewed: '验收结论', event_issue_recovery: '需求续跑', event_issue_relocated: '需求迁移', event_issue_updated: '编辑正文', event_task_dispatched: '子任务派发',
        event_task_completed: '子任务完成', event_task_failed: '子任务失败', event_task_recovery: '子任务续跑', event_external_received: '外部事件',
        levelL_target: '生产者指定会话', levelL0: '任务完成回执', levelL1: '任务线程',
        levelL2: '需求绑定会话', levelL3: '规则命中', levelL4: '未路由', targetNone: '不唤醒', targetFresh: '新会话',
        targetSession: '会话', unknownSession: '未知会话', issues: '需求',
        tabRoles: '机器人', tabSettings: '设置',
        settingsTitle: '设置', settingsIntro: '这些参数决定本实例如何唤醒会话；项目级只覆盖那个工作区里的需求。',
        settingsLoading: '正在读取设置…', settingsEmpty: '还没有读到设置。',
        settingsGlobal: '全局', settingsProject: '项目',
        settingsGlobalHint: '全局值对所有项目生效，保存后写进本实例的存储。', settingsPickProject: '项目',
        settingsNoProjects: '还没有工作区：先在 DSH 里打开一个。', settingsFile: '文件：',
        settingsInheritHint: '这里只存与全局不同的值，其余继承全局。', settingsSave: '保存设置',
        settingsSaved: '设置已保存。', settingsNeedsRestart: '当前宿主无法安全保存设置，请重启 DSH 并重新加载设置。',
        settingsReload: '重新读取', settingsReadError: '无法读取项目配置文件',
        settingsAutoAssign: '自动认领新需求', settingsAuto: '按顺序选第一个机器人',
        settingsNone: '关闭（留在需求池）', settingsAgentLoad: '新机器人的默认并发',
        settingsWakePreset: '会话预设', settingsReliveLimit: '自动续跑次数上限',
        settingsReliveCooldown: '续跑冷却（毫秒）', settingsWakeBudget: '单条需求的唤醒预算',
        settingsMaxDepth: '级联深度上限', settingsMaxWakes: '并发唤醒上限',
        settingsSweep: '心跳间隔（毫秒）', settingsDevMode: '开发模式（面板显示「重启 DSH」）',
        settingsDevModeHint: '打开后面板头部出现「重启 DSH」：用它重新拉起这个宿主进程，让改过的 host 半代码生效。只对你自己在终端起的实例打开。',
        settingsDevModeOn: '显示重启按钮', settingsCustom: '已覆盖',
        settingsResetHint: '恢复继承全局；保存后这一项会从项目文件里移除。', settingsPresetMissing: '不在宿主的预设列表里',
        settingsHelpAutoAssign: '没人指派的需求由谁接：按顺序第一个机器人、谁都不接（留在需求池），或指定某个机器人。',
        settingsHelpAgentLoad: '新建机器人时默认同时跑几条需求；已保存的机器人以自己的并发数为准，新建时留空则跟随这里。', settingsHelpWakePreset: '每次唤醒都用这个预设新建会话，它决定会话里有哪些工具和技能。',
        settingsHelpReliveLimit: '需求停滞时最多自动续跑几次；到上限就停下等人处理。', settingsHelpReliveCooldown: '同一条需求两次自动续跑之间至少隔多久（毫秒）。',
        settingsHelpWakeBudget: '一条需求总共能触发多少次唤醒；超出的会被拦下。', settingsHelpMaxDepth: '会话互相唤醒时，最多能沿链路级联多少层。',
        settingsHelpMaxWakes: '本实例同时唤醒的会话数上限。', settingsHelpSweep: '工作台多久检查一次停滞的需求（毫秒）；0 表示关闭心跳。',
        settingsHelpDevMode: '面板头部显示「重启 DSH」，让改过的 host 半代码生效。只对你自己在终端起的实例打开。',

        roleTitle: '机器人',
        roleHint: '机器人是全局共享的具名定义，包含头像、提示词、并发容量、可选模型和工具策略。需求指派给它时会启动专属会话，每次唤醒都带上提示词。工具只能收窄全局工具集，加工具要靠预设。鼠标悬停在头像上可以查看身份信息。',
        roleId: 'id（指派时用它）', roleName: '显示名',
        roleAvatar: '头像', roleAvatarHint: '点击头像选择；名字放不下的地方只显示它。不选则用名字首字。',
        roleAvatarPick: '选择头像', roleAvatarChange: '更换头像',
        roleAvatarUseName: '使用名字首字', rolePrompt: '提示词',
        roleBasics: '基本信息', roleTools: '工具策略',
        roleToolsHint: '默认全部勾选：把这个机器人不该用的工具取消勾选即可。机器人只能收窄全局工具集，加工具要靠预设。', roleAllTools: '全部工具',
        roleToolsAll: '全选', roleToolsClear: '全不选',
        roleToolsEmpty: '宿主没有报告可用工具（headless 或没有 tools 服务），暂时没有可勾选的项。',
        rolePolicyReload: '无法安全保存工具策略。请重新选择机器人并加载工具目录；如有草稿，请先复制内容。', rolePolicyExisting: '请先选择已有机器人再编辑，以保留其工具策略。',
        rolePolicyEmptyAllow: '该机器人使用允许列表，必须至少保留一个工具；空列表会允许所有工具。', roleToolsNone: '未勾选',
        roleModel: '模型', roleModelHint: '留在默认就跟随会话的模型。',
        roleModelDefault: '默认模型', roleCapacity: '工作容量',
        roleLoad: '同时处理需求数', roleLoadAuto: '默认', roleLoadHint: '超出的需求在「待开始」排队，等槽位空出来自动开始。留空则跟随设置里的默认并发。',
        roleRunning: '正在进行的需求', roleQueued: '排队中',
        roleNoRunning: '当前没有进行中的需求。', roleSave: '保存机器人',
        roleDelete: '删除机器人', roleSaved: '已保存「{name}」。',
        roleDeleted: '机器人已删除。', roleEmpty: '还没有机器人。在右边填表保存。',
        rolePolicyNone: '全部工具', roleBind: '这个会话的机器人',
        roleUnbind: '不绑定机器人（全部工具）', tabAgents: '会话',
        noAgents: '当前没有运行中的 agent。打开一个会话它就会出现在这里。', pickAgent: '从左边选一个 agent。',
        agentStatus: '状态', agentPreset: '预设',
        agentTeam: '团队', teamOn: '团队开启',
        teamOff: '团队关闭', teamUnknown: '团队未知',
        teamBoard: '团队任务板', noTeamTasks: '这个会话没开 Agent Teams，所以没有团队任务板。',
        teamEnable: '开启团队', teamDisable: '关闭团队',
        teamCreateHint: '团队任务挂在 lead 会话上。在这里建一条，团队里任一会话都能认领。', teamSubject: '任务主题',
        teamCreate: '新建任务', teamClaim: '认领',
        teamComplete: '完成', teamUnavailable: '这个实例没有挂载 Agent Teams，所以这里只能看、不能管。',
        teamHint: '团队任务属于某个 lead 会话；agent 本身的管理仍在 DSH 里，这一页只读。', teamTaskId: '任务',
        teamTaskStatus: '状态', teamTaskOwner: '负责人',
        teamTaskReady: '就绪', sessionShort: '会话',
        events: '事件', dead: '死信',
        pickIssue: '从左边选一条需求。', splitter: '调整左右两栏宽度',
        splitterHint: '拖动调整宽度；双击或按 Home 恢复默认。',
      },
    }

    // ---- styles ----

    let styleElement
    let liveInstalls = 0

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
      if (styleElement !== undefined) return () => releaseStyles()
      styleElement = document.createElement('style')
      styleElement.dataset.plugin = PACKAGE
      styleElement.textContent = `
/* Typography mirrors the shell instead of a private ladder. Steps are the host's
   own: 14/24 body (composer + markdown, riding --dsh-content-font-size from
   Settings → 字号), 14/20 row titles (session list), 13/20 controls (menu items,
   search, buttons), 12/20 meta lines (session list secondary line), 11/17 tags
   (host Tag), 10/16 relative time. Sizes live in the token rule below, which also
   declares the font family; edit them there, not per rule. That rule must list
   every portal root (.wb-panel, .wb-backdrop, .wb-avatar-pop, .wb-avatar-card):
   portalToBody() appends those to document.body, so they are outside .wb-panel and
   their var(--wb-*) lookups would otherwise resolve to nothing. */
.wb-panel,.wb-backdrop,.wb-avatar-pop,.wb-avatar-card{--wb-ui:13px;--wb-ui-lh:20px;--wb-meta:12px;--wb-meta-lh:20px;--wb-tag:11px;--wb-tag-lh:17px;font-family:var(--dsw-font-family);font-size:14px;line-height:20px}
.wb-panel{display:flex;flex-direction:column;height:100%;min-height:0;background:transparent;color:${TEXT}}
.wb-head{display:flex;align-items:center;flex-wrap:wrap;gap:4px 18px;padding:4px 20px;border-bottom:1px solid ${BORDER}}
.wb-head h2{margin:0;font-size:16px;line-height:22px;font-weight:600;overflow-wrap:anywhere;min-width:0}
.wb-head-right{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap;justify-content:flex-end;min-width:0}
.wb-stat{display:inline-flex;align-items:center;gap:3px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%}
.wb-stat b{color:${TEXT};font-weight:600}
.wb-tabs{display:flex;gap:18px;flex-wrap:wrap;min-width:0}
.wb-tab{padding:9px 2px;border:0;border-bottom:2px solid transparent;background:none;color:${MUTED};font:inherit;font-size:14px;line-height:20px;cursor:pointer;white-space:nowrap}
.wb-tab:hover{color:${TEXT}}
.wb-tab[data-on="true"]{border-bottom-color:${ACCENT};color:${TEXT};font-weight:600}
.wb-toolbar{display:flex;align-items:center;gap:10px;padding:8px 16px 10px;flex-wrap:wrap;border-bottom:1px solid ${BORDER}}
.wb-seg{display:inline-flex;align-items:center;gap:2px;padding:4px;border:0;border-radius:10px;background:${HOVER};min-width:0;overflow:auto;max-width:100%}
.wb-seg-item{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border:0;border-radius:7px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-ui);line-height:20px;font-weight:500;cursor:pointer;white-space:nowrap}
/* The count is a quiet suffix, not a second label: it inherits the item's ink
   (muted, or primary when selected) and only steps down in weight/size. */
.wb-seg-count{font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-variant-numeric:tabular-nums;opacity:.75}
.wb-seg-item[data-on=true] .wb-seg-count{opacity:.9}
/* The seg track already sits on the hover ink, so an unselected item hover
   paints the same translucent ink again: the two washes stack to roughly
   12–15% ink and read as a darker pill in both themes. Deliberately no
   shadow — the selected pill stays the only raised surface. */
.wb-seg-item:hover{background:${HOVER};color:${TEXT}}
.wb-seg-item[data-on=true]{background:${RAISED};color:${TEXT};box-shadow:var(--dsw-elevation-soft,0 1px 2px rgba(0,0,0,.14))}
.wb-toolbar-end{display:flex;align-items:center;gap:8px;margin-left:auto;min-width:0}
.wb-search-wrap{display:inline-flex;align-items:center;gap:5px;padding:0 8px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE};color:${MUTED};box-sizing:border-box;min-width:0}
.wb-search-wrap:focus-within{border-color:${ACCENT}}
.wb-search{width:160px;border:0;outline:none;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);padding:5px 0;min-width:0}
.wb-search::placeholder{color:${MUTED}}
.wb-density{border:1px solid ${BORDER};background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);padding:5px 9px;border-radius:8px;cursor:pointer;white-space:nowrap}
.wb-density:hover{background:${HOVER};color:${TEXT}}
.wb-quick{display:inline-flex;align-items:center;margin-right:4px}
.wb-quick-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:1px solid ${BORDER};border-radius:7px;background:${SURFACE};color:${MUTED};cursor:pointer;padding:0}
.wb-quick-btn:hover{background:${HOVER};color:${TEXT};border-color:${ACCENT}}
.wb-event-group{margin:0}
.wb-event-group>summary{display:flex;align-items:center;gap:7px;cursor:pointer;list-style:none;padding:5px 2px;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-event-group>summary::-webkit-details-marker{display:none}
.wb-event-group>summary:hover{color:${TEXT}}
.wb-event-group[open]>summary{color:${TEXT}}
.wb-panel[data-density=compact] .wb-row{padding-top:5px;padding-bottom:5px}
.wb-panel[data-density=compact] .wb-row-meta{margin-top:3px}
.wb-panel[data-density=compact] .wb-row-title{-webkit-line-clamp:1}
.wb-select-wrap{position:relative;display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid ${BORDER};border-radius:9px;background:${RAISED};color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);box-sizing:border-box}
.wb-select-wrap>span{flex:none}
.wb-select-wrap select{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);padding:1px 16px 1px 0;cursor:pointer;max-width:220px;min-width:0;text-overflow:ellipsis}
.wb-select-wrap::after{content:'▾';position:absolute;right:7px;pointer-events:none;color:${MUTED};font-size:10px;line-height:16px}
.wb-select-wrap:focus-within{outline:2px solid rgba(88,166,255,.4);outline-offset:1px}
.wb-recent{display:inline-flex;align-items:center;gap:4px;min-width:0}
.wb-recent-item{max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 9px;border:1px solid ${BORDER};border-radius:8px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-ui);line-height:20px;cursor:pointer;box-sizing:border-box}
.wb-recent-item:hover{background:${HOVER};color:${TEXT}}
.wb-project{position:relative;display:inline-flex;min-width:0}
.wb-project-trigger{display:inline-flex;align-items:center;gap:6px;max-width:230px;padding:4px 9px;border:1px solid ${BORDER};border-radius:9px;background:${RAISED};color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:20px;cursor:pointer;box-sizing:border-box}
.wb-project-trigger:hover,.wb-project-trigger[aria-expanded=true]{background:${HOVER}}
.wb-project-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.wb-caret{flex:none;color:${MUTED};font-size:10px;line-height:16px}
.wb-project-menu{position:absolute;top:100%;right:0;z-index:60;min-width:210px;padding-top:6px}
.wb-project-menu-inner{max-height:320px;overflow:auto;padding:4px;background:${SURFACE};border:1px solid ${BORDER};border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);box-sizing:border-box}
.wb-project-item{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:20px;text-align:left;cursor:pointer}
.wb-project-item:hover{background:${HOVER}}
.wb-project-item[data-on=true]{background:${SELECTED};font-weight:600}
.wb-project-item-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-project-count{margin-left:auto;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:400}
.wb-body{flex:1;overflow:hidden;display:flex;min-height:0;padding-top:8px}
.wb-list{container-type:inline-size;flex:none;width:38%;min-width:240px;max-width:calc(100% - 240px);box-sizing:border-box;overflow-y:auto;overflow-x:hidden;padding:0 6px 14px;overscroll-behavior:contain}
.wb-split{flex:none;position:relative;width:9px;margin:0 -4px;cursor:col-resize;touch-action:none}
.wb-split::before{content:'';position:absolute;top:0;bottom:0;left:4px;width:1px;background:${BORDER}}
.wb-split:hover::before,.wb-split:focus-visible::before,.wb-split[data-drag=true]::before{left:3px;width:3px;background:${ACCENT}}
.wb-split:focus-visible{outline:none}
.wb-row{display:block;box-sizing:border-box;width:100%;text-align:left;padding:10px;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;font:inherit;cursor:pointer;margin-bottom:2px}
.wb-row:hover{background:${HOVER};border-color:${BORDER}}
.wb-row[data-active=true]{background:${SELECTED};border-color:${BORDER};box-shadow:inset 2px 0 0 ${ACCENT}}
.wb-row-head{display:flex;align-items:flex-start;gap:9px;min-width:0}
.wb-row-title{flex:1 1 auto;min-width:0;font-weight:400;font-size:14px;line-height:20px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.wb-row-side{flex:none;display:flex;align-items:center;margin-left:auto;min-height:22px}
.wb-row-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;font-size:var(--wb-meta);line-height:20px;color:${MUTED};min-width:0}
.wb-meta-item{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums;color:${MUTED};white-space:nowrap}
.wb-meta-item svg{opacity:.7}
.wb-assign-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;box-sizing:border-box;border:1px dashed ${BORDER};border-radius:50%;color:${MUTED};cursor:pointer;flex:none}
.wb-assign-wrap:hover{border-color:${ACCENT};color:${ACCENT};background:${HOVER}}
.wb-assign-wrap select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;margin:0}
.wb-assign-plus{font-size:16px;line-height:1;font-weight:500;pointer-events:none;transform:translateY(-.5px)}
.wb-detail{container-type:inline-size;flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.wb-detail-head{flex:none;padding:10px 20px 12px;border-bottom:1px solid ${BORDER};background:transparent}
.wb-crumb{display:flex;align-items:center;gap:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};min-width:0}
.wb-crumb-project{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:45ch}
.wb-title{font-size:18px;line-height:26px;font-weight:600;margin:4px 0 8px;overflow-wrap:anywhere;color:${TEXT}}
.wb-detail-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};min-width:0}
.wb-detail-scroll{flex:1;min-height:0;overflow:auto;padding:14px 20px 20px;overscroll-behavior:contain}
.wb-detail-body{flex:1;min-height:0;overflow:auto;padding:14px 20px 20px}
.wb-detail-foot{flex:none;border-top:1px solid ${BORDER};padding:10px 16px 12px;background:var(--dsw-alias-bg-base,transparent)}
.wb-table{width:100%;border-collapse:collapse;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);margin:8px 0}
.wb-table th{text-align:left;font-weight:500;color:${MUTED};padding:4px 8px;border-bottom:1px solid ${BORDER}}
.wb-table td{padding:4px 8px;border-bottom:1px solid ${BORDER}}
.wb-pill{display:inline-flex;align-items:center;gap:5px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 8px;border-radius:999px;background:${RAISED};color:${MUTED};white-space:nowrap;max-width:100%}
.wb-pill[data-dot=true]::before{content:'';flex:none;width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.9}
.wb-pill[data-tone=neutral]{background:rgba(127,127,127,.14);color:${MUTED}}
.wb-pill[data-tone=info]{background:rgba(88,166,255,.16);color:var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-pill[data-tone=warn]{background:rgba(210,153,34,.18);color:var(--dsw-alias-state-warn-primary,#b45309)}
.wb-pill[data-tone=danger]{background:rgba(229,83,75,.16);color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-pill[data-tone=review]{background:rgba(163,113,247,.18);color:var(--dsw-alias-state-review-primary,#7c3aed)}
.wb-pill[data-tone=success]{background:rgba(63,185,80,.16);color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-pill[data-tone=muted]{background:rgba(127,127,127,.12);color:${MUTED}}
.wb-label{display:inline-flex;align-items:center;gap:4px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 7px;border-radius:5px;border:1px solid ${BORDER};color:${MUTED};background:transparent;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-tag{display:inline-flex;align-items:center;gap:3px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 7px;border-radius:999px;border:1px dashed ${BORDER};color:${MUTED};max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-card{border:1px solid ${BORDER};border-radius:10px;padding:12px 14px;margin:12px 0;background:${RAISED}}
.wb-settings{flex:1 1 auto;min-width:0;overflow:auto;padding:14px 18px 28px}
.wb-settings>.wb-card{max-width:760px}
.wb-settings .wb-actions{margin-top:4px}
.wb-settings .wb-settings-scope{margin:10px 0 12px;flex-wrap:wrap}
.wb-field-head{display:flex;align-items:center;gap:6px;min-width:0}
.wb-field-name{font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT};font-weight:500}
.wb-field-help{margin:0;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-settings-custom{margin-left:auto}
.wb-reset{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-meta);line-height:1;cursor:pointer}
.wb-reset:hover{color:${TEXT};background:${HOVER}}
.wb-check{display:inline-flex;align-items:center;gap:8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT}}
.wb-check input{width:auto;margin:0;padding:0}
.wb-card-title{font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600;color:${TEXT};margin:0 0 6px}
.wb-card h3{margin:0 0 4px;font-size:14px;line-height:20px;font-weight:600}
.wb-card p{margin:0 0 8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-empty{padding:22px;color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-pick{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;height:100%;padding:24px;color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);text-align:center}
.wb-body-empty{display:block;overflow:auto}
.wb-empty-card{max-width:560px;margin:34px auto;border:1px dashed ${BORDER};border-radius:12px;padding:18px 20px}
.wb-empty-card h3{margin:0 0 6px;font-size:16px;line-height:22px;color:${TEXT}}
.wb-steps{margin:10px 0 14px;padding-left:18px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-steps li{margin-bottom:5px}
.wb-issue-body{background:${RAISED};padding:14px 16px;margin:0 0 14px;max-width:820px}
.wb-issue-body[data-editable=true]{cursor:text;border-radius:8px}
.wb-issue-body[data-editable=true]:hover{background:${HOVER}}
.wb-issue-body[data-editable=true]:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.wb-issue-edit{display:block;box-sizing:border-box;width:100%;min-height:120px;margin:0 0 10px;padding:12px 14px;border:1px solid ${ACCENT};border-radius:8px;background:${SURFACE};color:${TEXT};font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));resize:vertical}
.wb-issue-edit-foot{display:flex;align-items:center;gap:8px;margin:0 0 14px}
.wb-issue-edit-hint{margin-left:auto;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-issue-edit-error{margin:0 0 10px;color:var(--dsw-alias-state-error-primary,#dc2626);font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-md{font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));overflow-wrap:anywhere;color:${TEXT}}
.wb-md>:first-child{margin-top:0}
.wb-md>:last-child{margin-bottom:0}
.wb-md p{margin:0 0 9px}
.wb-md h1,.wb-md h2,.wb-md h3,.wb-md h4,.wb-md h5,.wb-md h6{margin:14px 0 6px;font-weight:700;line-height:1.32;color:${TEXT}}
.wb-md h1{font-size:calc(21px + var(--dsh-content-font-delta,0px));line-height:calc(30px + var(--dsh-content-font-delta,0px))}
.wb-md h2{font-size:calc(19px + var(--dsh-content-font-delta,0px));line-height:calc(28px + var(--dsh-content-font-delta,0px))}
.wb-md h3{font-size:calc(18px + var(--dsh-content-font-delta,0px));line-height:calc(26px + var(--dsh-content-font-delta,0px))}
.wb-md h4,.wb-md h5,.wb-md h6{font-size:var(--dsh-content-font-size,14px);font-weight:600;line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.wb-md ul,.wb-md ol{margin:0 0 9px;padding-left:20px}
.wb-md li{margin:2px 0}
.wb-md code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:calc(12px + var(--dsh-code-font-delta,0px));line-height:calc(19px + var(--dsh-code-font-delta,0px));background:rgba(127,127,127,.14);padding:1px 5px;border-radius:4px}
.wb-md pre{margin:0 0 10px;padding:10px 12px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE};overflow:auto}
.wb-md pre code{background:transparent;padding:0;font-size:var(--dsh-code-font-size,11px);line-height:calc(19px + var(--dsh-code-font-delta,0px));white-space:pre}
.wb-md blockquote{margin:0 0 10px;padding:2px 0 2px 12px;border-left:3px solid ${BORDER};color:${MUTED}}
.wb-md hr{border:0;border-top:1px solid ${BORDER};margin:14px 0}
.wb-md a{color:${ACCENT};text-decoration:none}
.wb-md a:hover{text-decoration:underline}
.wb-md table{border-collapse:collapse;margin:0 0 10px;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(22px + var(--dsh-content-font-delta-secondary,0px))}
.wb-md th,.wb-md td{border:1px solid ${BORDER};padding:4px 8px;text-align:left}
.wb-section-title{display:flex;align-items:center;gap:8px;margin:16px 0 8px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${MUTED}}
.wb-timeline{max-width:820px;display:flex;flex-direction:column;gap:8px}
.wb-comment{border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};padding:10px 12px}
.wb-comment[data-actor=human]{border-left:3px solid var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-comment[data-actor=agent]{border-left:3px solid var(--dsw-alias-state-success-primary,#16a34a)}
.wb-comment-head{display:flex;align-items:center;gap:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};margin-bottom:5px}
.wb-comment-actor{color:${TEXT};font-weight:600}
.wb-comment-link{margin-left:auto;min-width:0}
.wb-session-link{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;font-size:inherit;line-height:inherit;cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;min-width:0}
.wb-session-link:hover{color:${ACCENT};text-decoration-style:solid}
.wb-session-link svg{flex:none;opacity:.65}
.wb-session-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:34ch}
.wb-pill .wb-session-label{max-width:26ch}
.wb-review-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.wb-review-foot .wb-hint{min-width:0;flex:1 1 180px}
.wb-event{display:flex;align-items:flex-start;gap:8px;padding:3px 2px;font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh)}
.wb-event-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:${RAISED};color:${MUTED}}
.wb-event-body{min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.wb-event-body b{color:${TEXT};font-weight:600}
.wb-event-body .wb-pill{font-size:var(--wb-tag);padding:0 6px}
.wb-devtag{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-tag);line-height:var(--wb-tag-lh);color:${MUTED}}
.wb-callout{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid ${BORDER};border-radius:8px;background:${RAISED};font-size:var(--wb-ui);color:${MUTED};margin:0 0 12px;line-height:var(--wb-ui-lh)}
.wb-callout b{color:${TEXT};font-weight:600}
.wb-callout[data-tone=warn]{border-color:rgba(210,153,34,.38);background:rgba(210,153,34,.08)}
.wb-avatar{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;font-size:12px;font-weight:600;line-height:1;user-select:none}
.wb-actor-dot{flex:none;width:7px;height:7px;border-radius:50%;display:inline-block;background:${MUTED}}
.wb-actor-dot[data-actor=human]{background:var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-actor-dot[data-actor=agent]{background:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-form{display:flex;flex-direction:column;gap:6px}
.wb-form textarea,.wb-form input,.wb-form select{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid ${BORDER};background:${SURFACE};color:inherit;font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);resize:vertical}
.wb-form textarea:focus,.wb-form input:focus{outline:2px solid rgba(88,166,255,.35);outline-offset:0}
.wb-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.wb-btn{padding:5px 11px;border-radius:7px;border:1px solid ${BORDER};background:${RAISED};color:inherit;font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:500;cursor:pointer;white-space:nowrap}
.wb-btn:hover{background:${HOVER}}
.wb-btn[data-primary=true]{background:${ACCENT};border-color:transparent;color:#fff}
.wb-btn[data-primary=true]:hover{filter:brightness(1.08)}
.wb-btn[data-tone=muted]{background:transparent;color:${MUTED}}
.wb-btn[data-tone=muted]:hover{color:${TEXT};background:${HOVER}}
.wb-btn:disabled{opacity:.5;cursor:default}
.wb-hint{font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh);margin:0}
.wb-composer{display:flex;flex-direction:row;align-items:flex-end;gap:8px;border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};padding:8px 10px}
.wb-composer textarea{flex:1 1 auto;width:auto;min-width:0;box-sizing:border-box;border:0;background:transparent;color:${TEXT};font-family:var(--dsw-font-family);font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));resize:none;outline:none;min-height:calc(24px + var(--dsh-content-font-delta,0px) + 4px);max-height:160px;padding:2px}
.wb-composer textarea::placeholder{color:${MUTED}}
@media (pointer:coarse){.wb-composer textarea{font-size:max(16px,var(--dsh-content-font-size,14px))}}
.wb-composer-foot{display:flex;align-items:center;flex:none;gap:8px;padding-bottom:1px}
.wb-composer-foot .wb-actions{flex-wrap:nowrap}
.wb-review{display:flex;flex-direction:column;gap:7px;margin-bottom:8px;padding:8px 10px 9px;border:1px solid rgba(210,153,34,.4);border-radius:10px;background:rgba(210,153,34,.07);box-shadow:inset 3px 0 0 rgba(210,153,34,.8)}
.wb-review .wb-composer{border-color:rgba(210,153,34,.28)}
.wb-review-need{flex:none;padding:0 7px;border-radius:999px;background:rgba(210,153,34,.16);color:#8a5a00;font-size:var(--wb-tag);font-weight:600;line-height:var(--wb-tag-lh)}
.wb-review-hint{font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh)}
.wb-review-head{display:flex;align-items:center;gap:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${TEXT};min-width:0;padding:0 2px}
.wb-role{display:flex;flex-direction:column;gap:2px}
.wb-field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-field>span{font-size:var(--wb-meta);color:${MUTED}}
.wb-field input,.wb-field select,.wb-field textarea{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid ${BORDER};background:${SURFACE};color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);resize:vertical}
.wb-field input:focus,.wb-field select:focus,.wb-field textarea:focus{outline:2px solid rgba(88,166,255,.35);outline-offset:0;border-color:${ACCENT}}
.wb-field select{appearance:auto;cursor:pointer}
.wb-field.wb-check{flex-direction:row;align-items:center;gap:8px}
.wb-field.wb-check input{width:auto;margin:0;padding:0}
.wb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 14px}
.wb-subhead{margin:12px 0 6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${TEXT}}
.wb-role-avatar{cursor:default}
.wb-avatar-empty{border:1px dashed ${BORDER};background:transparent}
.wb-avatar-edit{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.wb-avatar-pick{position:relative;flex:none;padding:0;border:0;background:none;cursor:pointer;border-radius:50%;line-height:0}
.wb-avatar-pick:focus-visible{outline:2px solid rgba(88,166,255,.55);outline-offset:2px}
.wb-avatar-badge{position:absolute;right:-3px;bottom:-3px;display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;border-radius:50%;background:${ACCENT};color:#fff;border:1.5px solid ${SURFACE};box-sizing:border-box}
.wb-avatar-pop-backdrop{position:fixed;inset:0;z-index:1290}
.wb-avatar-pop{position:fixed;z-index:1300;box-sizing:border-box;padding:10px;border:1px solid ${BORDER};border-radius:12px;background:${SURFACE};box-shadow:0 14px 36px rgba(0,0,0,.3);color:${TEXT}}
.wb-avatar-pop-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600}
.wb-avatar-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:4px}
.wb-avatar-choice{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1;padding:0;border:1px solid transparent;border-radius:9px;background:transparent;font-size:19px;line-height:1;cursor:pointer}
.wb-avatar-choice:hover{background:${HOVER}}
.wb-avatar-choice[data-on=true]{border-color:${ACCENT};background:rgba(88,166,255,.14)}
.wb-avatar-pop-foot{display:flex;justify-content:flex-end;margin-top:8px;padding-top:8px;border-top:1px solid ${BORDER}}
.wb-avatar-card{position:fixed;z-index:1200;box-sizing:border-box;padding:10px 12px;border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};box-shadow:0 10px 28px rgba(0,0,0,.28);pointer-events:none;color:${TEXT};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-avatar-card-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.wb-avatar-card-title{min-width:0}
.wb-avatar-card-title b{display:block;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-avatar-card-id{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-tag);line-height:var(--wb-tag-lh);color:${MUTED};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-avatar-card-row{display:flex;gap:10px;justify-content:space-between;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-avatar-card-row b{color:${TEXT};font-weight:500;text-align:right;min-width:0;overflow-wrap:anywhere}
.wb-avatar-card-prompt{margin-top:6px;padding-top:6px;border-top:1px solid ${BORDER};color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.wb-owner{padding-left:2px}
.wb-role-line{flex:1 1 auto;min-width:0;overflow:hidden}
.wb-role-name{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-role-list{list-style:none;margin:0 0 4px;padding:0;display:flex;flex-direction:column;gap:4px}
.wb-role-list li{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:7px;background:${SURFACE};border:1px solid ${BORDER};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-role-list-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-role-toolbar{display:flex;gap:8px;justify-content:flex-end;margin:6px 0}
.wb-dot{flex:none;width:6px;height:6px;border-radius:50%;background:${MUTED};opacity:.6}
.wb-dot[data-tone=live]{background:var(--dsw-alias-state-success-primary,#16a34a);opacity:1}
.wb-checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:4px 10px;max-height:260px;overflow:auto;padding:8px;border:1px solid ${BORDER};border-radius:9px;background:${SURFACE}}
.wb-check{display:flex;align-items:center;gap:6px;min-width:0;padding:3px 6px;border-radius:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};cursor:pointer}
.wb-check>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-check:hover{background:${HOVER}}
.wb-check[data-on=true]{color:${TEXT};font-weight:600}
.wb-check input{cursor:pointer;margin:0}
.wb-notice{margin:8px 16px 0;padding:7px 10px;border-radius:8px;border:1px solid ${BORDER};background:${RAISED};color:${TEXT};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-radio{display:flex;gap:8px;flex-wrap:wrap}
.wb-radio label{display:flex;align-items:flex-start;gap:6px;padding:7px 9px;border:1px solid ${BORDER};border-radius:8px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);cursor:pointer;flex:1;min-width:180px}
.wb-radio label[data-on=true]{border-color:rgba(88,166,255,.55);background:rgba(88,166,255,.08)}
.wb-radio small{display:block;color:${MUTED};font-size:var(--wb-tag);line-height:var(--wb-tag-lh)}
.wb-error{color:var(--dsw-alias-state-error-primary,#dc2626);padding:8px 16px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-backdrop{position:fixed;inset:0;z-index:1000;display:flex;justify-content:flex-end;background:rgba(15,23,42,.38);backdrop-filter:blur(2px)}
.wb-drawer{display:flex;flex-direction:column;width:min(520px,94vw);height:100%;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fff);border-left:1px solid ${BORDER};box-shadow:-12px 0 32px rgba(15,23,42,.18);animation:wb-slide .18s ease-out}
.wb-drawer-head{display:flex;align-items:center;gap:8px;padding:14px 20px;border-bottom:1px solid ${BORDER};flex:none}
.wb-drawer-head h3{margin:0;font-size:16px;line-height:22px;font-weight:600}
.wb-drawer-head .wb-btn{margin-left:auto;padding:2px 8px;font-size:16px;line-height:1.2;border-color:transparent;background:transparent;color:${MUTED}}
.wb-drawer-head .wb-btn:hover{background:${HOVER};color:${TEXT}}
.wb-drawer-body{flex:1;min-height:0;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:0}
.wb-drawer-foot{flex:none;display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid ${BORDER}}
.wb-drawer .wb-field{margin-bottom:14px}
.wb-drawer .wb-hint{color:${MUTED}}
@keyframes wb-slide{from{transform:translateX(20px);opacity:.5}to{transform:translateX(0);opacity:1}}
.wb-btn:focus-visible,.wb-seg-item:focus-visible,.wb-tab:focus-visible,.wb-row:focus-visible,.wb-assign-wrap:focus-within{outline:2px solid rgba(88,166,255,.55);outline-offset:1px}
@media (prefers-reduced-motion:reduce){.wb-drawer{animation:none}}
@media (max-width:760px){.wb-head{padding:4px 14px}.wb-toolbar{padding-left:14px;padding-right:14px}.wb-detail-head,.wb-detail-scroll{padding-left:14px;padding-right:14px}}
@container (max-width:380px){.wb-role-pills{display:none}}
@container (max-width:340px){.wb-owner-name{display:none}}
`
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

    function readCompose(storage) {
      try {
        if (storage === undefined || storage === null) return { composing: false, title: '', body: '', workspace: '', assignee: '' }
        const parsed = JSON.parse(storage.getItem(COMPOSE_KEY) ?? '{}')
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { composing: false, title: '', body: '', workspace: '', assignee: '' }
        return {
          composing: parsed.composing === true,
          title: textOf(parsed.title),
          body: textOf(parsed.body),
          workspace: textOf(parsed.workspace),
          assignee: textOf(parsed.assignee),
        }
      } catch {
        return { composing: false, title: '', body: '', workspace: '', assignee: '' }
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
        const composing = state?.composing === true
        if (!composing && title === '' && body === '') return
        storage.setItem(COMPOSE_KEY, JSON.stringify({ composing, title, body, workspace, assignee }))
      } catch {}
    }

    /** Tab ids the panel can be on; a stale stored value falls back to `req`. */
    const TABS = Object.freeze(['req', 'roles', 'settings'])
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
          model: textOf(parsed.model),
          load: Number.isFinite(Number(parsed.load)) && Number(parsed.load) >= 1 ? Math.floor(Number(parsed.load)) : '',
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
        // An old HMR copy must never erase a newer copy's draft.
        if (id === '' && name === '' && prompt === '') return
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
          model: textOf(draft.model),
          load: Number.isFinite(Number(draft.load)) && Number(draft.load) >= 1 ? Math.floor(Number(draft.load)) : '',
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
          panel.set({ roleDraft: { id: '', name: '', avatar: '', prompt: '', ...roleDraftPolicy(null, panel.get().tools ?? []), model: '', load: '' }, roleId: '', notice: t('roleDeleted') })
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
        typeof next?.issueId === 'string' && next.issueId !== '' ? next.issueId : null,
        tabOf(next?.tab),
        next?.roleDraft ?? null,
      ])
    }
    function persistDraftState(next, storage = panelStorage(), previous = {}) {
      const compose = value => JSON.stringify([value?.composing, value?.newTitle, value?.newBody, value?.newWorkspace, value?.newAssignee])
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
    let state = {
      open: false,
      tab: restoreSelection.tab,
      roles: [],
      roleId: restoreRoleDraft === null ? '' : restoreRoleDraft.id,
      roleDraft: restoreRoleDraft ?? { id: '', name: '', avatar: '', prompt: '', ...roleDraftPolicy(null, []), model: '', load: '' },
      tools: [],
      models: [],
      catalog: false,
      roleError: undefined,
      notice: undefined,
      agents: [],
      sessionId: '',
      team: undefined,
      issueId: restoreSelection.issueId,
      issues: [],
      projects: [],
      workspaceOptions: [],
      issue: undefined,
      comments: [],
      decisions: [],
      status: undefined,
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
        prompt: '你是大总管：负责接住所有需求、判断优先级、指派给合适的角色、跟踪进度并在需求验收后推动收尾。先读需求再动手；需要别人干活时用工作台工具派单，不要自己闷头改代码。',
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
     * Why this requirement is waiting on a human, or null when it is not.
     *
     * `blocked` and `awaiting_acceptance` are explicit human steps. `in_progress`
     * only is not: the follow-up session owns it — unless that session is missing,
     * gone, or went idle without submitting, in which case nothing will move it
     * again (the host only re-creates sessions that vanished from `agents.list()`,
     * and an idle session is still listed).
     */
    function needsMeReason(issue, agents, now = Date.now()) {
      if (issue === undefined || issue === null) return null
      if (issue.state === 'blocked') return 'blocked'
      if (issue.state === 'awaiting_acceptance') return 'review'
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

    const GLYPH_PATHS = {
      comment: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      bolt: ['M13 2 3 14h9l-1 8 10-12h-9l1-8z'],
      tag: ['M20.59 13.41 12 22l-9-9V4a2 2 0 0 1 2-2h9l8.59 8.59a2 2 0 0 1 0 2.82z', 'M7.5 7.5h.01'],
      folder: ['M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'],
      search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35'],
      close: ['M18 6 6 18', 'M6 6l12 12'],
      send: ['m22 2-7 20-4-9-9-4z', 'M22 2 11 13'],
      check: ['M20 6 9 17l-5-5'],
      alert: ['M12 9v4', 'M12 17h.01', 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'],
      clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
      branch: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'],
      edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
    }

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

    /** Delivery tiers are noise in a timeline; two or more become one row. */
    const QUIET_LEVELS = new Set(['L2', 'L3', 'L4'])

    function groupActivity(items) {
      const out = []
      for (const item of Array.isArray(items) ? items : []) {
        const quiet = item.kind === 'decision'
          && item.decision !== undefined
          && item.decision.suppressed !== true
          && QUIET_LEVELS.has(item.decision.level)
        const last = out[out.length - 1]
        if (quiet && last !== undefined && last.kind === 'group' && last.level === item.decision.level) {
          last.items.push(item)
          continue
        }
        if (quiet) {
          out.push({ kind: 'group', key: 'g:' + item.key, level: item.decision.level, items: [item] })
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

    let refreshGeneration = 0
    let issueGeneration = 0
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
        // The catalog is best-effort: a host that predates these two RPCs, or
        // one without an llm service, must still render the rest of the panel.
        const catalog = current.catalog === true
          ? { tools: current.tools ?? [], models: current.models ?? [] }
          : {
            tools: await callRpc(remote.tools()).then(result => result.items).catch(() => []),
            models: await callRpc(remote.models()).then(result => result.items).catch(() => []),
          }
        const missing = ROLE_SEEDS.filter(seed => !roles.items.some(role => role.id === seed.id))
        if (missing.length > 0 && seeded === false) {
          seeded = true
          for (const seed of missing) await botRpc(remote, 'botSave', 'roleSave', seed.id, seed.name, seed.prompt, '', '', '')
          roles = await botRpc(remote, 'bots', 'roles')
        }
        if (!isCurrent()) return false
        panel.set({
          issues: list.items,
          projects: projects.items,
          workspaceOptions,
          agents: agents.items,
          roles: roles.items,
          tools: catalog.tools,
          models: catalog.models,
          ...(!current.catalog && panel.get().roleDraft?.originalPolicy?.id === '' && panel.get().roleDraft.toolsChanged !== true
            ? { roleDraft: { ...panel.get().roleDraft, allow: selectedTools(panel.get().roleDraft.originalPolicy, catalog.tools) } }
            : {}),
          catalog: true,
          status,
          dev: status.dev === true,
          busy: false,
        })
        return true
      } catch (error) {
        if (isCurrent()) panel.set({ busy: false, error: `${t('failed')}: ${messageOf(error)}` })
        return false
      }
    }

    async function openIssue(remote, t, issueId) {
      const generation = ++issueGeneration
      panel.set({ issueId, issue: undefined, busy: true, error: undefined })
      const isCurrent = () => generation === issueGeneration && panel.get().issueId === issueId
      try {
        const view = await callRpc(remote.getIssue(issueId))
        if (isCurrent()) panel.set({ issue: view.issue, comments: view.comments, decisions: view.decisions, busy: false })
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

    async function reopenSelection(remote, t) {
      const issueId = panel.get().issueId
      if (!await refresh(remote, t)) return
      if (issueId === null || panel.get().issueId !== issueId) return
      await openIssue(remote, t, issueId)
    }

    function WorkbenchPage(props) {
      // The shell mounts the page only while its sidebar row is selected.
      React.useEffect(() => {
        void reopenSelection(props.remote, props.t)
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
          [['req', t('issues')], ['roles', t('tabRoles')], ['settings', t('tabSettings')]].map(([key, label]) => h('button', {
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
      if (title === '' || (needsWorkspace && state.newWorkspace === '')) return
      const selection = panel.get().issueId
      const project = panel.get().project
      const generation = issueGeneration
      const selectionRevision = panel.selectionRevision()
      panel.set({ busy: true, error: undefined })
      try {
        let created
        try {
          created = await callRpc(remote.createIssue(title, state.newBody, state.newWorkspace ?? '', assignee, autoAssign))
        } catch (error) {
          // A host that has not reloaded `wire.js` yet takes four arguments.
          // "Automatic assignment" and a named role mean exactly the same thing
          // there, so they degrade; "no agent" has no four-argument spelling, and
          // quietly turning it into automatic assignment would ignore what the
          // human picked.
          if (!staleCreateSignature(error)) throw error
          if (!autoAssign) {
            panel.set({ busy: false, error: t('composeHeldNeedsRestart') })
            return
          }
          created = await callRpc(remote.createIssue(title, state.newBody, state.newWorkspace ?? '', assignee))
        }
        persistCompose(panelStorage(), undefined, true)
        panel.set({
          composing: false,
          newTitle: '',
          newBody: '',
          newAssignee: '',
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
      const roles = Array.isArray(state.roles) ? state.roles : []
      // With no workspace to name, the host falls back to its configured cwd, so
      // an empty picker must not block the human from filing the requirement.
      const needsWorkspace = options.length > 0
      const close = () => {
        persistCompose(panelStorage(), panel.get(), true)
        panel.set({ composing: false, newTitle: '', newBody: '', newAssignee: '' })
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
          h('span', null, t(needsWorkspace ? 'composeFieldWorkspace' : 'composeFieldWorkspaceOptional')),
          options.length === 0
            ? h('span', { className: 'wb-hint' }, t('composeNoWorkspace'))
            : h('select', {
              value: state.newWorkspace ?? '',
              onChange: event => panel.set({ newWorkspace: event.target.value }),
            },
            options.map(project => h('option', {
              key: projectKey(project),
              value: projectKey(project),
            }, projectTitle(t, project))))),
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

    function IssueRow({ t, issue, active, attention, onOpen, roles, onAssign, hideProject, issues, tools, quick, onQuick }) {
      const owner = issue.assignee === null || issue.assignee === undefined ? null : issue.assignee
      const ownerRole = owner === null ? undefined : roles.find(role => role.id === owner)
      const canAssign = owner === null && (issue.state === 'pool' || issue.state === 'open') && roles.length > 0
      // Only the invisible worker failures need a badge; blocked/review already
      // read from the state pill, so repeating them would just add noise.
      const attentionLabel = attention === 'ended'
        ? t('sessionEnded')
        : attention === 'idle'
        ? t('sessionIdle')
        : attention === 'unbound'
        ? t('noWorkerSession')
        : null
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
      h('div', { className: 'wb-row-head' },
        h('div', { className: 'wb-row-title', title: issue.title }, issue.title),
        h('div', { className: 'wb-row-side' },
          quick === undefined
            ? null
            : h('span', { className: 'wb-quick' },
              h('button', {
                type: 'button',
                className: 'wb-quick-btn',
                title: quick === 'accept' ? t('quickAccept') : t('quickUnblock'),
                'aria-label': quick === 'accept' ? t('quickAccept') : t('quickUnblock'),
                onClick: event => { event.stopPropagation(); onQuick(quick, issue.id) },
                onKeyDown: event => event.stopPropagation(),
              }, h(Glyph, { name: quick === 'accept' ? 'check' : 'bolt', size: 13 }))),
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
              .concat(roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))))
            : owner === null
            ? null
            : h(RoleAvatar, {
              t,
              role: ownerRole ?? { id: owner, name: owner, avatar: '' },
              issues,
              tools,
            }))),
      h('div', { className: 'wb-row-meta' },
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
            title: `${t('filterNeedsMe')}: ${attentionLabel}`,
          }, attentionLabel),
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
        issue.labels.map(label => h('span', { key: label, className: 'wb-tag' }, `#${label}`))))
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

    function DecisionRow({ t, decision, shell }) {
      const blocked = decision.suppressed === null || decision.suppressed === undefined ? null : decision.suppressed
      const live = typeof decision.sessionId === 'string' && decision.sessionId !== ''
      const target = decision.mode === 'none' || decision.mode === undefined
        ? t('targetNone')
        : decision.mode === 'fresh'
        ? `${t('targetFresh')}${typeof decision.preset === 'string' ? ` · ${decision.preset}` : ''}`
        : h('span', null, t('targetSession'), ' ', live ? h(SessionRef, { t, shell, sessionId: decision.sessionId }) : t('unknownSession'))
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
      for (const item of state.issues ?? []) {
        const reason = needsMeReason(item, state.agents)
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

    function PageBody(props) {
      const t = props.t
      const state = usePanel()
      const remote = props.remote
      const shell = props.shell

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

      /** Human verdict: accept finishes it, reject reopens the work with the note. */
      const review = async verdict => {
        if (state.issueId === null) return
        panel.set({ busy: true, error: undefined })
        try {
          await callRpc(remote.reviewIssue(state.issueId, verdict, draftEntry(state.issueId).r.trim()))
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
      async function acceptFromRow(issueId) {
        panel.set({ busy: true, error: undefined, notice: undefined })
        try {
          await callRpc(remote.reviewIssue(issueId, 'accept', ''))
          await refresh(remote, t)
          panel.set({ busy: false, notice: t('acceptNotice') })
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
        if (action === 'accept') void acceptFromRow(issueId)
        else void unblockFromRow(issueId)
      }
      const quickOf = item => filter !== 'needs_me'
        ? undefined
        : item.state === 'awaiting_acceptance' ? 'accept' : item.state === 'blocked' ? 'unblock' : undefined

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

      // A Ready requirement is either about to start or parked behind a busy
      // owner; say which, otherwise it looks stuck.
      const queueCallout = issue !== undefined && issue.state === 'ready'
        ? (() => {
          const owner = issue.assignee ?? ''
          const role = state.roles.find(item => item.id === owner)
          const limit = role?.load ?? 3
          const running = state.issues.filter(item => item.assignee === owner && item.state === 'in_progress').length
          const text = running >= limit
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
            issue.resumeState === 'ready' ? t('blockedQueue') : t('blockedWork')),
          h('button', {
            type: 'button',
            className: 'wb-btn',
            disabled: state.busy,
            onClick: () => { void unblockRequirement() },
          }, t('unblockAction')))
        : null

      // A requirement the human parked with "no agent" will never be claimed by
      // the automatic assigner, so the pool must say why instead of looking stuck.
      const heldCallout = issue !== undefined && issue.autoAssign === false && (issue.state === 'pool' || issue.state === 'open')
        ? h('div', { className: 'wb-callout' },
          h(Glyph, { name: 'clock', size: 14 }),
          h('span', null, h('b', null, t('heldTitle')), ' ', t('heldHint')))
        : null

      // A requirement that reached `in_progress` never leaves it on its own: the
      // session that was supposed to work on it can die without submitting, so
      // the manual release valve stays one click away in the header.
      const canClose = issue !== undefined
        && ['ready', 'in_progress', 'blocked', 'awaiting_acceptance'].includes(issue.state)

      const ownerRole = issue === undefined || issue.assignee === null || issue.assignee === undefined
        ? undefined
        : state.roles.find(item => item.id === issue.assignee)
      const ownerName = issue === undefined || issue.assignee === null || issue.assignee === undefined
        ? t('unassigned')
        : ownerRole?.name ?? issue.assignee

      // Assigning is part of reading the requirement, so it sits in the header
      // instead of a card in the middle of the page; picking a role is the action.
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
            .concat(state.roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))))
        : null

      // Verification is the one action that has to be impossible to miss, and it
      // belongs next to the reply box: accept or send back, with the note.
      const reviewCard = issue !== undefined && issue.state === 'awaiting_acceptance'
        ? h('div', { className: 'wb-review' },
          h('div', { className: 'wb-review-head' },
            h(Glyph, { name: 'alert', size: 13 }),
            h('span', null, t('review')),
            h('span', { className: 'wb-review-need' }, t('reviewNeedsYou'))),
          h(Composer, {
            value: draftEntry(issue.id).r,
            tone: 'review',
            persistent: true,
            placeholder: `${t('reviewPlaceholder')} · ${t('reviewHintShort')}`,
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
            actions: reviewButtons(draftEntry(issue.id).r).map(key => h('button', {
              key,
              type: 'button',
              className: 'wb-btn',
              'data-primary': key === 'accept' ? true : undefined,
              disabled: state.busy,
              onClick: () => { void review(key) },
            }, t(key === 'accept' ? 'accept' : 'reject'))),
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
            onRefresh: () => { void refresh(remote, t) },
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
              h('button', {
                type: 'button',
                className: 'wb-density',
                title: t('densityHint'),
                onClick: () => {
                  const next = (panel.get().density ?? 'comfortable') === 'compact' ? 'comfortable' : 'compact'
                  panel.set({ density: next })
                  persistDensity(panelStorage(), next)
                },
              }, t(state.density === 'compact' ? 'densityComfortable' : 'densityCompact')),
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
              h('span', { className: 'wb-project-count' }, String(item.count))))))))),
          state.notice === undefined ? null : h('div', { className: 'wb-notice' }, state.notice),
          state.error === undefined ? null : h('div', { className: 'wb-error' }, state.error),
          (state.tab ?? 'req') === 'settings'
            ? h(SettingsBody, { t, state, remote })
            : (state.tab ?? 'req') === 'roles'
            ? h('div', { className: 'wb-body' },
              h('div', { className: 'wb-list', style: listWidthStyle(state) },
                state.roles.length === 0
                  ? h('div', { className: 'wb-empty' }, t('roleEmpty'))
                  : state.roles.map(role => h('div', {
                    key: role.id,
                    className: 'wb-row',
                    'data-active': role.id === state.roleId,
                    onClick: () => panel.set({
                      roleId: role.id,
                      roleDraft: {
                        id: role.id,
                        name: role.name,
                        avatar: role.avatar ?? '',
                        prompt: role.prompt,
                        ...roleDraftPolicy(role, state.tools ?? []),
                        model: role.model ?? '',
                        load: role.load ?? '',
                      },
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
                          })()))))))),
              h(SplitHandle, { t }),
              h('div', { className: 'wb-detail' }, h(RoleBody, { t, state, remote })))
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
                      h('div', { className: 'wb-crumb' },
                        h('span', { className: 'wb-devtag' }, `#${shortId(issue.id)}`),
                        issue.workspaceTitle === null || issue.workspaceTitle === undefined
                          ? null
                          : h('span', { className: 'wb-crumb-project', title: issue.workspacePath ?? '' }, projectTitle(t, issue)),
                        h('span', null, '·'),
                        h('span', null, relTime(issue.createdAt))),
                      h('div', { className: 'wb-title' }, issue.title),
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
                          : null)),
                    h('div', { className: 'wb-detail-scroll' },
                      h(IssueBody, {
                        key: issue.id,
                        t,
                        issue,
                        canEdit: issue.state !== 'closed' && !state.busy,
                        onSave: text => saveBody(text),
                      }),
                      blockedCallout,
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
                            : item.kind === 'group' && item.items.length === 1
                            ? h(DecisionRow, { key: item.key, t, decision: item.items[0].decision, shell })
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
                      }) : null))),
          state.composing ? h(ComposeCard, { t, state, remote, panel }) : null))
    }

    // ---- settings tab -------------------------------------------------------

    /** Field order of the form; the host sends scopes and limits for each. */
    const SETTINGS_FORM_KEYS = Object.freeze([
      'autoAssignRole', 'agentLoadDefault', 'wakePreset', 'reliveLimit', 'reliveCooldownMs',
      'perIssueWakeBudget', 'maxDepth', 'maxConcurrentWakes', 'reliveSweepMs', 'devMode',
    ])

    const SETTINGS_LABELS = Object.freeze({
      autoAssignRole: 'settingsAutoAssign',
      agentLoadDefault: 'settingsAgentLoad',
      wakePreset: 'settingsWakePreset',
      reliveLimit: 'settingsReliveLimit',
      reliveCooldownMs: 'settingsReliveCooldown',
      perIssueWakeBudget: 'settingsWakeBudget',
      maxDepth: 'settingsMaxDepth',
      maxConcurrentWakes: 'settingsMaxWakes',
      reliveSweepMs: 'settingsSweep',
      devMode: 'settingsDevMode',
    })

    /** One sentence per field, shown under its control. */
    const SETTINGS_HELP = Object.freeze({
      autoAssignRole: 'settingsHelpAutoAssign',
      agentLoadDefault: 'settingsHelpAgentLoad',
      wakePreset: 'settingsHelpWakePreset',
      reliveLimit: 'settingsHelpReliveLimit',
      reliveCooldownMs: 'settingsHelpReliveCooldown',
      perIssueWakeBudget: 'settingsHelpWakeBudget',
      maxDepth: 'settingsHelpMaxDepth',
      maxConcurrentWakes: 'settingsHelpMaxWakes',
      reliveSweepMs: 'settingsHelpSweep',
      devMode: 'settingsHelpDevMode',
    })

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
      const label = field => t(SETTINGS_LABELS[field.key] ?? field.key)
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
        if (field.key === 'wakePreset') return presetControl()
        if (field.key === 'autoAssignRole') {
          return h('select', {
            value,
            onChange: event => setDraft(field.key, event.target.value),
          },
            h('option', { value: 'auto' }, t('settingsAuto')),
            h('option', { value: 'none' }, t('settingsNone')),
            roles.map(role => h('option', { key: role.id, value: role.id }, roleOptionLabel(role))))
        }
        if (field.kind === 'bool') {
          return h('label', { className: 'wb-check' },
            h('input', {
              type: 'checkbox',
              checked: value === true || value === 'true',
              onChange: event => setDraft(field.key, event.target.checked),
            }),
            h('span', null, t('settingsDevModeOn')))
        }
        if (field.kind === 'int') {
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
        const help = SETTINGS_HELP[field.key]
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
        state.settingsBusy === true ? h('p', { className: 'wb-hint' }, t('settingsLoading')) : null)
    }

    function RoleBody(props) {
      const { t, state, remote } = props
      const empty = { id: '', name: '', avatar: '', prompt: '', ...roleDraftPolicy(null, []), model: '', load: '' }
      const draft = state.roleDraft ?? empty
      const set = (key, value) => panel.set({ roleDraft: { ...draft, [key]: value }, roleError: undefined })
      // The picker is a small fixed popover, not a field: anchored under the
      // avatar button, dismissed by Escape or a click on the transparent backdrop.
      const [picker, setPicker] = React.useState(null)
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
          const policy = roleSavePolicy(draft, names, state.roles ?? [])
          if (policy.error) {
            panel.set({ busy: false, roleError: t(policy.error) })
            return
          }
          const { allow, deny } = policy
          const result = await botRpc(remote, 'botSave', 'roleSave',
            draft.id.trim(), draft.name.trim(), draft.prompt,
            allow.join(','), deny.join(','), (draft.model ?? '').trim(),
            Number(draft.load) >= 1 ? Math.floor(Number(draft.load)) : 0,
            (draft.avatar ?? '').trim(),
          )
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
      const field = (key, label, multi) => h('label', { className: 'wb-field' },
        h('span', null, label),
        multi === true
          ? h('textarea', { rows: 5, value: draft[key] ?? '', onChange: event => set(key, event.target.value) })
          : h('input', { type: 'text', value: draft[key] ?? '', onChange: event => set(key, event.target.value) }))

      // Tool policy: the picker is driven by the host's live registry, so a
      // ticked name is always one `tools.restrict()` accepts. Everything is
      // ticked by default — a role that does not restrict anything is the norm,
      // and "untick what it must not do" is one gesture instead of an allow/deny
      // mode switch the user found confusing.
      const names = Array.isArray(state.tools) ? state.tools : []
      const ticked = new Set(Array.isArray(draft.allow) ? draft.allow : [])
      const changeTools = selected => panel.set({ roleDraft: changeRoleTools(draft, selected, names), roleError: undefined })
      const toggleTool = name => {
        const next = new Set(ticked)
        if (next.has(name)) next.delete(name)
        else next.add(name)
        changeTools(names.filter(item => next.has(item)))
      }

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
        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-card-title' }, t('roleBasics')),
          h('p', { className: 'wb-hint' }, t('roleHint')),
          h('div', { className: 'wb-grid' },
            field('id', t('roleId'), false),
            field('name', t('roleName'), false)),
          // The avatar is the role's identity wherever the name does not fit;
          // the preview is the same component the issue list and rows use.
          h('div', { className: 'wb-field' },
            h('span', null, t('roleAvatar')),
            h('div', { className: 'wb-avatar-edit' },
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
                    width: '30px',
                    height: '30px',
                    fontSize: '14px',
                    background: `hsl(${previewHue} 70% 92%)`,
                    color: `hsl(${previewHue} 55% 32%)`,
                  },
                }, roleAvatarText(preview))
                : h('span', {
                  className: 'wb-avatar wb-avatar-empty',
                  style: { width: '30px', height: '30px' },
                  'aria-hidden': true,
                }),
              h('span', { className: 'wb-avatar-badge', 'aria-hidden': 'true' },
                h(Glyph, { name: 'edit', size: 8 }))),
              h('button', { type: 'button', className: 'wb-btn', onClick: openPicker }, t('roleAvatarChange'))),
            h('p', { className: 'wb-hint' }, t('roleAvatarHint'))),
          field('prompt', t('rolePrompt'), true)),

        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-card-title' }, t('roleCapacity')),
          h('div', { className: 'wb-grid' },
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
              }, `${model.name ?? model.model} · ${model.provider}`))))),
          h('p', { className: 'wb-hint' }, t('roleLoadHint')),
          h('p', { className: 'wb-hint' }, draft.model === '' ? t('roleModelHint') : `${t('roleModel')}: ${draft.model}`),
          h('h4', { className: 'wb-subhead' }, `${t('roleRunning')} · ${running.length}`),
          running.length === 0 && queued.length === 0
            ? h('p', { className: 'wb-hint' }, t('roleNoRunning'))
            : h('ul', { className: 'wb-role-list' },
              running.map(issue => h('li', { key: issue.id },
                h('span', { className: 'wb-dot', 'data-tone': 'live' }),
                h('span', { className: 'wb-role-list-title' }, issue.title),
                h('span', { className: 'wb-pill' }, t(`state_${issue.state}`)))),
              queued.map(issue => h('li', { key: issue.id },
                h('span', { className: 'wb-dot' }),
                h('span', { className: 'wb-role-list-title' }, issue.title),
                h('span', { className: 'wb-pill' }, t('roleQueued')))))),

        h('div', { className: 'wb-card' },
          h('div', { className: 'wb-card-title' }, `${t('roleTools')} · ${ticked.size === 0 ? t('roleToolsNone') : `${ticked.size}`}`),
          h('p', { className: 'wb-hint' }, t('roleToolsHint')),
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
            }, t('roleToolsClear'))),
          names.length === 0
            ? h('p', { className: 'wb-hint' }, t('roleToolsEmpty'))
            : h('div', { className: 'wb-checks' },
              names.map(name => h('label', {
                key: name,
                className: 'wb-check',
                'data-on': ticked.has(name),
              },
              h('input', {
                type: 'checkbox',
                checked: ticked.has(name),
                onChange: () => toggleTool(name),
              }),
              h('span', null, name))))),

        state.roleError === undefined ? null : h('div', { className: 'wb-error' }, state.roleError),
        h('div', { className: 'wb-actions' },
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
      HeadBar,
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
      staleCreateSignature,
      staleUpdateSignature,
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
      settingsFormValues,
      settingsWorkspaceKey,
      settingsOverridden,
      loadSettings,
      saveSettings,
      refresh,
      openIssue,
      reopenSelection,
      refreshSelectedIssue,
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
      /** Why a requirement needs a human, or null (drives the "Needs me" chip). */
      needsMeReason,
      /** 'running' | 'idle' | undefined for a session id against the live list. */
      sessionStatus,
      unavailableSessionOrigin,
      botRpc,
      selectedTools,
      deniedTools,
      roleDraftPolicy,
      changeRoleTools,
      rolePolicyForSave,
      roleSavePolicy,
      rebaseSavedRoleDraft,
      removeRoleDraft,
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
      DICTS,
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

    async function apply(ctx) {
      dbg('apply:enter')
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'workbench: dictionaries')
      ctx.effect(() => installStyles(), 'workbench: stylesheet')

      try {
        await ctx.remote.$mount(WORKBENCH_REMOTE)
      } catch (error) {
        dbg(`mount:failed ${error instanceof Error ? error.message : String(error)}`)
        console.warn('[workbench] remote surface unavailable:', error)
        return
      }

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

        scope.effect(() => () => {
          try {
            if (typeof disposeRow === 'function') disposeRow()
          } finally {
            if (typeof disposePage === 'function') disposePage()
          }
        }, 'workbench: page and row')

        // The layout store is in memory only, so a restart always lands on the
        // last conversation with an open sidebar. Put the user back on the
        // workbench page when that is where they were (the `main` panel above
        // is registered, so the id resolves) and replay their sidebar
        // preference. `layout` stays an optional service — a profile without
        // `ui-layout` must not keep the panel PENDING.
        scope.inject(['layout'], layoutScope => {
          const layout = layoutScope.layout
          const storage = panelStorage()
          const stopView = restoreLastView(layout, storage)
          // The sidebar preference is shell-wide, not panel-scoped: it is
          // restored whatever page the shell opens.
          const doc = typeof document !== 'undefined' ? document : undefined
          const stopSidebar = watchSidebar(layout, storage, doc)
          const stopRowClicks = watchPanelRowClicks(layout, doc)
          layoutScope.effect(() => () => {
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
