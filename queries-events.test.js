import assert from 'node:assert/strict'
import test from 'node:test'
import { createQueries } from './queries.js'
import { toPathKey } from './store.js'

/**
 * The panel's event tab reads `listEvents`. Two things there are easy to get
 * wrong and impossible to see from the UI: project attribution must come from
 * the mapping written next to the event (never a replay of history), and the
 * cursor must reach events below the newest page — the whole reason the tab
 * exists is that "283 events" used to hide all but a count.
 */
function queriesOf({ events = [], projects = {}, decisions = {}, registered } = {}) {
  const tables = {
    log: Object.fromEntries(events.map(event => [event.id, { event }])),
    meta: Object.fromEntries(Object.entries(projects).map(([key, value]) => [toPathKey(key), { value }])),
    decisions: Object.fromEntries(Object.entries(decisions).map(([key, decision]) => [key, { decision }])),
    issues: {},
  }
  return createQueries({
    ctx: { get: () => undefined, agents: { list: () => [] } },
    runtime: { store: { entries: table => Object.entries(tables[table] ?? {}) } },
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
    ctx: { get: () => undefined, agents: { list: () => [] } },
    runtime: {},
    refreshProjects: () => {},
    listRegistryWorkspaces: () => [],
    describeWorkspace: () => ({ id: null, path: null, title: null }),
    roleOf: () => null,
  })
  assert.deepEqual(broken.listEvents({ limit: 100 }).items, [])
})
