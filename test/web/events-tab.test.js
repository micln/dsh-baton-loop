import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'

/**
 * The event tab exists because "283 events" in the header used to be a number
 * with nothing behind it. These tests pin what the tab must always show: a row
 * per event (who fired it, what it did, what happened next), visible feedback
 * for loading/empty/failure, and a project filter that never disagrees with
 * the list it filters.
 */
function loadClientBundle() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children } }
    },
    useState: value => [value, () => {}],
    useEffect: () => {},
    useSyncExternalStore: () => ({}),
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

const core = loadClientBundle().core
const dict = lang => key => (Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : key)

function tree(node, out = { text: '', elements: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) {
    for (const child of node) tree(child, out)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.text += String(node)
    return out
  }
  out.elements.push(node)
  tree(node.props?.children, out)
  return out
}

const event = (seq, extra = {}) => ({
  id: `ev-${seq}`,
  seq,
  ts: Date.now() - seq * 1000,
  source: 'panel',
  type: 'issue.commented',
  partition: 'issue:iss-1',
  subjectKind: 'issue',
  subjectId: 'iss-1',
  depth: 0,
  by: 'human',
  byRole: null,
  project: { id: 'ws-a', path: '/code/alpha', title: 'Alpha' },
  payload: { issueId: 'iss-1', bySessionId: 'human' },
  decision: null,
  ...extra,
})

const stateOf = extra => ({
  events: [],
  eventsTotal: 0,
  eventsHasMore: false,
  eventsProject: '',
  eventProjects: [],
  eventsBusy: false,
  eventsLoaded: true,
  roles: [],
  ...extra,
})

test('the tab is one of the panel tabs and opens on every project', () => {
  assert.deepEqual(core.TABS, ['req', 'events', 'flows', 'roles', 'settings'])
  assert.equal(core.tabOf('events'), 'events')
  // Restoring a stale selection must not land on a tab that no longer exists.
  assert.equal(core.tabOf('nope'), 'req')
  assert.equal(DICTS.en.tabEvents, 'Events')
  assert.equal(DICTS.zh.tabEvents, '事件')
})

test('a row names its actor: the human, the workbench pump, or the bound bot', () => {
  const roles = [{ id: 'bot-dev', name: '开发者' }]
  assert.deepEqual(core.eventActorLabel(dict('zh'), { by: 'human' }, roles), { text: DICTS.zh.actorHuman })
  assert.deepEqual(core.eventActorLabel(dict('en'), { by: 'workbench' }, roles), { text: DICTS.en.eventsWorkbench })
  assert.deepEqual(core.eventActorLabel(dict('zh'), { by: 'session-1', byRole: 'bot-dev' }, roles), { text: '开发者', role: roles[0] })
  const raw = core.eventActorLabel(dict('zh'), { by: 'session-abcdef123456' }, roles)
  assert.equal(raw.text.length > 0 && raw.text.length < 'session-abcdef123456'.length, true, 'an unknown session is shortened, not dumped raw')
  assert.equal(raw.sessionId, 'session-abcdef123456')
  assert.equal(core.eventActorLabel(dict('zh'), { by: null }, roles).text, DICTS.zh.eventsUnknownBy)
})

