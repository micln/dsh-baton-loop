import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk, chunkRequire } from '../helpers/client-chunks.mjs'

/** The id shared by the `main` page and its `sidebar.panellist` row. */
const PANEL_ID = 'workbench'

/** Load `client.js` in this process with the host's module loader stubbed. */
function loadClientBundle() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: value => [value, () => {}],
    useEffect: () => {},
    useSyncExternalStore: () => ({}),
  }
  // `apply()` loads the dictionary and stylesheet chunks through require.async.
  const require = chunkRequire(id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  })
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  assert.ok(captured !== undefined, 'client bundle must call __ModuleLoader__.load')
  return captured.factory(require, { SPEC: chunk('client.spec.js').SPEC })
}

test('header combines navigation and actions, retaining all tab and button callbacks', () => {
  const { core } = loadClientBundle()
  const calls = []
  const header = core.HeadBar({
    t: key => key,
    state: { tab: 'roles', status: { counts: { issues: 2, events: 3 }, deadLetters: 1 }, dev: true },
    onTab: key => calls.push(key),
    onCompose: () => calls.push('compose'),
    onRefresh: () => calls.push('refresh'),
    onRestart: () => calls.push('restart'),
  })
  assert.equal(header.props.className, 'wb-head')
  const [title, tabs, actions] = header.children
  assert.equal(title.type, 'h2')
  assert.equal(tabs.props.className, 'wb-tabs')
  assert.equal(actions.props.className, 'wb-head-right')
  const buttons = tabs.children.flat()
  assert.deepEqual(buttons.map(button => button.props.key), ['req', 'events', 'flows', 'roles', 'settings'])
  assert.deepEqual(buttons.map(button => button.props['data-on']), [false, false, false, true, false])
  for (const button of buttons) button.props.onClick()
  for (const button of actions.children.filter(child => child?.type === 'button')) button.props.onClick()
  assert.deepEqual(calls, ['req', 'events', 'flows', 'roles', 'settings', 'compose', 'restart', 'refresh'])
})

/** Stub enough of the DOM for `apply()` to install its stylesheet. */
function stubDocument() {
  const appended = []
  globalThis.document = {
    createElement: () => ({ dataset: {}, textContent: '', remove: () => {} }),
    head: { appendChild: element => appended.push(element) },
    body: { appendChild: () => {} },
  }
  return appended
}

/** Give the stub document a rendered shell frame, as the host's AppFrame does. */
function stubShell() {
  const appended = stubDocument()
  const frame = {
    collapsed: false,
    hasAttribute: name => name === 'data-sidebar-collapsed' && frame.collapsed,
    contains: node => node === nav,
  }
  const nav = {}
  const menu = {}
  const listeners = new Set()
  const keys = new Set()
  globalThis.document.addEventListener = (type, listener) => { if (type === 'click') listeners.add(listener); if (type === 'keydown') keys.add(listener) }
  globalThis.document.removeEventListener = (type, listener) => { if (type === 'click') listeners.delete(listener); if (type === 'keydown') keys.delete(listener) }
  globalThis.document.documentElement = {}
  globalThis.document.defaultView = { innerWidth: 1440, addEventListener() {}, removeEventListener() {} }
  globalThis.document.querySelector = selector => (selector === '[data-shell-overlay]' ? { parentElement: frame } : null)
  const button = {
    closest: selector => selector === 'nav' ? nav : null,
    querySelector: selector => selector === '[data-baton-loop-panel-icon]' ? {} : null,
  }
  const menuButton = {
    closest: selector => selector === 'button' ? menuButton : selector === '[role="menu"]' ? menu : null,
    getAttribute: name => name === 'role' ? 'menuitem' : null,
    querySelector: selector => selector === '[data-baton-loop-panel-icon]' ? {} : null,
  }
  return {
    appended, frame, listeners, keys, menuButton,
    menuTarget: { closest: selector => selector === 'button' ? menuButton : null },
    key(event) { for (const listener of [...keys]) listener(event) },
    click(target = { closest: selector => selector === 'button' ? button : null }, extra = {}) {
      for (const listener of [...listeners]) listener({ target, ...extra })
    },
  }
}

