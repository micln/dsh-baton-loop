/**
 * Remote surface: the host half of the issue panel.
 *
 * The browser bundle reaches these methods through the Typert gateway, so every
 * method here is a thin wrapper over the same `api` the agent tools use. A
 * comment typed in the panel and a comment sent by an agent produce the same
 * event — the panel never writes state directly.
 *
 * `@deepseek-ai/dsh-typert-protocol` is loaded dynamically: a host without the
 * typert loader (headless) still runs the bus and the tools, it just has no
 * panel.
 *
 * @module dsh-workbench/service
 */
import { readProgress } from '../domain/progress.js'
import { readProjectStages, stageView } from '../domain/stage-model.js'

/**
 * Build the Remote service class over one plugin api.
 * @param api - the object `index.js` exposes to tools and to this surface.
 * @returns the class to hand to `ctx.plugin`, or undefined when typert is absent.
 */
export async function loadWorkbenchService(api) {
  let base
  try {
    ({ TypertRemoteService: base } = await import('@deepseek-ai/dsh-typert-protocol'))
  } catch {
    return undefined
  }
  if (typeof base !== 'function') return undefined

  return class WorkbenchService extends base {
    /**
     * Cordis instantiates a plugin class as `(ctx, config)`, so the service key
     * has to be passed by hand — the base class would otherwise register the
     * plugin config object as its name.
     */
    constructor(ctx) {
      super(ctx, 'workbench')
    }

    /** Bus status plus projection counts, for the panel header. */
    status() {
      const status = api.status()
      const store = api.getStore()
      return {
        ready: status.ready === true,
        ingress: status.ingress ?? {},
        counts: {
          issues: store === undefined ? 0 : store.entries('issues').length,
          tasks: store === undefined ? 0 : store.entries('tasks').length,
          events: store === undefined ? 0 : store.entries('log').length,
          decisions: store === undefined ? 0 : store.entries('decisions').length,
        },
        deadLetters: api.deadLetters().length,
        dev: status.dev === true,
      }
    }

    /**
     * Restart the host process. `wire.js` lives in the host half, so a panel
     * hot-swapped onto an older host is exactly the case this exists for; the
     * api refuses outside a linked development install.
     */
    restartHost(port) {
      return api.restartHost(port)
    }

    /** Dead letters with their event metadata, for the panel's recovery list. */
    deadLetters() {
      const items = api.deadLetters()
      return { items, total: items.length }
    }

    /** Requeue one dead-lettered event and let the pump run again. */
    retryDeadLetter(key) {
      if (typeof key !== 'string' || key === '') throw new Error('dead letter key is required')
      return api.retryDeadLetter(key)
    }

    /** Issues for the board, newest first, optionally one project only. */
    listIssues(limit, workspace) {
      const project = typeof workspace === 'string' && workspace !== '' ? workspace : undefined
      const wakes = wakeCounts(api)
      const items = api.listIssues({ workspace: project, limit: Math.min(limit ?? 50, 200) })
        .map(issue => issueView(issue, wakes.get(issue.id)))
      return { items, total: items.length }
    }

    /** Clear a block so the requirement returns to where it stopped. */
    async unblockIssue(issueId, note) {
      if (typeof issueId !== 'string' || issueId === '') throw new Error('issueId is required')
      const issue = await api.unblockIssue(issueId, typeof note === 'string' ? note : '', api.humanActor)
      return { issue: issueView(issue) }
    }

    /** Assign a requirement to an agent; the queue decides when it starts. */
    async assignIssue(issueId, assignee) {
      if (typeof assignee !== 'string' || assignee.trim() === '') throw new Error('assignee is required')
      const issue = await api.assignIssue({ issueId, assignee: assignee.trim(), by: api.humanActor })
      return issueView(issue)
    }

    /** Human verdict on a submitted requirement. `override` skips the evidence gate (panel only). */
    async reviewIssue(issueId, verdict, body, override) {
      const issue = await api.reviewIssue({ issueId, verdict, by: api.humanActor, override: override === true, note: body })
      return issueView(issue)
    }

    /** Live merge readiness for a worktree requirement (local git + hosting CLI). */
    async worktreeStatus(issueId) {
      if (typeof issueId !== 'string' || issueId === '') throw new Error('issueId is required')
      return api.worktreeStatus(issueId)
    }

    /** Manual merge actions: merge-local | create-pr | merge-pr. */
    async worktreeAction(issueId, action) {
      if (typeof issueId !== 'string' || issueId === '') throw new Error('issueId is required')
      if (!['merge', 'create-pr', 'merge-pr'].includes(action)) throw new Error('unknown worktree action')
      return api.worktreeAction(issueId, action)
    }

    /** Live agents, for the board's agent tab. */
    agents() {
      const items = api.agents()
      return { items, total: items.length }
    }

    /** Global tool names a role policy may name. */
    async tools() {
      return { items: await api.tools() }
    }

    /** MCP server names a bot may be limited to. */
    async mcpServers() {
      return { items: await api.mcpServers() }
    }

    /** Provider/model catalog for the role picker. */
    async models() {
      return { items: await api.models() }
    }

    /** Skills a bot may be limited to (name + description), from the host's skill registry. */
    async skills() {
      return { items: await api.skills() }
    }

    /** Bot methods share the existing role registry and session bindings. */
    bots() { return this.roles() }

    botSave(id, name, prompt, allow, deny, model, load, avatar, mcp, skills, disabled, scope, workspace) {
      return { bot: this.roleSave(id, name, prompt, allow, deny, model, load, avatar, mcp, skills, disabled, scope, workspace).role }
    }

    botDelete(id) { return this.roleDelete(id) }

    botBind(sessionId, botId) {
      const { roleId, applied } = this.roleBind(sessionId, botId)
      return { sessionId, botId: roleId, applied }
    }

    /** Role registry: named agents with a prompt and an optional tool policy. */
    roles() {
      const items = api.listRoles()
      return { items, total: items.length }
    }

    /**
     * Create or replace a role; tools arrive as comma separated names, and the
     * MCP/skills selections as a JSON array of names, or '' for "all".
     */
    roleSave(id, name, prompt, allow, deny, model, load, avatar, mcp, skills, disabled, scope, workspace) {
      const split = text => typeof text === 'string' ? text.split(',').map(part => part.trim()).filter(part => part !== '') : []
      const parseSelection = text => {
        if (typeof text !== 'string' || text.trim() === '') return null
        let parsed
        try { parsed = JSON.parse(text) } catch { throw new Error('mcp/skills selection must be a JSON array of names') }
        if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) throw new Error('mcp/skills selection must be a JSON array of names')
        return parsed
      }
      // 0/blank means "follow the Settings default": let saveRole resolve it
      // through fleetLoad() instead of freezing a magic 3 here.
      const budget = Number.isFinite(load) && load >= 1 ? Math.floor(load) : undefined
      // The last three arguments are the 2026-12-19 additions (disabled, scope,
      // workspace); a hot-swapped client still speaking the 10-argument call
      // leaves them undefined and gets a global, enabled bot.
      const role = api.saveRole({
        id, name, avatar, prompt, allow: split(allow), deny: split(deny), model, load: budget,
        mcp: parseSelection(mcp), skills: parseSelection(skills),
        disabled: disabled === true,
        scope: scope === 'project' ? 'project' : 'global',
        workspace: typeof workspace === 'string' ? workspace : '',
      })
      return { role }
    }

    /** Remove a role and its bindings. */
    roleDelete(id) {
      if (typeof id !== 'string' || id === '') throw new Error('id is required')
      return { removed: api.deleteRole(id) }
    }

    /** Bind a session to a role (empty unbinds) and apply the policy now. */
    roleBind(sessionId, roleId) {
      if (typeof sessionId !== 'string' || sessionId === '') throw new Error('sessionId is required')
      if (typeof roleId !== 'string') throw new Error('roleId is required')
      const bound = api.bindRole(sessionId, roleId)
      return { sessionId, roleId: bound ?? '', applied: api.applyRolePolicy(sessionId) }
    }

    /** Close a requirement and free the slot it holds. */
    async closeIssue(issueId, note) {
      if (typeof issueId !== 'string' || issueId === '') throw new Error('issueId is required')
      const issue = await api.closeIssue(issueId, typeof note === 'string' ? note : '', api.humanActor)
      return { issue: issueView(issue) }
    }

    /** Create a requirement from the panel, optionally starting a chosen agent, carrying criteria and choosing a worktree. */
    async createIssue(title, body, workspace, assignee, autoAssign, criteria, useWorktree) {
      if (typeof title !== 'string' || title.trim() === '') throw new Error('title is required')
      const parsed = parseCriteriaJson(criteria)
      return {
        issue: await api.createIssue({
          title, body, workspace, assignee, autoAssign,
          ...(parsed === undefined ? {} : { criteria: parsed }),
          ...(typeof useWorktree === 'boolean' ? { useWorktree } : {}),
        }),
      }
    }

    /** Team board of one lead session. */
    teamTasks(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') throw new Error('sessionId is required')
      return api.teamTasks(sessionId)
    }

    /** Projects that own requirements, with counts, for the board's project switcher. */
    workspaces() {
      const items = api.workspaces()
      return { items, total: items.length }
    }

    /** Every workspace the host knows, for the compose picker on a fresh board. */
    workspaceOptions() {
      return api.workspaceOptions()
    }

    /** Settings tab: global layer plus one project's overrides. */
    settings(workspace) {
      return api.settings({ workspace })
    }

    /** Save one settings layer; project values go to the workspace directory. */
    saveSettings(scope, workspace, values, revision) {
      if (typeof scope !== 'string' || scope === '') throw new Error('scope is required')
      return api.saveSettings({ scope, workspace, values, revision })
    }

    /** Stage editor: one project's stage file, raw text, parsed stages and revision. */
    stages(workspace) {
      if (typeof workspace !== 'string' || workspace === '') throw new Error('workspace is required')
      return api.stagesFile(workspace)
    }

    /** Save a project's stage file; validation and revision checks run on the host. */
    saveStages(workspace, text, revision) {
      if (typeof workspace !== 'string' || workspace === '') throw new Error('workspace is required')
      return api.saveStages({ workspace, text, revision })
    }

    /** One issue with its comment stream and the decisions that mention it. */
    getIssue(issueId) {
      const issue = api.getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      return {
        // The detail view is where a human judges the evidence, so only this
        // read carries it; the board/list read stays small.
        issue: issueView(issue, wakeCounts(api).get(issue.id), true),
        comments: issue.comments.map(comment => ({
          id: comment.id,
          actor: comment.actor,
          body: comment.body,
          seq: comment.seq,
          ts: comment.ts ?? null,
        })),
        decisions: decisionsAbout(api, issueId).map(decisionView),
      }
    }

    /** Human comment: exactly the event an agent's `baton_issue_comment` writes. */
    async addComment(issueId, body) {
      if (typeof body !== 'string' || body.trim() === '') throw new Error('comment body is required')
      return api.addComment({ issueId, body: body.trim(), actor: api.humanActor })
    }

    /** Human edit of a requirement's own text; an empty title keeps the current one. */
    async updateIssue(issueId, title, body) {
      if (typeof body !== 'string') throw new Error('issue body is required')
      return api.updateIssue({ issueId, title: typeof title === 'string' ? title : '', body })
    }

    /**
     * Replace acceptance criteria from the panel.
     *
     * Separate from `updateIssue` on purpose: the board read truncates the body,
     * so a criteria edit that resent it would shorten a long requirement.
     */
    async setCriteria(issueId, criteria) {
      const parsed = parseCriteriaJson(criteria)
      if (parsed === undefined) throw new Error('criteria are required')
      return api.updateIssue({ issueId, title: '', criteria: parsed })
    }

    /** Dispatch a task from the panel. */
    async dispatchTask(prompt, mode, issueId) {
      if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error('prompt is required')
      return api.dispatchTask({
        issueId: typeof issueId === 'string' && issueId !== '' ? issueId : undefined,
        prompt: prompt.trim(),
        mode: mode === 'fresh' ? 'fresh' : 'reuse',
        bySessionId: api.humanActor,
      })
    }

    /** Newest bus events, oldest first within the page. */
    busTail(limit) {
      const store = api.getStore()
      const rows = store === undefined ? [] : store.entries('log').map(([, row]) => row.event)
      const tail = rows.sort((left, right) => right.seq - left.seq).slice(0, Math.min(limit ?? 20, 200))
      return { items: tail.reverse().map(eventView) }
    }

    /** Bus events with actor, project and wake outcome, newest first. */
    listEvents(limit, workspace, before) {
      return api.listEvents({
        limit,
        workspace: typeof workspace === 'string' && workspace !== '' ? workspace : undefined,
        before: Number.isFinite(before) ? before : 0,
      })
    }

    /** Event subscriptions plus the state graph, with counts scoped to one project. */
    flows(workspace) {
      return api.flows({ workspace: typeof workspace === 'string' ? workspace : '' })
    }

    /** Wake decisions, including the gates that stopped a wake. */
    listDecisions(limit, includeSuppressed) {
      return { items: api.listDecisions({ includeSuppressed: includeSuppressed === true, limit: Math.min(limit ?? 20, 200) }).map(decisionView) }
    }
  }
}

