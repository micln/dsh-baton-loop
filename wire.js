/**
 * Wire contract for the workbench Remote surface, mirrored inside `client.js`
 * (the browser bundle cannot import host modules).
 *
 * The canonical description is the plain-data `WORKBENCH_SPEC` table: the client
 * keeps an identical literal copy, `wire.test.js` deep-equals both tables, and
 * each side derives its codecs from the table with the same naming rule. Sharing
 * the table rather than the descriptor objects keeps the two copies comparable
 * without exporting validator instances across the bundle boundary.
 *
 * Arguments are positional, matching the harness gateway: a call must pass one
 * argument per declared parameter (`listIssues(undefined, undefined, 50)`), and
 * results come back wrapped as `{ ok, value | error }`.
 *
 * @module dsh-baton-loop/wire
 */

/** Permissive record schema: field-level detail is not worth a second schema. */
const RECORD = Object.freeze({ type: 'object', additionalProperties: true })

const STRING = Object.freeze({ type: 'string' })
const NUMBER = Object.freeze({ type: 'number' })
const BOOLEAN = Object.freeze({ type: 'boolean' })

const arg = (name, schema, description) => Object.freeze({ name, schema, description })
const optional = (name, schema, description) => arg(name, schema, description)

/**
 * Plain-data contract: one row per invocation.
 * `params` are positional and in declaration order; `result` is the value shape
 * the gateway hands back inside `value`.
 */
export const WORKBENCH_SPEC = Object.freeze([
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
    method: 'deadLetters',
    description: 'Dead letters with event type, error, attempts and the affected subscription.',
    params: [],
    result: {
      type: 'object',
      properties: { items: { type: 'array', items: RECORD }, total: NUMBER },
      required: ['items', 'total'],
      additionalProperties: false,
    },
  },
  {
    method: 'retryDeadLetter',
    description: 'Requeue one dead-lettered event and run the pump again.',
    params: [arg('key', STRING, 'Dead letter key from deadLetters.')],
    result: RECORD,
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
    // The gateway rejects an argument object that lacks a declared field, and
    // drops `undefined` on the way through JSON, so every parameter the panel
    // sends is declared here and always passed with a concrete value.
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

/**
 * Codec the gateway accepts for a hand-written manifest: strict mode tells it to
 * trust `jsonSchema` instead of a compiled validator.
 * @param typeSymbol - identity of the value shape; unique per (method, name).
 * @param jsonSchema - JSON Schema of the value.
 * @returns codec descriptor.
 */
export function strictCodec(typeSymbol, jsonSchema) {
  return { mode: 'strict', typeSymbol, jsonSchema, create: () => ({ parse: value => value }) }
}

/** One invocation descriptor built from a spec row. */
function descriptor(row) {
  return Object.freeze({
    id: `dsh-baton-loop#workbench/${row.method}`,
    service: 'workbench',
    namespace: 'workbench',
    method: row.method,
    invocation: Object.freeze({ kind: 'direct' }),
    parameters: Object.freeze(row.params.map(parameter => Object.freeze({
      name: parameter.name,
      wire: parameter.name,
      source: 'json',
      description: parameter.description,
      codec: strictCodec(`dsh-baton-loop/types#${row.method}.${parameter.name}`, parameter.schema),
    }))),
    result: strictCodec(`dsh-baton-loop/types#${row.method}.result`, row.result),
    sourceLocation: Object.freeze({ file: 'wire.js', line: 1, column: 1 }),
  })
}

/** Every Remote invocation the browser half may call. */
export const WORKBENCH_INVOCATIONS = Object.freeze(WORKBENCH_SPEC.map(descriptor))

/** Manifest the client mounts; `package` must equal the npm package name. */
export const WORKBENCH_REMOTE = Object.freeze({
  package: 'dsh-baton-loop',
  descriptors: WORKBENCH_INVOCATIONS,
})
