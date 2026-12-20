import assert from 'node:assert/strict'
import { basename } from 'node:path'
import test from 'node:test'
import { createQueries } from '../../src/api/queries.js'
import { toPathKey } from '../../src/storage/store.js'
import { Bus } from '../../src/domain/bus.js'

/**
 * The panel's event tab reads `listEvents`. Two things there are easy to get
 * wrong and impossible to see from the UI: project attribution must come from
 * the mapping written next to the event (never a replay of history), and the
 * cursor must reach events below the newest page — the whole reason the tab
 * exists is that "283 events" used to hide all but a count.
 */
function queriesOf({ events = [], projects = {}, decisions = {}, registered, entriesOnly = false, counts, onTables } = {}) {
  const tables = {
    log: Object.fromEntries(events.map(event => [event.id, { event }])),
    meta: Object.fromEntries(Object.entries(projects).map(([key, value]) => [toPathKey(key), { value }])),
    decisions: Object.fromEntries(Object.entries(decisions).map(([key, decision]) => [key, { decision }])),
    issues: {},
  }
  onTables?.(tables)
  const entries = table => {
    if (counts !== undefined) counts.entries[table] = (counts.entries[table] ?? 0) + 1
    return Object.entries(tables[table] ?? {})
  }
  const get = (table, key) => {
    if (counts !== undefined) counts.gets[table] = (counts.gets[table] ?? 0) + 1
    const rows = tables[table] ?? {}
    return rows[table === 'meta' ? toPathKey(key) : key]
  }
  const peek = (table, key) => {
    if (counts !== undefined) {
      counts.peeks ??= {}
      counts.peeks[table] = (counts.peeks[table] ?? 0) + 1
    }
    const rows = tables[table] ?? {}
    return rows[table === 'meta' ? toPathKey(key) : key]
  }
  const store = entriesOnly ? { entries } : { entries, get, peek }
  return createQueries({
    agentRuntime: { list: () => [], get: () => undefined },
    teams: undefined,
    runtime: { store, ...(entriesOnly ? {} : { bus: new Bus(store, { maxDepth: 3 }) }) },
    refreshProjects: () => {},
    listRegistryWorkspaces: () => registered,
    describeWorkspace: () => ({ id: null, path: null, title: null }),
    roleOf: id => (id === 'session-dev' ? 'bot-dev' : null),
  })
}

function eventAt(seq, extra = {}) {
  return {
    id: `ev-${seq}`,
    seq,
    ts: 1_700_000_000_000 + seq,
    source: 'panel',
    type: 'issue.commented',
    partition: 'issue:iss-1',
    subject: { kind: 'issue', id: 'iss-1' },
    depth: 0,
    payload: { issueId: 'iss-1', bySessionId: 'session-dev' },
    ...extra,
  }
}


test('the event cursor reaches every page, newest first', () => {
  const events = Array.from({ length: 250 }, (_, index) => eventAt(index + 1))
  const queries = queriesOf({ events })

  const first = queries.listEvents({ limit: 100 })
  assert.equal(first.total, 250)
  assert.equal(first.items.length, 100)
  assert.equal(first.hasMore, true)
  assert.equal(first.items[0].seq, 250, 'newest first')
  assert.equal(first.items.at(-1).seq, 151)

  const second = queries.listEvents({ limit: 100, before: 151 })
  assert.equal(second.items[0].seq, 150)
  assert.equal(second.items.at(-1).seq, 51)
  assert.equal(second.hasMore, true)
  assert.equal(second.total, 250, 'the total does not shrink while paging')

  const third = queries.listEvents({ limit: 100, before: 51 })
  assert.equal(third.items.length, 50)
  assert.equal(third.hasMore, false)
  assert.equal(third.items.at(-1).seq, 1)
})

test('the page size is clamped so one request cannot dump the whole log', () => {
  const events = Array.from({ length: 250 }, (_, index) => eventAt(index + 1))
  const queries = queriesOf({ events })
  assert.equal(queries.listEvents({ limit: 5000 }).items.length, 200)
  assert.equal(queries.listEvents({ limit: 0 }).items.length, 1)
  assert.equal(queries.listEvents({}).items.length, 100, 'default page')
})