/**
 * Delivered wakes per issue, from the decision log.
 *
 * `issue.wakeCount` is a projection of the issue events themselves, and issue
 * comments never carry a wake payload — the bus decides afterwards, in a
 * decision row. Reading the decisions is therefore the only honest count; the
 * projection value is only a fallback for a store without a decision log.
 *
 * @param api - plugin api.
 * @returns Map of issue id to delivered wake count.
 */
export function wakeCounts(api) {
  const counts = new Map()
  const store = api.getStore()
  if (store === undefined) return counts
  const issueOfSeq = new Map()
  for (const [, row] of store.entries('log')) {
    const event = row.event
    if (event === undefined) continue
    const holder = event.partition?.startsWith('issue:')
      ? event.partition.slice('issue:'.length)
      : event.subject?.kind === 'issue' ? event.subject.id : undefined
    if (typeof holder === 'string' && holder !== '') issueOfSeq.set(event.seq, holder)
  }
  for (const [, row] of store.entries('decisions')) {
    const decision = row.decision
    // Real dispatch rows store the gate that stopped the wake as a string
    // (`'budget'`, `'quiet_hours'`, …); only a missing/empty value was delivered.
    if (decision === undefined || decision.suppressed) continue
    if (decision.mode === undefined || decision.mode === 'none') continue
    const issueId = issueOfSeq.get(decision.seq)
    if (issueId === undefined) continue
    counts.set(issueId, (counts.get(issueId) ?? 0) + 1)
  }
  return counts
}

