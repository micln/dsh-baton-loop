/**
 * The eight model-facing tools. They are the only way an agent touches the
 * workbench: every call becomes one bus event, and the wake decision stays on
 * the bus side (a tool never wakes anything by itself).
 *
 * Tool definitions are built by hand rather than through `defineTool` so the
 * plugin carries no host import; the shape is the documented `ToolDefinition`.
 *
 * @module dsh-workbench/tools
 */

import { randomUUID } from 'node:crypto'
import { acceptanceGaps, parseCriteria, parseEvidence, ISSUE_STATES, LEGACY_ISSUE_STATES } from '../domain/issue.js'
import { progressTool } from './tools-progress.js'
import { stageSubmitGaps, stageTool } from './tools-stages.js'
import { issueGetTool } from './tools-issue.js'
import { linkTool } from './tools-ci.js'
import { roleSummary } from '../runtime/roles.js'
import { assertRawEventType } from '../domain/raw-events.js'

/** Permissive output schema: the tool runtime validates values as lossless JSON. */
const ANY_OBJECT = Object.freeze({ type: 'object', additionalProperties: true })

/** Render one validated value as the single model-facing text block. */
function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/** Assemble one ToolDefinition. */
function tool(name, description, parameters, execute, options = {}) {
  return {
    name,
    description,
    parameters,
    output: { schema: ANY_OBJECT, render },
    execute,
    ...options,
  }
}