test('project attribution is the recorded mapping, and chips keep their counts while filtered', () => {
  const events = [eventAt(1), eventAt(2), eventAt(3), eventAt(4)]
  const queries = queriesOf({
    events,
    projects: {
      'eventProject:ev-1': { workspaceId: 'ws-a', path: '/code/alpha' },
      'eventProject:ev-2': { workspaceId: 'ws-a', path: '/code/alpha' },
      'eventProject:ev-3': { workspaceId: 'ws-b', path: '/code/beta' },
    },
    registered: [{ id: 'ws-a', title: 'Alpha', path: '/code/alpha' }, { id: 'ws-b', title: 'Beta', path: '/code/beta' }],
  })

  const all = queries.listEvents({ limit: 100 })
  const byKey = new Map(all.projects.map(item => [item.key, item]))
  assert.equal(byKey.get('ws-a').count, 2)
  assert.equal(byKey.get('ws-a').title, 'Alpha')
  assert.equal(byKey.get('ws-b').count, 1)
  assert.equal(byKey.get('(none)').count, 1, 'an event with no recorded project is not guessed into one')
  assert.equal(byKey.get('(none)').title, null, 'the panel supplies the "unattributed" wording')

  const alpha = queries.listEvents({ limit: 100, workspace: 'ws-a' })
  assert.equal(alpha.total, 2)
  assert.deepEqual(alpha.items.map(item => item.seq), [2, 1])
  assert.equal(alpha.projects.length, 3, 'the filter chips still describe every project')
  assert.equal(alpha.items.every(item => item.project.id === 'ws-a'), true)

  assert.equal(queries.listEvents({ limit: 100, workspace: '(none)' }).total, 1)
  assert.equal(queries.listEvents({ limit: 100, workspace: '' }).total, 4, 'empty string means every project')
})

test('a row carries the actor, its bot, and the wake decision that event got', () => {
  const queries = queriesOf({
    events: [
      eventAt(2, { payload: { issueId: 'iss-1', bySessionId: 'session-dev' } }),
      eventAt(1, { payload: { by: 'human', issueId: 'iss-1' } }),
    ],
    decisions: {
      'dispatch-2': {
        eventId: 'ev-2',
        seq: 2,
        type: 'issue.commented',
        level: 'L2',
        mode: 'reuse',
        sessionId: 'session-dev',
        suppressed: 'quiet_hours',
        reason: 'inside the quiet window',
        decidedAt: 1_700_000_000_500,
      },
    },
  })
  const { items } = queries.listEvents({ limit: 100 })
  const commented = items.find(item => item.seq === 2)
  assert.equal(commented.by, 'session-dev')
  assert.equal(commented.byRole, 'bot-dev')
  assert.equal(commented.decision.level, 'L2')
  assert.equal(commented.decision.mode, 'reuse')
  assert.equal(commented.decision.suppressed, 'quiet_hours')
  assert.equal(commented.decision.sessionId, 'session-dev')
  assert.equal(commented.decision.decidedAt, 1_700_000_000_500)

  const human = items.find(item => item.seq === 1)
  assert.equal(human.by, 'human')
  assert.equal(human.byRole, null)
  assert.equal(human.decision, null, 'an event with no decision row says so instead of inventing one')
  assert.equal(human.payload.by, 'human')
})

test('an empty or missing store yields an empty page, not a crash', () => {
  const empty = queriesOf({})
  assert.deepEqual(empty.listEvents({ limit: 100 }), { items: [], total: 0, hasMore: false, projects: [] })

  const broken = createQueries({
    agentRuntime: { list: () => [], get: () => undefined },
    teams: undefined,
    runtime: {},
    refreshProjects: () => {},
    listRegistryWorkspaces: () => [],
    describeWorkspace: () => ({ id: null, path: null, title: null }),
    roleOf: () => null,
  })
  assert.deepEqual(broken.listEvents({ limit: 100 }).items, [])
})