/**
 * Wake decisions whose event belongs to this issue, oldest first.
 * @param api - plugin api.
 * @param issueId - issue to filter on.
 * @returns decision rows.
 */
function decisionsAbout(api, issueId) {
  const store = api.getStore()
  if (store === undefined) return []
  const seqs = new Set()
  for (const [, row] of store.entries('log')) {
    const event = row.event
    if (event === undefined) continue
    if (event.partition === `issue:${issueId}` || event.subject?.id === issueId) seqs.add(event.seq)
  }
  return api.listDecisions({ includeSuppressed: true, limit: 200 })
    .filter(row => seqs.has(row.seq))
    .sort((left, right) => left.seq - right.seq)
    .slice(-20)
}

/**
 * Decode the panel's criteria argument.
 *
 * The Remote descriptor carries a STRING (a JSON array), but a direct caller may
 * pass an array. An empty string means "not provided": creation then has no
 * criteria and an edit keeps the current list. Anything else must decode to an
 * array; silently dropping a malformed payload would lose what the human typed.
 *
 * @param value - raw argument from the Remote call.
 * @returns an array, or undefined when the argument is absent/empty.
 */
export function parseCriteriaJson(value) {
  if (value === undefined || value === null) return undefined
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || value.trim() === '') return undefined
  let parsed
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error('criteria must be a JSON array')
  }
  if (!Array.isArray(parsed)) throw new Error('criteria must be a JSON array')
  return parsed
}

