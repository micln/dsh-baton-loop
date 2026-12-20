/**
 * Read-only queries behind the panel and the tools: issues, workspaces, live
 * agents, team boards, tasks, decisions and dead letters.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { basename } from 'node:path'
import { buildFlows } from '../domain/flows.js'
import { toPathKey } from '../storage/store.js'
import { eventIdOf } from '../domain/bus.js'

/** Page size the event list defaults to; the panel asks for one page at a time. */
const EVENT_PAGE = 100
const EVENT_PAGE_MAX = 200

/** Stable key for grouping issues by project: workspace id, else the path, else a single bucket. */
export function workspaceIdOf(issue) {
  if (typeof issue?.workspaceId === 'string' && issue.workspaceId !== '') return issue.workspaceId
  if (typeof issue?.workspacePath === 'string' && issue.workspacePath !== '') return issue.workspacePath
  return '(none)'
}

/** Panel-side key for the project an event was written in. */
function projectKeyOf(project) {
  if (project === null || project === undefined) return '(none)'
  if (typeof project.id === 'string' && project.id !== '') return project.id
  if (typeof project.path === 'string' && project.path !== '') return project.path
  return '(none)'
}

/**
 * Point reads over the store port. The real Store has `get`; minimal test
 * doubles that only implement `entries` still get the old table-view fallback.
 */
function storeReader(store) {
  if (typeof store?.get === 'function') return { get: (table, key) => store.get(table, key) }
  const tables = new Map()
  const load = table => {
    let map = tables.get(table)
    if (map === undefined) {
      map = new Map(store?.entries(table) ?? [])
      tables.set(table, map)
    }
    return map
  }
  return { get: (table, key) => load(table).get(toPathKey(key)) }
}

/** The `{workspaceId, path}` recorded next to an event when it was emitted. */
function storedEventProject(reader, eventId) {
  const value = reader.get('meta', `eventProject:${eventId}`)?.value
  if (value === null || typeof value !== 'object') return null
  const id = typeof value.workspaceId === 'string' && value.workspaceId !== '' ? value.workspaceId : null
  const path = typeof value.path === 'string' && value.path !== '' ? value.path : null
  if (id === null && path === null) return null
  return { id, path }
}

/**
 * Ordered log metadata (record key + seq) without reading event payloads.
 * The bus index supplies it in memory when present; minimal store doubles
 * without a bus fall back to their `entries('log')` table view.
 */
function logMetadata(bus, store) {
  const read = typeof bus?.validatedLogIndexEntries === 'function'
    ? () => bus.validatedLogIndexEntries()
    : typeof bus?.logIndexEntries === 'function' ? () => bus.logIndexEntries() : undefined
  if (read !== undefined) {
    try {
      return read().map(entry => ({ key: entry.key, seq: entry.seq }))
    } catch { /* fall through to the store view */ }
  }
  const entries = []
  for (const [key, row] of store?.entries?.('log') ?? []) {
    const event = row?.event
    if (event === undefined || event === null) continue
    entries.push({ key, seq: event.seq })
  }
  entries.sort((left, right) => left.seq - right.seq)
  return entries
}

/** Wake decision for one event; rows are keyed `dispatch-<seq>`. */
function decisionOf(reader, event) {
  const decision = reader.get('decisions', `dispatch-${event.seq}`)?.decision
  if (decision === undefined || typeof decision.eventId !== 'string') return undefined
  return decision.eventId === event.id ? decision : undefined
}

/** Human-facing project title; the panel falls back to its own dictionary when null. */
function projectTitleOf(project, titles) {
  if (project === null) return null
  if (project.id !== null) {
    const title = titles.get(project.id)
    if (typeof title === 'string' && title !== '') return title
  }
  return project.path === null ? null : basename(project.path)
}

/** Panel-shaped event: envelope, actor, project and the wake outcome it got. */
function eventRow(entry, decision, roleOf) {
  const event = entry.event
  const payload = event.payload ?? {}
  // `bySessionId` is the actor every write carries; a few commands also send
  // `by`. It is a session id, `human`, or `workbench` (the plugin's own loops).
  const by = typeof payload.bySessionId === 'string' && payload.bySessionId !== ''
    ? payload.bySessionId
    : typeof payload.by === 'string' && payload.by !== '' ? payload.by : null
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
    by,
    byRole: by === null ? null : roleOf(by) ?? null,
    project: entry.project,
    payload,
    decision: decision === undefined ? null : {
      level: decision.level,
      mode: decision.mode,
      sessionId: decision.sessionId ?? null,
      preset: decision.preset ?? null,
      reason: decision.reason ?? '',
      suppressed: decision.suppressed ?? null,
      decidedAt: decision.decidedAt ?? null,
    },
  }
}

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (list/get).
 * @param {object} deps.teams host agent-teams port (optional).
 * @param {object} deps.runtime plugin runtime.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {() => (Array<object>|undefined)} deps.listRegistryWorkspaces registered workspaces, if any.
 * @param {(cwd: string) => object} deps.describeWorkspace which project a directory belongs to.
 * @param {(sessionId: string) => (string|null)} deps.roleOf role bound to a session.
 * @param {(issueId: string) => (object|null)} [deps.startStatus] failed-start state for one requirement.
 * @param {(workspace: string) => (Array|null)} [deps.stagesForWorkspace] a project's stage definitions (stages.js).
 * @param {(workspace: string) => {stages: (Array|null), error: (string|null)}} [deps.stagesInfoForWorkspace] the same read with its parse error.
 */