/** The shell's `MutationObserver`, recorded so the plugin can subscribe. */
class FakeObserver {
  static active = new Set()
  constructor(callback) { this.callback = callback }
  observe() { FakeObserver.active.add(this) }
  disconnect() { FakeObserver.active.delete(this) }
  static notify() { for (const observer of [...FakeObserver.active]) observer.callback() }
}

test('portal row handles asynchronous collapse, HMR overlap and host Tab activation', async () => {
  const client = loadClientBundle()
  const shell = stubShell()
  const previousObserver = globalThis.MutationObserver
  globalThis.MutationObserver = FakeObserver
  let toggles = 0
  const layout = { toggleSidebar() { toggles += 1 } }
  const oldDispose = client.core.watchPanelRowClicks(layout, document)
  const dispose = loadClientBundle().core.watchPanelRowClicks(layout, document)
  assert.equal(shell.listeners.size, 1, 'replacement removes the previous listener')
  oldDispose()
  assert.equal(shell.listeners.size, 1, 'old disposal cannot remove the new listener')
  const otherButton = { closest: selector => selector === '[role="menu"]' ? {} : null, getAttribute: () => 'menuitem', querySelector: () => null }
  shell.click({ closest: () => otherButton })
  shell.click(shell.menuTarget, { defaultPrevented: true })
  await Promise.resolve()
  assert.equal(toggles, 0, 'other menu items, pin buttons and cancelled selections do not collapse')
  shell.click(shell.menuTarget)
  shell.click(shell.menuTarget)
  await Promise.resolve()
  assert.equal(toggles, 1, 'two events before the frame update cannot reverse the toggle')
  shell.frame.collapsed = true
  FakeObserver.notify()
  shell.frame.collapsed = false
  FakeObserver.notify()
  shell.click(shell.menuTarget, { isTrusted: false })
  await Promise.resolve()
  assert.equal(toggles, 1, 'arbitrary synthetic click does not select')
  shell.key({ isTrusted: true, key: 'Tab', target: shell.menuButton })
  shell.click({ closest: selector => selector === 'button' ? shell.menuButton : null }, { isTrusted: false, target: shell.menuButton })
  await Promise.resolve()
  assert.equal(toggles, 2, 'host synthetic click generated by trusted Tab activates the row')
  dispose()
  assert.equal(shell.listeners.size, 0)
  assert.equal(shell.keys.size, 0)
  if (previousObserver === undefined) delete globalThis.MutationObserver
  else globalThis.MutationObserver = previousObserver
})