/**
 * Panel-shaped issue row; keeps `body` short so one issue cannot flood the list.
 *
 * Criteria and submission metadata are always present so the panel can explain
 * the acceptance gate; `evidence` is opt-in because only the detail view needs
 * it and a long command list would bloat every board refresh.
 */
export function issueView(issue, wakeCount, withEvidence = false) {
  const view = {
    id: issue.id,
    title: issue.title,
    body: typeof issue.body === 'string' ? issue.body.slice(0, 2000) : '',
    state: issue.state,
    labels: [...(issue.labels ?? [])],
    assignee: issue.assignee,
    // False means "parked in the pool on purpose", so the panel can explain it
    // instead of showing a bare "unassigned" pill.
    autoAssign: issue.autoAssign !== false,
    mainSessionId: issue.mainSessionId,
    // The session the requirement is being worked in: the panel needs it to tell
    // "someone is on it" from "the worker session died and left the slot taken".
    leadSessionId: issue.leadSessionId ?? null,
    sessionOrigin: issue.sessionOrigin ?? null,
    // Why a human is needed: a block reason is only useful next to the state.
    blockedReason: issue.blockedReason ?? null,
    // Who the block waits for ('human' | 'agent'), and the automatic review.
    blockedNeeds: issue.blockedNeeds ?? null,
    reviewRequest: issue.reviewRequest == null ? null : { ...issue.reviewRequest },
    machineReview: issue.machineReview == null ? null : { ...issue.machineReview },
    // Where `issue.unblocked` sends it back to, so the panel can say so.
    resumeState: issue.resumeState ?? null,
    // Optional per-requirement worktree, linked PRs and the latest CI rollup
    // (small, so the board row can flag a red CI too).
    worktree: issue.worktree == null ? null : { ...issue.worktree },
    links: { prs: Array.isArray(issue.links?.prs) ? issue.links.prs.map(pr => ({ ...pr })) : [] },
    ci: issue.ci == null ? null : { ...issue.ci, runs: Array.isArray(issue.ci.runs) ? issue.ci.runs.map(run => ({ ...run })) : [] },
    workspaceId: issue.workspaceId ?? null,
    workspaceTitle: issue.workspaceTitle ?? null,
    workspacePath: issue.workspacePath ?? null,
    // Acceptance contract, always visible: what must be proven and who proved it.
    criteria: Array.isArray(issue.criteria) ? issue.criteria.map(criterion => ({ ...criterion })) : [],
    submittedBy: issue.submittedBy ?? null,
    acceptedIndependently: issue.acceptedIndependently ?? null,
    acceptanceOverride: issue.acceptanceOverride === true,
    acceptedNote: typeof issue.acceptedNote === 'string' && issue.acceptedNote !== '' ? issue.acceptedNote : null,
    start: issue.start !== null && typeof issue.start === 'object' ? { ...issue.start } : null,
    commentCount: issue.comments.length,
    taskCount: issue.tasks.length,
    // The real count comes from the decision log (see wakeCounts); the folded
    // projection never sees the bus's wake decision.
    wakeCount: Number.isFinite(wakeCount) ? wakeCount : issue.wakeCount,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
  }
  if (withEvidence === true) {
    view.evidence = Array.isArray(issue.evidence) ? issue.evidence.map(row => ({ ...row })) : []
    view.progress = readProgress(issue)
  }
  // Staged requirements only (docs/guides/STAGES.md); the detail also carries the
  // project's stage list so the panel can name the stage and its round limit.
  Object.assign(view, stageView(issue))
  if (withEvidence === true && typeof issue.stage === 'string') view.stageDefs = stageDefsView(issue.workspacePath)
  return view
}