/** Old listEvents, kept verbatim as the equivalence oracle. */
function referenceListEvents({ events = [], projects = {}, decisions = {}, registered }, { limit, workspace, before } = {}) {
  const roleOf = id => (id === 'session-dev' ? 'bot-dev' : null)
  const meta = new Map(Object.entries(Object.fromEntries(Object.entries(projects).map(([key, value]) => [toPathKey(key), { value }]))))
  const decisionMap = new Map()
  for (const decision of Object.values(decisions)) {
    if (decision === undefined || typeof decision.eventId !== 'string') continue
    if (decisionMap.has(decision.eventId)) continue
    decisionMap.set(decision.eventId, decision)
  }
  const projectOf = event => {
    const value = meta.get(toPathKey(`eventProject:${event.id}`))?.value
    if (value === null || typeof value !== 'object') return null
    const id = typeof value.workspaceId === 'string' && value.workspaceId !== '' ? value.workspaceId : null
    const path = typeof value.path === 'string' && value.path !== '' ? value.path : null
    if (id === null && path === null) return null
    return { id, path }
  }
  const projectKey = project => {
    if (project === null || project === undefined) return '(none)'
    if (typeof project.id === 'string' && project.id !== '') return project.id
    if (typeof project.path === 'string' && project.path !== '') return project.path
    return '(none)'
  }
  const titles = new Map((registered ?? []).map(item => [item.id, item.title]))
  const titleOf = project => {
    if (project === null) return null
    if (project.id !== null) {
      const title = titles.get(project.id)
      if (typeof title === 'string' && title !== '') return title
    }
    return project.path === null ? null : basename(project.path)
  }
  const rows = events
    .filter(event => event !== undefined && event !== null)
    .map(event => ({ event, project: projectOf(event) }))
    .sort((left, right) => right.event.seq - left.event.seq)
  const projectsMap = new Map()
  for (const entry of rows) {
    const key = projectKey(entry.project)
    const current = projectsMap.get(key)
    if (current === undefined) {
      projectsMap.set(key, { key, id: entry.project?.id ?? null, path: entry.project?.path ?? null, title: titleOf(entry.project), count: 1 })
    } else current.count += 1
  }
  const scoped = workspace === undefined || workspace === null || workspace === ''
    ? rows
    : rows.filter(entry => projectKey(entry.project) === workspace)
  const remaining = Number.isFinite(before) && before > 0
    ? scoped.filter(entry => entry.event.seq < before)
    : scoped
  const page = Math.max(1, Math.min(Number.isFinite(limit) ? limit : 100, 200))
  const items = remaining.slice(0, page).map(entry => {
    const event = entry.event
    const payload = event.payload ?? {}
    const by = typeof payload.bySessionId === 'string' && payload.bySessionId !== ''
      ? payload.bySessionId
      : typeof payload.by === 'string' && payload.by !== '' ? payload.by : null
    const decision = decisionMap.get(event.id)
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
  })
  return {
    items,
    total: scoped.length,
    hasMore: remaining.length > items.length,
    projects: [...projectsMap.values()].sort((left, right) => right.count - left.count),
  }
}