test('the sidebar entry is a sidebar.panellist row selecting the main page', async () => {
  const client = loadClientBundle()
  const shell = stubShell()
  const styleHost = shell.appended
  const registrations = []
  const injections = []
  const disposers = []
  const previousObserver = globalThis.MutationObserver
  globalThis.MutationObserver = FakeObserver

  // Pretend the previous session had the workbench page open and the sidebar
  // collapsed, so mounting the panel must put both back.
  const stored = new Map([[client.core.LAST_VIEW_KEY, PANEL_ID], [client.core.SIDEBAR_KEY, 'collapsed']])
  globalThis.window.localStorage = {
    getItem: key => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: key => stored.delete(key),
  }

  const slots = {
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
    inject(name, callback) {
      injections.push(name)
      return callback()
    },
  }
  const effect = factory => {
    const dispose = factory()
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  const layout = {
    selected: [],
    toggled: 0,
    panelInfo: {
      getSnapshot: () => ({ activePanelId: null }),
      subscribe: () => () => {},
    },
    selectPanel(panelId) {
      layout.selected.push(panelId)
    },
    toggleSidebar() {
      layout.toggled += 1
      shell.frame.collapsed = !shell.frame.collapsed
    },
  }
  const scope = {
    remote: { workbench: { descriptors: client.core.INVOCATIONS } },
    get: service => (service === 'slots' ? slots : undefined),
    inject(names, callback) {
      assert.deepEqual(names, ['layout'], 'layout is an optional service, resolved in its own scope')
      callback({ layout, effect })
    },
    locale: { bind: () => key => key },
    effect,
  }
  const ctx = {
    effect,
    locale: { register() {}, bind: () => key => key },
    remote: { $mount: async () => {} },
    inject(names, callback) {
      // The pending-decision feed is optional: a client without ui-session keeps
      // the panel and never badges a session, so the stub resolves it separately.
      if (names.length === 1 && names[0] === 'uiSession') {
        callback({ uiSession: { pendingInteractions: { getSnapshot: () => new Map(), subscribe: () => () => {} } }, effect })
        return
      }
      assert.deepEqual(names, ['remote.workbench'], 'the panel only resolves inside its Remote scope')
      callback(scope)
    },
  }

  await client.apply(ctx)

  const pages = registrations.filter(row => row.options.name === 'main')
  const rows = registrations.filter(row => row.options.name === 'sidebar.panellist')
  assert.equal(pages.length, 1, 'the plugin registers exactly one main page')
  assert.equal(pages[0].options.key, PANEL_ID)
  assert.equal(rows.length, 1, 'the plugin registers exactly one sidebar row')
  assert.equal(rows[0].options.id, pages[0].options.key, 'the row must select the page by the same id')
  assert.equal(rows[0].options.order, 20)
  assert.equal(rows[0].options.label(), 'entry', 'the shell resolves the row label from the plugin locale')
  const icon = rows[0].component({ size: 18 })
  assert.equal(icon.type, 'svg', 'the row draws the workbench glyph itself')
  assert.equal(icon.props.viewBox, '0 0 16 16')
  assert.equal(icon.props.width, 18, 'the glyph follows the size the shell asks for')
  assert.equal(icon.props.height, 18)
  assert.equal(icon.props.stroke, 'currentColor', 'the glyph inherits the row color')
  assert.equal(icon.props['aria-hidden'], 'true')
  assert.equal(icon.props['data-baton-loop-panel-icon'], '')
  assert.ok(icon.children.some(child => child.type === 'rect'),
    'the screen is part of the artwork')
  assert.ok(icon.children.some(child => child.type === 'path' && child.props.d === 'M1.5 9.75h13'),
    'the bench top is part of the artwork')
  assert.equal(rows[0].component({}).props.width, 16, 'a shell that asks for no size gets 16')
  assert.ok(injections.includes('sidebar.panellist'), 'the row waits for the shell to declare its seat')
  assert.deepEqual(registrations.map(row => row.options.name).sort(),
    ['conversation.session.header.actions', 'main', 'sidebar.panellist'],
    'the entry adds a session-header action but does not fall back to a composer dock')
  assert.equal(styleHost.length, 1, 'the stylesheet is installed once')
  assert.deepEqual(layout.selected, [PANEL_ID], 'a restart re-opens the page the user left open')
  assert.equal(layout.toggled, 1, 'a restart also re-collapses the sidebar the user closed')
  assert.equal(shell.frame.collapsed, true)
  assert.equal(stored.get(client.core.SIDEBAR_KEY), 'collapsed')
  shell.click()
  await Promise.resolve()
  assert.equal(layout.toggled, 1, 'an already collapsed sidebar is not reopened')
  shell.frame.collapsed = false
  shell.click({ closest: () => null })
  assert.equal(layout.toggled, 1, 'unrelated clicks do not collapse')
  shell.click(undefined, { defaultPrevented: true })
  shell.click(undefined, { isTrusted: false })
  await Promise.resolve()
  assert.equal(layout.toggled, 1, 'host-cancelled and synthetic clicks are ignored')
  globalThis.document.defaultView.innerWidth = 700
  shell.click()
  await Promise.resolve()
  assert.equal(layout.toggled, 1, 'narrow layout remains controlled by the host')
  globalThis.document.defaultView.innerWidth = 1440
  shell.click()
  await Promise.resolve()
  assert.equal(layout.toggled, 2, 'the real row click collapses an expanded wide sidebar')
  assert.equal(shell.frame.collapsed, true)

  for (const dispose of disposers) dispose()
  assert.equal(shell.listeners.size, 0, 'click listener is disposed with the layout scope')
  assert.equal(shell.keys.size, 0, 'keyboard listener is disposed with the layout scope')
  shell.frame.collapsed = false
  shell.click()
  await Promise.resolve()
  assert.equal(layout.toggled, 2)
  if (previousObserver === undefined) delete globalThis.MutationObserver
  else globalThis.MutationObserver = previousObserver
})
