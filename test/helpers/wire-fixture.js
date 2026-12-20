import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chunk } from './client-chunks.mjs'

/** Load `client.js` in this process with the host's module loader stubbed. */
export function loadClientBundle() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    createElement: () => null,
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
  return captured.factory(require, { SPEC: chunk('client.spec.js').SPEC })
}

export const client = loadClientBundle()

/** Minimal `localStorage`: only the methods the panel touches. */
export function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}

/** Minimal `ui-layout` surface: an observable panelInfo plus selectPanel(). */
export function fakeLayout(activePanelId) {
  const listeners = new Set()
  const layout = {
    selected: [],
    active: activePanelId,
    panelInfo: {
      getSnapshot: () => ({ activePanelId: layout.active }),
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    selectPanel(panelId) {
      layout.selected.push(panelId)
      layout.active = panelId
      layout.notify()
    },
    show(panelId) {
      layout.active = panelId
      layout.notify()
    },
  }
  return layout
}

export function fakeShell({ collapsed = false, mounted = true, width = 1440 } = {}) {
  const listeners = {}
  const observers = []
  const frame = {
    mounted,
    collapsed,
    hasAttribute: name => name === 'data-sidebar-collapsed' && frame.collapsed,
    toggle() {
      frame.collapsed = !frame.collapsed
      shell.flush()
    },
  }
  class Observer {
    constructor(callback) {
      this.callback = callback
      this.disconnected = false
      observers.push(this)
    }
    observe() {}
    disconnect() { this.disconnected = true }
  }
  const shell = {
    frame,
    Observer,
    doc: {
      documentElement: {},
      defaultView: {
        innerWidth: width,
        addEventListener(type, listener) { if (type === 'resize') listeners.resize = listener },
        removeEventListener(type, listener) { if (listeners.resize === listener) listeners.resize = undefined },
      },
      querySelector(selector) {
        if (selector !== '[data-shell-overlay]') return null
        return frame.mounted ? { parentElement: frame } : null
      },
    },
    flush() {
      for (const observer of observers) if (!observer.disconnected) observer.callback()
    },
    /** Resize the frame and let the plugin's own listener sample it. */
    resize(px) {
      shell.doc.defaultView.innerWidth = px
      if (typeof listeners.resize === 'function') listeners.resize()
    },
  }
  return shell
}

/** Install the shell's fake observer for the duration of one test. */
export function withObservers(Observer, run) {
  const previous = globalThis.MutationObserver
  globalThis.MutationObserver = Observer
  try {
    return run()
  } finally {
    if (previous === undefined) delete globalThis.MutationObserver
    else globalThis.MutationObserver = previous
  }
}

/** A `ctx.layout` stub that only carries the sidebar toggle. */
export function sidebarLayout(shell) {
  const layout = {
    toggled: 0,
    toggleSidebar() {
      layout.toggled += 1
      shell.frame.toggle()
    },
  }
  return layout
}
