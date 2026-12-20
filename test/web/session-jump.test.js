import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk, DICTS } from '../helpers/client-chunks.mjs'

/**
 * Session header: "back to the requirement".
 *
 * The header action is rendered by the conversation UI, not by this panel, so it
 * is exercised the way the host does it: register the component, give it the
 * props its `inject` thunk returns, and click the chip. The jump itself goes
 * through the panel store, which is what a real mount reads.
 */

const PANEL_ID = 'workbench'
const SELECTION_KEY = 'dsh-baton-loop:selection:v1'
const PROJECT_KEY = 'dsh-baton-loop:project:v1'

/** Minimal `localStorage`: only the methods the panel touches. */
function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: key => { map.delete(key) },
  }
}

/**
 * Load `client.js` with a recording React stub, so a component can be rendered,
 * its effect run, and its state updated the way the host would.
 */
function loadClient({ storage = memoryStorage() } = {}) {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  globalThis.window = globalThis.window ?? {}
  globalThis.window.localStorage = storage
  let captured
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }

  const hooks = { cursor: 0, states: [], effects: [] }
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const index = hooks.cursor++
      if (hooks.states[index] === undefined) hooks.states[index] = { value: initial }
      const slot = hooks.states[index]
      return [slot.value, next => { slot.value = typeof next === 'function' ? next(slot.value) : next }]
    },
    useEffect(effect) { hooks.effects.push(effect) },
    useSyncExternalStore: () => ({}),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  assert.ok(captured !== undefined, 'client bundle must call __ModuleLoader__.load')

  const factory = captured.factory(require)
  return {
    factory,
    storage,
    /** One render: reset the hook cursor, capture the effects it registers. */
    render(component, props) {
      hooks.cursor = 0
      hooks.effects = []
      return component(props)
    },
    states: hooks.states,
    get effects() { return hooks.effects },
  }
}

/** Resolve every pending promise turn created by an effect. */
function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

/** Minimal `ui-layout`: records which panel the shell was asked to show. */
function fakeLayout() {
  const page = {
    selected: [],
    panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
    selectPanel(panelId) { page.selected.push(panelId) },
  }
  return page
}