/** The project's stage definitions as the panel shows them; [] when unreadable. */
export function stageDefsView(workspacePath) {
  const { stages } = readProjectStages(workspacePath)
  return (stages ?? []).map(stage => ({
    id: stage.id,
    label: stage.label,
    gate: stage.gate,
    bot: stage.bot ?? null,
    reviewer: stage.reviewer ?? null,
    criteria: (stage.criteria ?? []).map(criterion => ({
      id: criterion.id,
      text: criterion.text,
      ...(typeof criterion.command === 'string' && criterion.command !== '' ? { command: criterion.command } : {}),
    })),
    maxRounds: stage.maxRounds ?? null,
    timeoutMs: stage.timeoutMs ?? null,
  }))
}

/** Panel-shaped bus event. */
function eventView(event) {
  return {
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    source: event.source,
    type: event.type,
    partition: event.partition,
    subjectKind: event.subject?.kind ?? null,
    subjectId: event.subject?.id ?? null,
    depth: event.depth,
    payload: event.payload ?? {},
  }
}

/** Panel-shaped wake decision. */
function decisionView(row) {
  return {
    seq: row.seq,
    eventId: row.eventId ?? null,
    type: row.type,
    level: row.level,
    mode: row.mode,
    sessionId: row.sessionId ?? null,
    reason: row.reason ?? '',
    suppressed: row.suppressed ?? null,
    decidedAt: row.decidedAt ?? null,
  }
}