export function createQueries({ agentRuntime, teams, runtime, refreshProjects, listRegistryWorkspaces, describeWorkspace, roleOf, startStatus, stagesForWorkspace, stagesInfoForWorkspace, worktreeModeForWorkspace }) {
  /** Effective worktreeMode for one workspace path; omitted in older test fixtures. */
  const worktreeModeOf = path => typeof worktreeModeForWorkspace === 'function' ? worktreeModeForWorkspace(path) : undefined
  const methods = {
    listIssues({ state, label, limit, workspace } = {}) {
      refreshProjects()
      const rows = (runtime.store?.entries('issues') ?? []).map(([, row]) => row.issue)
      const filtered = rows
        .filter(issue => state === undefined || issue.state === (state === 'open' ? 'pool' : state === 'done' ? 'accepted' : state))
        .filter(issue => label === undefined || issue.labels.includes(label))
        .filter(issue => workspace === undefined || workspace === null || workspaceIdOf(issue) === workspace)
        .sort((left, right) => right.updatedAt - left.updatedAt)
      // A queued requirement whose session could not be opened needs a visible
      // reason on its row: the queue would otherwise look like it is just idle.
      return filtered.slice(0, limit ?? 20)
        .map(issue => ({ ...issue, start: typeof startStatus === 'function' ? startStatus(issue.id) : null }))
    },
    /** Projects seen in the issue store, with their issue counts. */
    workspaces() {
      const byKey = new Map()
      for (const [, row] of runtime.store?.entries('issues') ?? []) {
        const issue = row.issue
        const key = workspaceIdOf(issue)
        const current = byKey.get(key)
        if (current === undefined) {
          byKey.set(key, { id: issue.workspaceId ?? null, title: issue.workspaceTitle ?? basename(issue.workspacePath ?? '') ?? key, path: issue.workspacePath ?? null, count: 1 })
        } else current.count += 1
      }
      return [...byKey.values()].sort((left, right) => right.count - left.count)
    },
    /**
     * Every workspace the host knows, not only those that already own an issue:
     * the compose picker has to work on a fresh board. Buckets only issues have
     * seen (a directory no workspace owns) are appended, so nothing selectable
     * today disappears from the picker.
     */
    workspaceOptions() {
      const issues = (runtime.store?.entries('issues') ?? []).map(([, row]) => row.issue)
      const registered = listRegistryWorkspaces()
      if (registered === undefined) {
        const items = methods.workspaces().map(item => {
          const worktreeMode = worktreeModeOf(item.path)
          return worktreeMode === undefined ? item : { ...item, worktreeMode }
        })
        return { items, total: items.length }
      }
      const counts = new Map()
      for (const issue of issues) {
        const key = workspaceIdOf(issue)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const items = registered.map(workspace => {
        const worktreeMode = worktreeModeOf(workspace.path)
        return {
          id: workspace.id,
          title: workspace.title,
          path: workspace.path,
          // Legacy issues carry the path but no id: both keys count.
          count: (counts.get(workspace.id) ?? 0) + (counts.get(workspace.path) ?? 0),
          // The compose drawer uses this as the checkbox default: the project
          // layer overrides the global one, exactly like `knob` at start time.
          ...(worktreeMode === undefined ? {} : { worktreeMode }),
        }
      })
      const ownedIds = new Set(registered.map(workspace => workspace.id))
      const ownedPaths = new Set(registered.map(workspace => workspace.path))
      const extras = new Map()
      for (const issue of issues) {
        const path = issue.workspacePath
        if (typeof path !== 'string' || path === '' || ownedPaths.has(path)) continue
        if (ownedIds.has(issue.workspaceId)) continue
        const current = extras.get(path)
        if (current === undefined) {
          const worktreeMode = worktreeModeOf(path)
          extras.set(path, {
            id: issue.workspaceId ?? null,
            title: issue.workspaceTitle ?? basename(path),
            path,
            count: 1,
            ...(worktreeMode === undefined ? {} : { worktreeMode }),
          })
        } else current.count += 1
      }
      items.push(...[...extras.values()].sort((left, right) => right.count - left.count))
      return { items, total: items.length }
    },
    /**
     * Bus events for the panel's event tab, newest first.
     *
     * Project attribution is the mapping written next to the event when it was
     * emitted (`eventProject:<id>`), never a replay of history into a project:
     * an event whose project was not recorded stays unattributed. The page is
     * cursor-based (`before` = the oldest seq already shown) so every event is
     * reachable without loading the whole log at once.
     */
    listEvents({ limit, workspace, before } = {}) {
      const store = runtime.store
      const reader = storeReader(store)
      const entries = logMetadata(runtime.bus, store)
      const titles = new Map((listRegistryWorkspaces() ?? []).map(item => [item.id, item.title]))
      const projects = new Map()
      const page = Math.max(1, Math.min(Number.isFinite(limit) ? limit : EVENT_PAGE, EVENT_PAGE_MAX))
      const pageSize = Math.floor(page)
      const scoped = workspace !== undefined && workspace !== null && workspace !== ''
      const hasBefore = Number.isFinite(before) && before > 0
      const candidates = []
      let total = 0
      let remaining = 0
      // Newest first: index metadata drives ordering and count; payloads and
      // decisions are read only for the events that actually enter the page.
      for (let position = entries.length - 1; position >= 0; position -= 1) {
        const entry = entries[position]
        const project = storedEventProject(reader, entry.key)
        const key = projectKeyOf(project)
        const current = projects.get(key)
        if (current === undefined) {
          projects.set(key, {
            key,
            id: project?.id ?? null,
            path: project?.path ?? null,
            title: projectTitleOf(project, titles),
            count: 1,
          })
        } else current.count += 1
        if (scoped && key !== workspace) continue
        total += 1
        if (hasBefore && !(entry.seq < before)) continue
        remaining += 1
        if (candidates.length < pageSize) candidates.push({ entry, project })
      }
      const items = []
      for (const { entry, project } of candidates) {
        const event = reader.get('log', entry.key)?.event
        if (event === undefined || event === null) continue
        items.push(eventRow({ event, project }, decisionOf(reader, event), roleOf))
      }
      return {
        items,
        total,
        hasMore: remaining > items.length,
        projects: [...projects.values()].sort((left, right) => right.count - left.count),
      }
    },
    /**
     * The state and event model definitions. This is not a look at the event log
     * or at project counts: it returns the designed states, events, triggers,
     * consumers and transitions. A project with `.baton/stages.json` adds its
     * stages and reports `source: 'project'`; the definition file is read, the
     * event log never is.
     */
    flows({ workspace } = {}) {
      const key = typeof workspace === 'string' ? workspace : ''
      const info = typeof stagesInfoForWorkspace === 'function'
        ? stagesInfoForWorkspace(key)
        : { stages: typeof stagesForWorkspace === 'function' ? stagesForWorkspace(key) : null, error: null }
      const model = buildFlows({ workspace: key, ...(info.stages === null ? {} : { stages: info.stages }) })
      // `buildFlows` only knows the model; a broken project file is a read
      // diagnostic for the panel, not a flow override (the project runs without
      // stages in that case).
      return typeof info.error === 'string' && info.error !== '' ? { ...model, stagesError: info.error } : model
    },
    /** Live agents (one per running session), with the project and team each belongs to. */
    agents() {
      return agentRuntime.list().map(agent => {
        const info = agent.info()
        const project = describeWorkspace(info.cwd)
        let team
        try {
          team = teams === undefined ? undefined : teams.isEnabled(agent)
        } catch {
          team = undefined
        }
        return {
          sessionId: agent.id,
          status: agent.status() ?? null,
          preset: info.preset ?? null,
          cwd: info.cwd ?? null,
          workspaceTitle: project.workspaceTitle,
          workspacePath: project.workspacePath,
          role: roleOf(agent.id),
          team: typeof team === 'boolean' ? team : null,
        }
      })
    },
    /** Team board of one lead session; empty when the session is not live or teams are off. */
    teamTasks(sessionId) {
      const agent = agentRuntime.get(sessionId)
      if (teams === undefined || agent === undefined) return { enabled: false, items: [] }
      try {
        const items = teams.listTasks(agent)
        if (items === undefined) return { enabled: false, items: [] }
        return { enabled: teams.isEnabled(agent), items }
      } catch (error) {
        return { enabled: false, items: [], error: error?.message ?? String(error) }
      }
    },
    getTask(id) {
      refreshProjects()
      return runtime.store?.get('tasks', id)?.task
    },
    listDecisions({ includeSuppressed, limit } = {}) {
      const rows = (runtime.store?.entries('decisions') ?? [])
        .map(([, row]) => row.decision)
        .filter(row => includeSuppressed === true || row.suppressed === undefined)
        .sort((left, right) => right.seq - left.seq)
      return rows.slice(0, limit ?? 20)
    },
    deadLetters() {
      if (runtime.bus === undefined) return []
      return runtime.bus.deadLetters().map(letter => {
        const match = /^(.+)-(\d+)$/.exec(letter.key)
        const seq = Number(match?.[2])
        const event = Number.isSafeInteger(seq) ? runtime.store.get('log', eventIdOf(seq))?.event : undefined
        return {
          ...letter,
          subscriptionId: match?.[1] ?? null,
          seq: Number.isSafeInteger(seq) ? seq : null,
          eventId: event?.id ?? null,
          type: event?.type ?? null,
          source: event?.source ?? null,
          partition: event?.partition ?? null,
          subject: event?.subject ?? null,
        }
      })
    },
  }

  return methods
}