test('a row shows time, type, source, actor, project and the wake outcome', () => {
  const { text } = tree(core.EventRow({
    t: dict('zh'),
    event: event(12, {
      type: 'issue.started',
      decision: { level: 'L-target', mode: 'reuse', sessionId: 'session-1', preset: null, reason: 'producer named a session', suppressed: null, decidedAt: Date.now() },
    }),
    shell: { titleOf: () => 'S' },
    roles: [],
  }))
  assert.match(text, /#12/)
  assert.match(text, /需求开局/)
  assert.match(text, /panel/, 'source is shown next to the type')
  assert.match(text, /Alpha/, 'project name is shown when the filter is "all"')
  assert.match(text, /生产者指定会话/, 'the wake target is named in words')
  assert.doesNotMatch(text, /L-target/, 'internal level tokens stay out of the DOM')
  assert.doesNotMatch(text, /producer named a session/, 'the decision reason is a log line, not UI text')
})

test('a blocked wake says which gate stopped it, and an unwoken event says so', () => {
  const blocked = tree(core.EventRow({
    t: dict('zh'),
    event: event(13, { decision: { level: 'L2', mode: 'reuse', sessionId: 'session-1', suppressed: 'quiet_hours', decidedAt: Date.now() } }),
    shell: {},
    roles: [],
  }))
  assert.match(blocked.text, /已拦截/)
  assert.match(blocked.text, /静默/)

  const lonely = tree(core.EventRow({ t: dict('zh'), event: event(14), shell: {}, roles: [] }))
  assert.match(lonely.text, new RegExp(DICTS.zh.eventsNoDecision))
})

test('the row is a table row whose payload is folded away by default', () => {
  const row = tree(core.EventRow({ t: dict('zh'), event: event(15, { payload: { issueId: 'iss-1', nested: { deep: true } } }), shell: {}, roles: [] }))
  // The whole row is the disclosure: opening it reveals the subject and payload
  // without adding a line to every collapsed row.
  const details = row.elements.find(node => node.props?.className === 'wb-evrow')
  assert.equal(details.type, 'details', 'each row opens into its payload')
  assert.equal(details.props.open, undefined)
  const cells = row.elements.find(node => node.props?.className?.includes('wb-evsummary'))
  assert.equal(cells.type, 'summary', 'the columns are the disclosure trigger')
  const payload = row.elements.find(node => node.props?.className === 'wb-evpayload')
  assert.equal(payload.type, 'div')
  assert.match(row.text, /issue-1|iss-1/, 'the payload text is rendered inside the disclosure')
  assert.match(row.text, /nested/)
  assert.match(row.text, new RegExp(DICTS.zh.eventsSubject), 'the subject line names what the event is about')
})

test('the filter chips carry counts and switching one restarts from page one', () => {
  const calls = []
  const body = core.EventsBody({
    t: dict('zh'),
    state: stateOf({
      events: [event(2), event(1)],
      eventsTotal: 2,
      eventProjects: [
        { key: 'ws-a', id: 'ws-a', path: '/code/alpha', title: 'Alpha', count: 2 },
        { key: '(none)', id: null, path: null, title: null, count: 1 },
      ],
    }),
    shell: {},
    onProject: key => calls.push(['project', key]),
    onLoadMore: () => calls.push(['more']),
  })
  const rendered = tree(body)
  const segButtons = rendered.elements.filter(node => node.props?.className === 'wb-seg-item')
  assert.deepEqual(segButtons.map(button => button.props.key), ['@all', 'ws-a', '(none)'])
  assert.deepEqual(segButtons.map(button => button.props['data-on']), [true, false, false])
  // The bar counts the rows the current filter will show; the chips count every
  // project, so both are true at once instead of one silently rewriting the other.
  assert.equal(rendered.text.includes('共 2 条事件'), true)
  assert.equal(rendered.text.includes(DICTS.zh.projectNone), true, 'the "(none)" bucket gets a readable name')
  segButtons[1].props.onClick()
  assert.deepEqual(calls, [['project', 'ws-a']])
  // Clicking the chip that is already active must not refetch.
  segButtons[0].props.onClick()
  assert.deepEqual(calls, [['project', 'ws-a']])
})

test('the tab is laid out as a table: one header, one aligned row per event', () => {
  const body = tree(core.EventsBody({
    t: dict('zh'),
    state: stateOf({ events: [event(2), event(1)], eventsTotal: 2 }),
    shell: {},
    onProject: () => {},
    onLoadMore: () => {},
  }))
  const head = body.elements.find(node => node.props?.className?.includes('wb-evt-head'))
  assert.equal(head.type, 'div', 'the column labels are a real row, not per-row repetition')
  const labels = head.props.children.map(cell => cell.props?.children).flat(Infinity).join(' ')
  for (const key of ['eventsColTime', 'eventsColEvent', 'eventsSource', 'eventsBy', 'eventsProject', 'eventsColWake']) {
    assert.equal(labels.includes(DICTS.zh[key]), true, `header names ${key}`)
  }
  // Rows are components, so render one and inspect its summary: it must carry
  // the same grid template and the same seven cells as the header.
  const rows = body.elements.filter(node => node.type === core.EventRow)
  assert.equal(rows.length, 2, 'one row per event')
  const summary = tree(core.EventRow(rows[0].props)).elements.find(node => node.type === 'summary')
  assert.equal(summary.props.className.includes('wb-evt-grid'), true, 'every row shares the header grid')
  assert.equal(summary.props.children.length, 7, 'six columns plus the disclosure caret')
  // The table scrolls as one block so columns never drift between rows.
  assert.equal(body.elements.some(node => node.props?.className === 'wb-evtable'), true)
})

test('loading, empty, error and "load more" all have visible text', () => {
  const empty = tree(core.EventsBody({ t: dict('zh'), state: stateOf({}), shell: {}, onProject: () => {}, onLoadMore: () => {} }))
  assert.equal(empty.text.includes(DICTS.zh.eventsEmpty), true)

  const loading = tree(core.EventsBody({ t: dict('en'), state: stateOf({ eventsBusy: true }), shell: {}, onProject: () => {}, onLoadMore: () => {} }))
  assert.equal(loading.text.includes(DICTS.en.eventsLoading), true)

  const failed = tree(core.EventsBody({ t: dict('zh'), state: stateOf({ eventsError: '失败: boom' }), shell: {}, onProject: () => {}, onLoadMore: () => {} }))
  assert.equal(failed.text.includes('失败: boom'), true)
  assert.equal(failed.elements.some(node => node.props?.className === 'wb-callout'), true)

  const more = []
  const paged = tree(core.EventsBody({
    t: dict('zh'),
    state: stateOf({ events: [event(1)], eventsHasMore: true }),
    shell: {},
    onProject: () => {},
    onLoadMore: () => more.push('more'),
  }))
  const button = paged.elements.find(node => node.type === 'button' && node.props?.className === 'wb-btn')
  assert.equal(button.props.children[0], DICTS.zh.eventsLoadMore)
  button.props.onClick()
  assert.deepEqual(more, ['more'])
})

test('a host without listEvents says "restart", not "no events"', () => {
  assert.match(DICTS.zh.eventsNeedsRestart, /重启/)
  assert.match(DICTS.en.eventsNeedsRestart, /restart/i)
  // The loader is exported so the old-host branch can be driven without a browser.
  assert.equal(typeof core.loadEvents, 'function')
})

test('the loader pages with the seq cursor and keeps every event it downloaded', async () => {
  const t = dict('zh')
  core.panel.set({
    events: [],
    eventsTotal: 0,
    eventsHasMore: false,
    eventsBefore: 0,
    eventsProject: '',
    eventsBusy: false,
    eventsLoaded: false,
    eventsError: undefined,
  })
  const pages = [
    { items: [{ id: 'ev-3', seq: 3 }, { id: 'ev-2', seq: 2 }], total: 3, hasMore: true, projects: [{ key: 'ws-a', count: 3 }] },
    { items: [{ id: 'ev-1', seq: 1 }], total: 3, hasMore: false, projects: [{ key: 'ws-a', count: 3 }] },
  ]
  const calls = []
  const remote = {
    listEvents: (limit, workspace, before) => {
      calls.push([limit, workspace, before])
      return Promise.resolve({ ok: true, value: pages[calls.length - 1] })
    },
  }

  assert.equal(await core.loadEvents(remote, t, { reset: true }), true)
  assert.deepEqual(calls, [[100, '', 0]])
  assert.deepEqual(core.panel.get().events.map(item => item.seq), [3, 2])
  assert.equal(core.panel.get().eventsBefore, 2)
  assert.equal(core.panel.get().eventsHasMore, true)
  assert.equal(core.panel.get().eventsLoaded, true)

  assert.equal(await core.loadEvents(remote, t), true)
  assert.deepEqual(calls, [[100, '', 0], [100, '', 2]], 'the second page asks for events older than the oldest row')
  assert.deepEqual(core.panel.get().events.map(item => item.seq), [3, 2, 1], 'loaded pages are appended, not replaced')
  assert.equal(core.panel.get().eventsHasMore, false)
})

test('switching the project filter restarts at page one with that project', async () => {
  const t = dict('zh')
  core.panel.set({ events: [{ id: 'ev-9', seq: 9 }], eventsBefore: 9, eventsProject: 'ws-a', eventsLoaded: true })
  const calls = []
  const remote = { listEvents: (limit, workspace, before) => { calls.push([workspace, before]); return Promise.resolve({ ok: true, value: { items: [], total: 0, hasMore: false, projects: [] } }) } }
  await core.loadEvents(remote, t, { reset: true, project: 'ws-a' })
  assert.deepEqual(calls, [['ws-a', 0]])
  assert.deepEqual(core.panel.get().events, [])
})

test('an older host without listEvents is reported, not rendered as an empty log', async () => {
  const t = dict('en')
  core.panel.set({ events: [{ id: 'ev-1', seq: 1 }], eventsError: undefined, eventsLoaded: false })
  const loaded = await core.loadEvents({}, t, { reset: true })
  assert.equal(loaded, false)
  assert.equal(core.panel.get().eventsError, DICTS.en.eventsNeedsRestart)
  assert.deepEqual(core.panel.get().events, [])
})

test('dead letters show the event and error and expose a retry action', () => {
  let retried
  const page = tree(core.EventsBody({
    t: dict('en'),
    state: stateOf({ deadLettersList: [{ key: 'dispatch-7', type: 'issue.started', seq: 7, subscriptionId: 'dispatch', attempts: 3, lastError: 'boom' }] }),
    shell: {},
    onProject: () => {},
    onLoadMore: () => {},
    onRetryDeadLetter: key => { retried = key },
  }))
  assert.match(page.text, /issue\.started/)
  assert.match(page.text, /boom/)
  const button = page.elements.find(node => node.type === 'button' && node.props?.children?.includes('Retry from this event'))
  assert.ok(button, 'the dead letter has a retry button')
  button.props.onClick()
  assert.equal(retried, 'dispatch-7')
})