test('listEvents matches the full-table reference across paging, filters and project shapes', () => {
  const events = Array.from({ length: 37 }, (_, index) => {
    const seq = index + 1
    const extra = {}
    if (seq % 7 === 0) delete extra.subject
    if (seq % 5 === 0) extra.subject = { kind: 'task', id: `task-${seq}` }
    if (seq % 4 === 0) extra.payload = { issueId: 'iss-1', by: seq % 8 === 0 ? 'human' : 'session-dev' }
    return { ...eventAt(seq, extra), id: `ev-${seq}` }
  }).reverse()
  const projects = {
    'eventProject:ev-1': { workspaceId: 'ws-a', path: '/code/alpha' },
    'eventProject:ev-2': { workspaceId: 'ws-a', path: '/code/alpha' },
    'eventProject:ev-3': { workspaceId: 'ws-b', path: '/code/beta' },
    'eventProject:ev-4': { path: '/code/gamma' },
    'eventProject:ev-5': { workspaceId: 'ws-a' },
    'eventProject:ev-6': { workspaceId: '', path: '' },
    'eventProject:ev-7': 'not-an-object',
    'eventProject:ev-8': { workspaceId: 42, path: '/code/alpha' },
    wake: { issueId: 'iss-1', attempts: 3 },
  }
  const decisions = {
    'dispatch-2': { eventId: 'ev-2', seq: 2, type: 'issue.commented', level: 'L2', mode: 'reuse', sessionId: 'session-dev', suppressed: 'quiet_hours', reason: 'inside the quiet window', decidedAt: 1_700_000_000_500 },
    'dispatch-3': { eventId: 'ev-3', seq: 3, type: 'issue.commented', level: 'L0', mode: 'none', reason: 'not routed' },
    'dispatch-4': { eventId: 'someone-else', seq: 4, level: 'L1', mode: 'fresh' },
    'dispatch-5': { eventId: 42, seq: 5 },
    'dispatch-6': { seq: 6, level: 'L1', mode: 'fresh' },
  }
  const registered = [{ id: 'ws-a', title: 'Alpha', path: '/code/alpha' }, { id: 'ws-b', title: '', path: '/code/beta' }]
  const queries = queriesOf({ events, projects, decisions, registered })
  const data = { events, projects, decisions, registered }
  const cases = [
    {},
    { limit: 5 },
    { limit: 200 },
    { limit: 5000 },
    { limit: 0 },
    { limit: 2.5 },
    { before: 20 },
    { before: 20, limit: 6 },
    { before: 999 },
    { before: -1 },
    { workspace: 'ws-a' },
    { workspace: 'ws-a', limit: 3, before: 30 },
    { workspace: 'ws-b', limit: 10 },
    { workspace: '(none)', limit: 10 },
    { workspace: '/code/gamma', limit: 10 },
    { workspace: '', limit: 10 },
  ]
  for (const args of cases) {
    assert.deepEqual(queries.listEvents(args), referenceListEvents(data, args), JSON.stringify(args))
  }
})

test('listEvents point-reads projects and decisions instead of copying meta and decisions tables', () => {
  const events = Array.from({ length: 40 }, (_, index) => eventAt(index + 1))
  const projects = Object.fromEntries(events.map(event => [`eventProject:${event.id}`, { workspaceId: 'ws-a', path: '/code/alpha' }]))
  for (let index = 0; index < 500; index += 1) projects[`wake:${index}`] = { attempts: 2, payload: 'x'.repeat(200) }
  const decisions = Object.fromEntries(events.map(event => [`dispatch-${event.seq}`, {
    eventId: event.id,
    seq: event.seq,
    level: 'L2',
    mode: 'reuse',
    sessionId: 'session-dev',
    reason: 'follow-up',
    decidedAt: 100 + event.seq,
  }]))
  const counts = { entries: {}, gets: {} }
  const queries = queriesOf({ events, projects, decisions, registered: [{ id: 'ws-a', title: 'Alpha' }], counts })
  const page = queries.listEvents({ limit: 7, before: 30, workspace: 'ws-a' })
  assert.equal(page.items.length, 7)
  assert.equal(page.total, 40)
  assert.equal(counts.entries.meta ?? 0, 0, 'meta is never copied as a table')
  assert.equal(counts.entries.decisions ?? 0, 0, 'decisions are never copied as a table')
  assert.equal(counts.entries.log, 1, 'the lazy bus index scans the log table once')
  assert.equal(counts.gets.decisions, 7, 'decisions are fetched only for the page')
  assert.equal(counts.gets.log, 7, 'only the seven page events read their payloads')
  assert.equal(counts.gets.meta, 41, 'one point read per event for project attribution, plus the index version')
  assert.equal(counts.peeks.log, 40, 'metadata validation peeks every live row without copying payloads')
})