/** Mount the plugin the way Cordis does, capturing slots and registrations. */
async function mount(client, { remote, layout, dict } = {}) {
  const t = key => (dict !== undefined && Object.hasOwn(dict, key) ? dict[key] : key)
  const registrations = []
  const seats = []
  const disposers = []
  const slots = {
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
    inject(name, callback) {
      seats.push(name)
      return callback()
    },
  }
  const effect = factory => {
    const dispose = factory()
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  const scope = {
    remote: { workbench: remote },
    get: service => (service === 'slots' ? slots : undefined),
    inject(names, callback) {
      if (!names.includes('layout')) return
      if (layout !== undefined) callback({ layout, effect })
    },
    locale: { bind: () => t },
    effect,
  }
  const ctx = {
    effect,
    locale: { register() {}, bind: () => t },
    remote: { $mount: async () => {} },
    inject(names, callback) {
      if (names.includes('uiSession')) {
        callback({ uiSession: undefined, effect })
        return
      }
      assert.deepEqual(names, ['remote.workbench'], 'the panel resolves inside its Remote scope')
      callback(scope)
    },
  }
  await client.factory.apply(ctx)
  return {
    registrations,
    seats,
    disposers,
    action: registrations.find(row => row.options.id === 'issue-back'),
  }
}

/** A Remote namespace where every method answers `{ items: [] }` except overrides. */
function fakeRemote(overrides = {}) {
  return new Proxy({}, {
    get(target, name) {
      if (Object.hasOwn(overrides, name)) return overrides[name]
      return () => Promise.resolve({ items: [] })
    },
  })
}

test('a session finds the requirement it is bound to', () => {
  const { factory } = loadClient()
  const { issueForSession } = factory.core
  const issues = [
    { id: 'lead', leadSessionId: 'sess-lead', mainSessionId: 'sess-main' },
    { id: 'created', leadSessionId: null, mainSessionId: 'sess-lead' },
    { id: 'other', leadSessionId: 'sess-other', mainSessionId: 'sess-other-main' },
  ]
  assert.equal(issueForSession(issues, 'sess-lead').id, 'lead', 'the lead binding wins over a creator binding')
  assert.equal(issueForSession(issues, 'sess-main').id, 'lead', 'the creator binding still answers')
  assert.equal(issueForSession(issues, 'sess-other').id, 'other')
  assert.equal(issueForSession(issues, 'nobody'), null)
  assert.equal(issueForSession([], 'sess-lead'), null)
  assert.equal(issueForSession([{ id: 'closed', state: 'closed', mainSessionId: 'sess-main' }], 'sess-main').id,
    'closed', 'a closed requirement still owns its session, so the way back stays')
  assert.equal(issueForSession(undefined, 'sess-lead'), null, 'a missing snapshot is not a match')
  assert.equal(issueForSession(issues, ''), null, 'without a session there is nothing to look up')
  assert.equal(issueForSession(issues, undefined), null)
  assert.equal(issueForSession([null, 'x', { id: 'nulllead', leadSessionId: null }], 'sess-lead'), null,
    'malformed rows are skipped rather than treated as bound')
})

test('the header action registers compactly and hides for an unbound session', async () => {
  const client = loadClient()
  const { action, seats } = await mount(client, { remote: fakeRemote(), layout: fakeLayout() })
  assert.ok(action !== undefined, 'the plugin registers a conversation.session.header.actions entry')
  assert.equal(action.options.name, 'conversation.session.header.actions')
  assert.equal(action.options.order, 5, 'the contextual "go back" sits before the shipped actions')
  assert.ok(seats.includes('conversation.session.header.actions'),
    'the seat is declared by the conversation UI, so it is injected rather than registered directly')
  const props = action.options.inject()
  assert.equal(typeof props.open, 'function')

  const remote = fakeRemote({ listIssues: async () => ({ items: [{ id: 'abcdef0', leadSessionId: 'sess-other' }] }) })
  const tree = client.render(action.component, { ...props, remote, sessionId: 'sess-none' })
  assert.equal(tree, null, 'nothing is drawn while the snapshot is in flight')
  client.effects[0]()
  await flush()
  assert.equal(client.states[0].value, null)
  assert.equal(client.render(action.component, { ...props, remote, sessionId: 'sess-none' }), null,
    'a session bound to nothing adds no chip to the header')
})

test('the chip jumps to the bound requirement and opens the whole page', async () => {
  const client = loadClient()
  const page = fakeLayout()
  const { action } = await mount(client, { remote: fakeRemote(), layout: page, dict: DICTS.zh })
  const issue = { id: 'issue-abcdef0', title: 'Fix the header', leadSessionId: 'sess-1' }
  const remote = fakeRemote({ listIssues: async () => ({ items: [issue] }) })
  const props = { ...action.options.inject(), remote, sessionId: 'sess-1' }
  const code = `#${client.factory.core.issueCode(issue.id)}`
  const label = DICTS.zh.backToIssue.replace('{code}', code)

  assert.equal(client.render(action.component, props), null)
  client.effects[0]()
  await flush()
  const chip = client.render(action.component, props)
  assert.equal(chip.type, 'button')
  assert.equal(chip.props.className, 'wb-jump')
  assert.equal(chip.props['aria-label'], label, 'the label comes from the dictionary with the code filled in')
  assert.equal(chip.props.title, `${label} · Fix the header`, 'the tooltip still names the requirement')
  assert.equal(chip.props.type, 'button')
  const [, text] = chip.children
  assert.equal(text.props.className, 'wb-jump-label')
  assert.equal(text.children[0], label, 'the visible text says "back to requirement" plus the code, not just the code')
  assert.match(text.children[0], /^回到需求 #\d{5}$/, 'the label explains the code instead of showing a bare id')
  assert.ok(!text.children[0].includes('…'), 'the visible label is never ellipsized')
  assert.ok(!text.children[0].includes(issue.title), 'the requirement title stays out of the header label')

  chip.props.onClick()
  assert.deepEqual(page.selected, [PANEL_ID], 'the click selects the workbench page')
  assert.deepEqual(JSON.parse(client.storage.getItem(SELECTION_KEY)), { issueId: issue.id, tab: 'req' },
    'the selection persists, so a fresh mount lands on the same requirement')
})

test('the header chip speaks each dictionary language and stays visually prominent', async () => {
  const css = chunk('client.styles.js').stylesheet(Object.fromEntries(
    ['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT'].map(name => [name, name]),
  ))
  const jump = css.slice(css.indexOf('.wb-jump{'), css.indexOf('.wb-jump svg{'))
  assert.ok(jump.includes('border:1px solid VAR') || jump.includes('border:1px solid ACCENT'),
    'the chip has an accent border')
  assert.ok(jump.includes('background:${SELECTED}') || jump.includes('background:SELECTED'),
    'the chip has a tinted accent fill')
  assert.ok(jump.includes('font-weight:600'), 'the chip reads heavier than body text')
  assert.ok(jump.includes('min-height:30px') && jump.includes('white-space:nowrap'),
    'the chip is tall enough to notice and never wraps')
  assert.ok(css.includes('.wb-jump:hover{background:') && css.includes('.wb-jump:focus-visible{outline:2px solid'),
    'hover and focus-visible are clearly marked')

  for (const [lang, dict] of Object.entries(DICTS)) {
    assert.ok(dict.backToIssue.includes('{code}'), `${lang} backToIssue must keep the {code} placeholder`)
    const client = loadClient()
    const { action } = await mount(client, { remote: fakeRemote(), layout: fakeLayout(), dict })
    const issue = { id: 'issue-abcdef0', title: 'Fix the header', leadSessionId: 'sess-1' }
    const remote = fakeRemote({ listIssues: async () => ({ items: [issue] }) })
    const props = { ...action.options.inject(), remote, sessionId: 'sess-1' }
    client.render(action.component, props)
    client.effects[0]()
    await flush()
    const chip = client.render(action.component, props)
    const visible = chip.children[1].children[0]
    const code = `#${client.factory.core.issueCode(issue.id)}`
    assert.equal(visible, dict.backToIssue.replace('{code}', code))
    assert.ok(visible.includes(code) && !visible.includes(issue.title))
  }
})

test('without the optional layout service the click still records the jump', async () => {
  const client = loadClient()
  const { action } = await mount(client, { remote: fakeRemote() })
  const props = action.options.inject()
  assert.doesNotThrow(() => props.open({ id: 'issue-1' }))
  assert.deepEqual(JSON.parse(client.storage.getItem(SELECTION_KEY)), { issueId: 'issue-1', tab: 'req' },
    'the pending jump survives a host without ui-layout')
})

test('jump requests are persisted, replayed once, and observed while mounted', () => {
  const client = loadClient()
  const { sessionJump, panel } = client.factory.core
  const seen = []
  const stop = sessionJump.subscribe(issueId => seen.push(issueId))
  sessionJump.request('issue-1')
  assert.deepEqual(JSON.parse(client.storage.getItem(SELECTION_KEY)), { issueId: 'issue-1', tab: 'req' })
  assert.equal(panel.get().issueId, 'issue-1')
  assert.deepEqual(seen, ['issue-1'], 'a mounted page hears the jump immediately')
  assert.equal(sessionJump.take(), 'issue-1')
  assert.equal(sessionJump.take(), null, 'the mount replay is consumed once')
  stop()
  sessionJump.request('issue-2')
  assert.deepEqual(seen, ['issue-1'], 'an unsubscribed page hears nothing')
  assert.equal(sessionJump.request(''), undefined)
  assert.equal(panel.get().issueId, 'issue-2', 'an empty id is ignored instead of clearing the selection')
})

test('a jump loads the requirement and widens a stale project filter', async () => {
  const client = loadClient({ storage: memoryStorage({ [PROJECT_KEY]: 'project-other' }) })
  const issue = { id: 'issue-1', title: 'One', state: 'in_progress', workspaceId: 'project-one' }
  const remote = fakeRemote({
    listIssues: async () => ({ items: [issue] }),
    getIssue: async () => ({ issue, comments: [], decisions: [] }),
  })
  await client.factory.core.jumpToIssue(remote, key => key, 'issue-1')
  const state = client.factory.core.panel.get()
  assert.equal(state.issueId, 'issue-1')
  assert.equal(state.tab, 'req', 'a jump always lands on the requirement tab')
  assert.equal(state.issue.id, 'issue-1', 'the detail is loaded without a second click')
  assert.equal(state.busy, false)
  assert.equal(state.project, 'project-one', 'the list filter follows the requirement instead of hiding it')
})

test('a jump keeps an "all projects" filter and reports a failed load', async () => {
  const all = loadClient({ storage: memoryStorage({ [PROJECT_KEY]: '' }) })
  const issue = { id: 'issue-2', workspaceId: 'project-two' }
  await all.factory.core.jumpToIssue(fakeRemote({
    listIssues: async () => ({ items: [issue] }),
    getIssue: async () => ({ issue, comments: [], decisions: [] }),
  }), key => key, 'issue-2')
  assert.equal(all.factory.core.panel.get().project, '', '"all projects" already shows every row')

  const failing = loadClient()
  await failing.factory.core.jumpToIssue(fakeRemote({
    getIssue: async () => { throw new Error('no such issue: gone') },
  }), key => key, 'gone')
  const state = failing.factory.core.panel.get()
  assert.equal(state.busy, false)
  assert.match(state.error, /^failed: no such issue: gone$/)
})