/** Validate a string argument without depending on the older schema helpers. */
function requireString(args, field) {
  const value = args[field]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`)
  return value
}

/** Globally unique identity for an aggregate shared between projects and machines. */
function newId(prefix) {
  return `${prefix}-${randomUUID()}`
}

/** A deliberate command is identified by its invocation, not its payload. */
function commandKey(type, subjectId) {
  return `c:${type}:${subjectId}:${randomUUID()}`
}

/**
 * Build every tool definition. They are shared by the DSH tool registry and
 * the MCP endpoint, so there is exactly one copy of each schema and executor.
 * @param api - bus access object owned by index.js.
 * @returns the ToolDefinition array in registration order.
 */
export function buildTools(api) {
  const definitions = []
  /** Collect one definition on its way to a registry. */
  const register = definition => { definitions.push(definition) }
  const actorOf = (exec) => {
    const agent = exec?.agent
    const external = exec?.external
    // MCP callers are external actors, not DSH sessions: `sessionId` stays null
    // so they never become a default wake target, while `by` / `bySessionId`
    // carry a non-human identity that the gate recognises as an agent write.
    const externalActor = typeof external?.actorId === 'string' && external.actorId !== '' ? external.actorId : null
    const sessionId = externalActor === null ? (agent?.session?.id ?? null) : null
    const actorId = externalActor ?? sessionId
    return {
      sessionId,
      agentId: externalActor ?? agent?.id ?? null,
      by: actorId,
      bySessionId: actorId ?? undefined,
      cwd: (typeof external?.cwd === 'string' && external.cwd !== '' ? external.cwd : undefined)
        ?? agent?.session?.header?.cwd ?? api.config.cwd,
    }
  }

  register(tool(
    'baton_issue_create',
    'Create a workbench issue: the durable requirement card every agent and human can comment on. '
      + 'Returns the issue id. Use it when the request outlives one turn. '
      + 'Acceptance criteria are optional; each criterion with a `command` can be judged automatically by its exit code.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: 'One-line requirement title.' },
        body: { type: 'string', description: 'Full requirement text, Markdown allowed.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Free-form labels.' },
        assignee: { type: 'string', description: 'Preset or agent name expected to own it.' },
        workspace: {
          type: 'string',
          description: 'Project (workspace id) for the issue. Defaults to the workspace of the calling session cwd (for MCP callers: the endpoint ?cwd= or mcp.cwd).',
        },
        mainSessionId: {
          type: 'string',
          description: 'Session that should receive comments and state changes. Defaults to the calling DSH session; external MCP callers have no default.',
        },
        criteria: {
          type: 'array',
          description: 'Acceptance criteria. A criterion with `command` is judged by that command\'s exit code; one without it needs a manual verdict.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              text: { type: 'string', description: 'What must be true.' },
              command: { type: 'string', description: 'Command proving it; exit code 0 means pass.' },
            },
            required: ['text'],
          },
        },
        worktree: {
          type: 'boolean',
          description: 'Create a dedicated git worktree and branch for this requirement. false works directly on the current branch; omit to follow the project worktreeMode setting.',
        },
      },
      required: ['title'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = newId('issue')
      const wanted = typeof args.assignee === 'string' ? args.assignee.trim() : ''
      // A disabled bot is still a known id (so it wins over a preset name), but
      // it must not receive new work either.
      if (wanted !== '' && api.listRoles().some(role => role.id === wanted && role.disabled === true)) {
        throw new Error(`bot is disabled: ${wanted}`)
      }
      const event = await api.emit({
        source: 'tool',
        type: 'issue.created',
        dedupeKey: commandKey('issue.created', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: {
          issueId,
          title: requireString(args, 'title'),
          body: args.body ?? '',
          labels: args.labels ?? [],
          ...(wanted === '' ? {} : { assignee: wanted }),
          mainSessionId: args.mainSessionId ?? actor.sessionId ?? undefined,
          by: actor.by,
          bySessionId: actor.bySessionId,
          cwd: actor.cwd,
          ...(args.criteria === undefined ? {} : { criteria: parseCriteria(args.criteria) }),
          ...(typeof args.worktree === 'boolean' ? { useWorktree: args.worktree } : {}),
          ...(typeof args.workspace === 'string' && args.workspace !== ''
            ? api.describeWorkspaceById(args.workspace)
            : api.describeWorkspace(actor.cwd)),
        },
      })
      if (wanted !== '') {
        // An owner named at creation must move the requirement out of the pool
        // exactly like an explicit assignment; otherwise it stays `pool` with a
        // non-null assignee, which neither auto-claim nor the queue ever picks up.
        await api.emit({
          source: 'tool',
          type: 'issue.assigned',
          dedupeKey: commandKey('issue.assigned', issueId),
          partition: `issue:${issueId}`,
          subject: { kind: 'issue', id: issueId },
          payload: {
            issueId,
            assignee: wanted,
            by: actor.by,
            bySessionId: actor.bySessionId,
            summary: `指定智能体：${wanted}`,
          },
        })
      }
      await api.pumpNow()
      return { issueId, eventId: event.event.id, state: api.getIssue(issueId)?.state ?? 'pool' }
    },
    { isConcurrencySafe: () => true, presentCall: args => ({ card: 'generic', title: 'Create issue', kind: 'write', rawInput: args.title }) },
  ))

  register(tool(
    'baton_issue_assign',
    'Assign a requirement to an agent (a preset name). The requirement leaves the pool and waits in '
      + 'ready until that agent has a free slot; then it starts in its own session.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        assignee: { type: 'string', description: 'Agent/preset name that will own the requirement.' },
      },
      required: ['issueId', 'assignee'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issue = await api.assignIssue({
        issueId: requireString(args, 'issueId'),
        assignee: requireString(args, 'assignee'),
        by: actor.by,
      })
      return { issueId: issue.id, state: issue.state, assignee: issue.assignee }
    },
    { isConcurrencySafe: () => true, presentCall: args => ({ card: 'generic', title: 'Assign requirement', kind: 'write', rawInput: args.assignee }) },
  ))

  register(tool(
    'baton_issue_submit',
    'Submit the requirement you own for human acceptance. Use it when the work (including any test '
      + 'round) is done; the requirement moves to awaiting acceptance. Only the lead session attached to '
      + 'the requirement may submit; a delegated session reports its result to the lead via baton_task_complete instead. When the requirement carries '
      + 'acceptance criteria, pass one evidence entry per criterion: a command criterion needs the '
      + 'command and exitCode 0, a manual one needs verdict "pass" or "fail". Missing evidence is rejected.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        summary: { type: 'string', description: 'What was done, for the reviewer.' },
        evidence: {
          type: 'array',
          description: 'One entry per acceptance criterion. A criterion with `command` uses command + exitCode; one without it uses verdict.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              criterionId: { type: 'string', description: 'Criterion id from the requirement.' },
              command: { type: 'string', description: 'Command that was run, when the criterion names one.' },
              exitCode: { type: 'integer', description: 'Exit code of that command; 0 means pass.' },
              verdict: { type: 'string', enum: ['pass', 'fail'], description: 'Manual verdict for a criterion without a command.' },
              digest: { type: 'string', description: 'Optional hash of the output, e.g. sha256:…' },
              excerpt: { type: 'string', description: 'Optional short output excerpt.' },
              note: { type: 'string', description: 'Optional note for the reviewer.' },
            },
            required: ['criterionId'],
          },
        },
      },
      required: ['issueId'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = requireString(args, 'issueId')
      // Validate before anything is written: a rejected submit must not append an
      // event, move the requirement to awaiting acceptance, or leave evidence
      // behind. The reviewer would otherwise see a gate that was never checked.
      const issue = api.getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      // A delegated session reporting success must not flip the requirement to
      // awaiting acceptance while the lead session is still verifying/merging.
      if (actor.bySessionId !== issue.leadSessionId) {
        throw new Error(issue.leadSessionId
          ? `cannot submit: only the requirement's lead session can submit (lead: ${issue.leadSessionId}); report your result with baton_task_complete instead`
          : 'cannot submit: this requirement has no lead session')
      }
      const evidence = parseEvidence(args.evidence)
      const gaps = [...acceptanceGaps(issue.criteria ?? [], evidence), ...stageSubmitGaps(api, issue, args.evidence), ...(api.ciGapsFor?.(issueId) ?? [])] // + last stage criteria, CI gate (requireCiPass)
      if (gaps.length > 0) throw new Error(`cannot submit: ${gaps.join('; ')}`)
      const event = await api.emit({
        source: 'tool',
        type: 'issue.submitted',
        dedupeKey: commandKey('issue.submitted', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: {
          issueId,
          by: actor.by,
          bySessionId: actor.bySessionId,
          summary: args.summary,
          ...(typeof issue.reviewRequest?.sessionId === 'string' && issue.reviewRequest.sessionId !== ''
            ? { previousReviewerSessionId: issue.reviewRequest.sessionId }
            : {}),
          ...(args.evidence === undefined ? {} : { evidence }),
        },
      })
      await api.pumpNow()
      return { issueId, state: api.getIssue(issueId)?.state ?? 'unknown', eventId: event.event.id }
    },
    { isConcurrencySafe: () => true, presentCall: args => ({ card: 'generic', title: 'Submit requirement', kind: 'write', rawInput: args.issueId }) },
  ))

  register(tool(
    'baton_issue_review',
    'Accept or reject a submitted requirement. Acceptance finishes it; rejection sends it back to '
      + 'in progress with a comment explaining what is missing.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        verdict: { type: 'string', enum: ['accept', 'reject'], description: 'accept moves to accepted; reject reopens the work.' },
        body: { type: 'string', description: 'Review note recorded with the verdict.' },
      },
      required: ['issueId', 'verdict'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = requireString(args, 'issueId')
      const bySessionId = actor.bySessionId
      const by = actor.by ?? api.humanActor
      // The note rides on the verdict itself: a separate comment would wake the
      // follower before an accept (or a second time after a reject).
      const issue = await api.reviewIssue({ issueId, verdict: args.verdict, by, bySessionId, note: args.body })
      return { issueId, state: issue.state, acceptedBy: issue.acceptedBy ?? null }
    },
    { isConcurrencySafe: () => true, presentCall: args => ({ card: 'generic', title: 'Review requirement', kind: 'write', rawInput: args.verdict }) },
  ))

  register(tool(
    'baton_issue_block',
    'Mark a requirement blocked and say why. The owner is woken with the reason; '
      + 'work on it waits until someone unblocks it. needs="agent" marks a block you resolve yourself '
      + '(e.g. waiting for a subtask) and sends no human notification; the default "human" does.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        reason: { type: 'string', description: 'What is blocking it, and what would unblock it.' },
        needs: { type: 'string', enum: ['human', 'agent'], description: 'Who must act: human (default, notifies) or agent (no notification).' },
      },
      required: ['issueId', 'reason'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = requireString(args, 'issueId')
      const reason = requireString(args, 'reason')
      const event = await api.emit({
        source: 'tool',
        type: 'issue.blocked',
        dedupeKey: commandKey('issue.blocked', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, reason, needs: args.needs === 'agent' ? 'agent' : 'human', by: actor.by, bySessionId: actor.bySessionId, summary: `需求受阻：${reason}` },
      })
      await api.pumpNow()
      return { issueId, state: api.getIssue(issueId)?.state ?? 'blocked', eventId: event.event.id }
    },
    { isConcurrencySafe: () => true, presentCall: args => ({ card: 'generic', title: 'Block requirement', kind: 'write', rawInput: args.reason }) },
  ))

  register(tool(
    'baton_issue_unblock',
    'Clear a block so the requirement goes back to where it stopped (in progress, or the queue).',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        note: { type: 'string', description: 'What changed, for the event record.' },
      },
      required: ['issueId'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = requireString(args, 'issueId')
      await api.resetWakeBudget(issueId)
      const event = await api.emit({
        source: 'tool',
        type: 'issue.unblocked',
        dedupeKey: commandKey('issue.unblocked', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, note: args.note, by: actor.by, bySessionId: actor.bySessionId, summary: '需求已解除阻塞' },
      })
      await api.pumpNow()
      return { issueId, state: api.getIssue(issueId)?.state, eventId: event.event.id }
    },
    { isConcurrencySafe: () => true },
  ))

  register(tool(
    'baton_issue_comment',
    'Append one comment to a workbench issue, optionally moving its state or labels. '
      + 'Comments are append-only and shared by humans and agents.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Target issue id.' },
        body: { type: 'string', description: 'Comment text.' },
        state: { type: 'string', enum: [...ISSUE_STATES, ...Object.keys(LEGACY_ISSUE_STATES)], description: 'New state when the comment changes it.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'Replacement label set when present.' },
        assignee: { type: 'string', description: 'New assignee when present.' },
        phase: { type: 'string', enum: ['dev', 'test'], description: 'Set the working stage while the requirement is in progress.' },
      },
      required: ['issueId', 'body'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const issueId = requireString(args, 'issueId')
      const issue = api.getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      const body = requireString(args, 'body')
      return api.addComment({
        issueId,
        body,
        actor: actor.by ?? api.humanActor,
        // `phase` rides on the comment so an agent can move itself from dev to
        // test without a second tool and a second wake.
        phase: args.phase,
        state: args.state,
        labels: args.labels,
        assignee: args.assignee,
        bySessionId: actor.bySessionId,
      })
    },
    { presentCall: args => ({ card: 'generic', title: 'Comment on issue', kind: 'write', rawInput: args.issueId }) },
  ))

  register(issueGetTool(api))

  register(tool(
    'baton_issue_list',
    'List workbench issues, newest activity first. Filter by project, state or label.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        state: { type: 'string', enum: [...ISSUE_STATES, ...Object.keys(LEGACY_ISSUE_STATES)] },
        label: { type: 'string' },
        workspace: { type: 'string', description: 'Project (workspace id) to list; omit for every project.' },
        limit: { type: 'integer', description: 'Page size, default 20, max 100.' },
      },
    },
    async (args) => {
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 100) : 20
      const items = api.listIssues({ state: args.state, label: args.label, workspace: args.workspace, limit })
      return {
        count: items.length,
        items: items.map(issue => ({
          id: issue.id,
          title: issue.title,
          state: issue.state,
          labels: issue.labels,
          comments: issue.comments.length,
          updatedAt: issue.updatedAt,
        })),
      }
    },
    { isConcurrencySafe: () => true, presentCall: () => ({ card: 'generic', title: 'List issues', kind: 'read' }) },
  ))

  register(tool(
    'baton_task_dispatch',
    'Dispatch one task: a single run for one agent. Reuse an existing session or open a fresh one; '
      + 'the wake path is decided on the bus, not here.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: 'What the worker must do.' },
        issueId: { type: 'string', description: 'Issue this task belongs to, when any.' },
        mode: { type: 'string', enum: ['reuse', 'fresh'], description: 'reuse (default) continues a session; fresh opens one.' },
        sessionId: { type: 'string', description: 'Session to reuse; defaults to the issue main session, then the calling DSH session.' },
        preset: {
          type: 'string',
          description: 'Host agent preset id (e.g. standard) or a bot id for a fresh session. A bot id keeps the default preset and binds its prompt and tool policy; any other unknown name is rejected first.',
        },
      },
      required: ['prompt'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const mode = args.mode === 'fresh' ? 'fresh' : 'reuse'
      const issue = args.issueId === undefined ? undefined : api.getIssue(requireString(args, 'issueId'))
      const sessionId = args.sessionId ?? issue?.mainSessionId ?? actor.sessionId ?? undefined
      return api.dispatchTask({
        issueId: args.issueId,
        prompt: requireString(args, 'prompt'),
        preset: args.preset,
        mode,
        sessionId,
        initiator: { sessionId: actor.sessionId, agentId: actor.agentId },
        bySessionId: actor.bySessionId,
      })
    },
    { presentCall: args => ({ card: 'generic', title: 'Dispatch task', kind: 'write', rawInput: args.prompt }) },
  ))

  register(tool(
    'baton_task_complete',
    'Close a dispatched task with a summary. Completion returns to the session that dispatched it.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: 'Task id returned by baton_task_dispatch.' },
        summary: { type: 'string', description: 'One-paragraph outcome.' },
        status: { type: 'string', enum: ['done', 'failed'], description: 'Defaults to done.' },
        notify: { type: 'boolean', description: 'Whether the dispatcher should be woken; defaults to true.' },
      },
      required: ['taskId', 'summary'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const taskId = requireString(args, 'taskId')
      const task = api.getTask(taskId)
      if (task === undefined) throw new Error(`no such task: ${taskId}`)
      const failed = args.status === 'failed'
      const event = await api.emit({
        source: 'tool',
        type: failed ? 'task.failed' : 'task.completed',
        partition: `task:${taskId}`,
        subject: { kind: 'task', id: taskId },
        payload: {
          taskId,
          issueId: task.issueId,
          summary: args.summary ?? '',
          notify: args.notify !== false,
          bySessionId: actor.bySessionId,
        },
      })
      await api.pumpNow()
      return { taskId, eventId: event.event.id, state: api.getTask(taskId)?.state }
    },
    { presentCall: args => ({ card: 'generic', title: 'Complete task', kind: 'write', rawInput: args.taskId }) },
  ))

  register(tool(
    'baton_bus_emit',
    'Append one raw event to the workbench bus. The bus decides afterwards whether anyone is woken.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        type: { type: 'string', description: 'Event type: external.received or a custom (non-built-in) type. Built-in lifecycle types are refused; use the matching workbench tool.' },
        partition: { type: 'string', description: 'Ordering key; events in one partition stay in order.' },
        source: { type: 'string', description: 'Producer label; defaults to tool.' },
        payload: { type: 'object', additionalProperties: true, description: 'Event body.' },
        subject: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['issue', 'task', 'session', 'external'] },
            id: { type: 'string' },
          },
          required: ['kind', 'id'],
        },
        dedupeKey: { type: 'string', description: 'Idempotency key; a repeat key is a no-op.' },
        causationId: { type: 'string', description: 'Event id that caused this one; the bus derives depth from it.' },
      },
      required: ['type', 'partition'],
    },
    async (args, exec) => {
      const actor = actorOf(exec)
      const type = requireString(args, 'type')
      assertRawEventType(type)
      const event = await api.emit({
        source: args.source ?? 'tool',
        type,
        partition: requireString(args, 'partition'),
        subject: args.subject,
        payload: { ...(args.payload ?? {}), bySessionId: actor.bySessionId },
        dedupeKey: args.dedupeKey,
        causationId: args.causationId,
      })
      await api.pumpNow()
      return { eventId: event.event.id, seq: event.event.seq, duplicate: event.duplicate, depth: event.event.depth }
    },
    { presentCall: args => ({ card: 'generic', title: 'Emit bus event', kind: 'write', rawInput: args.type }) },
  ))

  register(tool(
    'baton_bus_tail',
    'Inspect the workbench bus: recent wake decisions, dead letters, and the newest events.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', description: 'How many decisions and events to return; default 20.' },
        includeSuppressed: { type: 'boolean', description: 'Include wakes that a gate suppressed.' },
      },
    },
    async (args) => {
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 200) : 20
      return {
        decisions: api.listDecisions({ includeSuppressed: args.includeSuppressed === true, limit }),
        deadLetters: api.deadLetters().slice(-limit),
        status: api.status(),
      }
    },
    { isConcurrencySafe: () => true, presentCall: () => ({ card: 'generic', title: 'Bus tail', kind: 'read' }) },
  ))

  register(tool(
    'baton_bot_list',
    'List the enabled named bots this workbench knows: id, name, summary (the prompt\'s first line, what it is good at), prompt, model, '
      + 'tool policy, MCP/skills whitelists, concurrency limit (load), how many requirements it runs now (running), and scope (global or a project). '
      + 'Disabled bots are not listed. Use it before assigning work, to pick by capability and spare capacity.',
    { type: 'object', additionalProperties: false, properties: {} },
    async () => {
      // The query caps its own page with `limit`; a huge one means "all", so
      // the per-bot running count is not silently cut at the default 20.
      const running = new Map()
      for (const issue of api.listIssues({ state: 'in_progress', limit: 100000 })) {
        if (typeof issue.assignee === 'string' && issue.assignee !== '') {
          running.set(issue.assignee, (running.get(issue.assignee) ?? 0) + 1)
        }
      }
      return {
        // Disabled bots are not offered for assignment: they stay in the panel
        // list so the user can re-enable them, not in the dispatcher's roster.
        bots: api.listRoles().filter(role => role.disabled !== true).map(role => ({
          id: role.id,
          name: role.name,
          avatar: role.avatar ?? '',
          summary: roleSummary(role),
          model: role.model,
          prompt: role.prompt,
          allow: role.allow,
          deny: role.deny,
          mcp: role.mcp ?? null,
          skills: role.skills ?? null,
          load: role.load,
          running: running.get(role.id) ?? 0,
          scope: role.scope ?? 'global',
          workspaceTitle: role.workspaceTitle ?? null,
        })),
      }
    },
    { isConcurrencySafe: () => true, presentCall: () => ({ card: 'generic', title: 'Bots', kind: 'read' }) },
  ))

  register(tool(
    'baton_bot_save',
    'Create or replace a named bot. The prompt\'s first line is the roster summary other bots see (write what it is good at there), followed by the full instructions. `allow` keeps only those tools, `deny` removes them; use one or the other. `mcp` and `skills` are complete whitelists for this bot (an empty array allows none; omit either to allow every server/skill).',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Bot id, e.g. dev / test / lead.' },
        name: { type: 'string', description: 'Display name; defaults to the id.' },
        avatar: { type: 'string', description: 'One emoji or one character shown in compact places; empty uses the first character of the name.' },
        prompt: { type: 'string', description: 'Bot prompt; its first line is the one-line capability summary shown in other bots\' rosters. An agent-scoped system prompt section (takes effect on bound sessions at their next turn); legacy hosts prepend it to the first wake only.' },
        model: { type: 'string', description: 'Optional provider/model for sessions created for this bot.' },
        allow: { type: 'array', items: { type: 'string' }, description: 'Keep only these global tools.' },
        deny: { type: 'array', items: { type: 'string' }, description: 'Remove these global tools.' },
        mcp: { type: 'array', items: { type: 'string' }, description: 'MCP server names this bot may use; empty allows none, omit for every server.' },
        skills: { type: 'array', items: { type: 'string' }, description: 'Skill names this bot may use; empty allows none, omit for every skill.' },
        load: { type: 'number', description: 'How many requirements this agent may run at once; 0 follows the Settings default for new bots.' },
        disabled: { type: 'boolean', description: 'true disables the bot (hidden from rosters and assignment); omit or false keeps it enabled.' },
      },
      required: ['id'],
    },
    async (args) => {
      const role = api.saveRole({
        id: requireString(args, 'id'),
        name: args.name,
        avatar: args.avatar,
        prompt: args.prompt,
        model: args.model,
        allow: args.allow,
        deny: args.deny,
        mcp: args.mcp,
        skills: args.skills,
        load: args.load,
        disabled: args.disabled === true,
      })
      await api.pumpNow()
      return { botId: role.id, name: role.name, avatar: role.avatar, allow: role.allow, deny: role.deny, mcp: role.mcp, skills: role.skills, load: role.load, disabled: role.disabled === true, scope: role.scope ?? 'global', workspaceTitle: role.workspaceTitle ?? null }
    },
    { presentCall: args => ({ card: 'generic', title: 'Save bot', kind: 'write', rawInput: args.id }) },
  ))

  register(tool(
    'baton_bot_bind',
    'Bind a session to a bot (or clear it). Check `applied`: `failed` means the policy could not be applied and the binding may already be saved; `no-agent` means it was not applied because the session is unavailable. '
      + 'Baton attempts the policy before its own wakes and does not wake on failure; sessions operated independently are not guaranteed to be restricted. The prompt is an agent-scoped system prompt section; hosts without that service prepend it to the first wake instead.',
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        sessionId: { type: 'string', description: 'Target session / agent id.' },
        botId: { type: 'string', description: 'Bot id; omit or empty to clear the binding.' },
      },
      required: ['sessionId'],
    },
    async (args) => {
      const sessionId = requireString(args, 'sessionId')
      api.bindRole(sessionId, args.botId)
      const applied = api.applyRolePolicy(sessionId)
      await api.pumpNow()
      return { sessionId, botId: api.roleOf(sessionId), applied }
    },
    { presentCall: args => ({ card: 'generic', title: 'Bind bot', kind: 'write', rawInput: args.sessionId }) },
  ))

  register(progressTool(api, actorOf))
  register(stageTool(api, actorOf))
  register(linkTool(api, actorOf))

  return definitions
}

/**
 * Register every tool on the host tool port.
 * @param toolPolicy - the host tool port (`register(definition)`).
 * @param api - bus access object owned by index.js.
 * @param definitions - the built definitions (shared with the MCP endpoint).
 * @returns registered tool names.
 */
export function registerTools(toolPolicy, api, definitions = buildTools(api)) {
  for (const definition of definitions) toolPolicy.register(definition)
  return definitions.map(definition => definition.name)
}