test('listEvents still works against a minimal entries-only store double', () => {
  const events = [eventAt(2), eventAt(1)]
  const projects = { 'eventProject:ev-2': { workspaceId: 'ws-a', path: '/code/alpha' } }
  const decisions = { 'dispatch-2': { eventId: 'ev-2', level: 'L2', mode: 'reuse', reason: 'ok', decidedAt: 5 } }
  const registered = [{ id: 'ws-a', title: 'Alpha' }]
  const withGet = queriesOf({ events, projects, decisions, registered })
  const entriesOnly = queriesOf({ events, projects, decisions, registered, entriesOnly: true })
  for (const args of [{}, { workspace: 'ws-a' }, { before: 2 }, { limit: 1 }]) {
    assert.deepEqual(entriesOnly.listEvents(args), withGet.listEvents(args))
  }
})

test('a 5000-event listEvents stays point-query based across pages', () => {
  const total = 5000
  const events = Array.from({ length: total }, (_, index) => eventAt(index + 1))
  const projects = {}
  for (const event of events) {
    projects[`eventProject:${event.id}`] = { workspaceId: `ws-${event.seq % 3}`, path: `/code/p${event.seq % 3}` }
  }
  for (let index = 0; index < total; index += 1) projects[`wake:${index}`] = { eventId: `ev-${index}`, state: { attempts: 1, payload: 'y'.repeat(300) } }
  const decisions = {}
  for (const event of events) {
    decisions[`dispatch-${event.seq}`] = { eventId: event.id, seq: event.seq, level: 'L1', mode: 'fresh', reason: 'ok', decidedAt: event.seq }
  }
  const counts = { entries: {}, gets: {} }
  const queries = queriesOf({ events, projects, decisions, registered: [], counts })
  let before
  for (let page = 0; page < 4; page += 1) {
    const result = queries.listEvents({ limit: 200, workspace: 'ws-1', before })
    assert.equal(result.total, Math.ceil(total / 3))
    assert.equal(result.items.length, 200)
    assert.equal(result.items[0].decision.level, 'L1')
    before = result.items.at(-1).seq
  }
  assert.equal(counts.entries.meta ?? 0, 0)
  assert.equal(counts.entries.decisions ?? 0, 0)
  assert.equal(counts.entries.log, 1, 'the warm bus index is not rebuilt per page')
  assert.equal(counts.gets.log, 800, 'only the four pages of payloads are read')
  assert.equal(counts.peeks.log, 20000, 'each page validates the cached metadata against live rows')
})

test('workspace-filtered pages cover every matching event once with stable totals and chips', () => {
  const events = Array.from({ length: 45 }, (_, index) => eventAt(index + 1))
  const projects = {}
  for (const event of events) {
    projects[`eventProject:${event.id}`] = {
      workspaceId: event.seq % 2 === 0 ? 'ws-a' : 'ws-b',
      path: event.seq % 2 === 0 ? '/code/alpha' : '/code/beta',
    }
  }
  const decisions = {}
  for (const event of events) {
    decisions[`dispatch-${event.seq}`] = { eventId: event.id, seq: event.seq, level: 'L2', mode: 'reuse', reason: 'ok', decidedAt: event.seq }
  }
  const registered = [{ id: 'ws-a', title: 'Alpha', path: '/code/alpha' }, { id: 'ws-b', title: 'Beta', path: '/code/beta' }]
  const queries = queriesOf({ events, projects, decisions, registered })
  const seen = []
  let before
  while (true) {
    const page = queries.listEvents({ workspace: 'ws-a', limit: 7, before })
    assert.equal(page.total, 22)
    assert.deepEqual(page.projects.map(item => [item.key, item.count]), [['ws-b', 23], ['ws-a', 22]])
    assert.equal(page.items.every(item => item.project.id === 'ws-a'), true)
    assert.equal(page.items.every(item => item.decision.mode === 'reuse'), true)
    seen.push(...page.items.map(item => item.seq))
    if (!page.hasMore) break
    before = page.items.at(-1).seq
  }
  assert.deepEqual(seen, Array.from({ length: 22 }, (_, index) => 44 - index * 2))
  assert.equal(new Set(seen).size, seen.length, 'pages do not repeat an event')

  const boundary = queries.listEvents({ workspace: 'ws-a', before: 44, limit: 1 })
  assert.deepEqual(boundary.items.map(item => item.seq), [42], 'before excludes the cursor event itself')
  assert.equal(boundary.total, 22, 'total ignores the before cursor')
  assert.equal(boundary.projects.length, 2)
  const tail = queries.listEvents({ workspace: 'ws-a', before: 2 })
  assert.deepEqual(tail.items, [])
  assert.equal(tail.hasMore, false)
  assert.equal(tail.total, 22)
})

test('a 3000-event listEvents reads only page payloads across repeated calls', () => {
  const total = 3000
  const events = Array.from({ length: total }, (_, index) => eventAt(index + 1, {
    payload: { issueId: 'iss-1', bySessionId: 'session-dev', text: 'x'.repeat(120) },
  }))
  const projects = {}
  const decisions = {}
  for (const event of events) {
    projects[`eventProject:${event.id}`] = { workspaceId: `ws-${event.seq % 3}`, path: `/code/p${event.seq % 3}` }
    decisions[`dispatch-${event.seq}`] = { eventId: event.id, seq: event.seq, level: 'L1', mode: 'fresh', reason: 'ok', decidedAt: event.seq }
  }
  const counts = { entries: {}, gets: {} }
  const queries = queriesOf({ events, projects, decisions, registered: [], counts })
  for (let round = 0; round < 10; round += 1) {
    const result = queries.listEvents({ limit: 50 })
    assert.equal(result.items.length, 50)
    assert.equal(result.items[0].seq, total)
    assert.equal(result.total, total)
  }
  assert.equal(counts.entries.log, 1, 'the lazy index reads the log table once')
  assert.equal(counts.gets.log, 500, 'ten pages read ten times fifty event payloads')
  assert.equal(counts.peeks.log, 30000, 'ten pages peek all 3000 live rows without copying them')
  assert.equal(counts.gets.decisions, 500)
})

test('listEvents drops a live-deleted log row even after the bus index was warmed', () => {
  const events = [eventAt(1), eventAt(2), eventAt(3)]
  const projects = {
    'eventProject:ev-1': { workspaceId: 'ws-a', path: '/code/alpha' },
    'eventProject:ev-2': { workspaceId: 'ws-a', path: '/code/alpha' },
    'eventProject:ev-3': { workspaceId: 'ws-b', path: '/code/beta' },
  }
  const decisions = {
    'dispatch-2': { eventId: 'ev-2', seq: 2, level: 'L2', mode: 'reuse', reason: 'ok', decidedAt: 2 },
  }
  let tables
  const queries = queriesOf({
    events,
    projects,
    decisions,
    registered: [{ id: 'ws-a', title: 'Alpha' }],
    onTables: value => { tables = value },
  })
  const warmed = queries.listEvents({ limit: 10 })
  assert.equal(warmed.total, 3)
  assert.deepEqual(warmed.items.map(item => item.seq), [3, 2, 1])
  assert.equal(warmed.hasMore, false)

  delete tables.log['ev-3']
  const after = queries.listEvents({ limit: 10 })
  assert.equal(after.total, 2, 'the deleted row is no longer counted')
  assert.deepEqual(after.items.map(item => item.seq), [2, 1])
  assert.equal(after.hasMore, false)
  assert.deepEqual(after.projects.map(item => [item.key, item.count]), [['ws-a', 2]])
  assert.equal(after.items[0].decision.mode, 'reuse')

  delete tables.log['ev-1']
  const page = queries.listEvents({ limit: 1 })
  assert.equal(page.total, 1)
  assert.deepEqual(page.items.map(item => item.seq), [2])
  assert.equal(page.hasMore, false)
  assert.deepEqual(page.projects.map(item => [item.key, item.count]), [['ws-a', 1]])
})
