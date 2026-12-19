import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * Load `client.js` with a React stub that actually builds the element tree.
 *
 * The other panel tests use `wire-fixture.js`, whose `createElement` returns
 * null because they only assert pure helpers. Here the whole page must be
 * called so the compose drawer's position in the returned tree is checked:
 * the button lives in the shared header, so the drawer must be a sibling of
 * the tab bodies rather than part of one tab's branch.
 */
function loadClientBundle() {
  const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: value => ({ current: value }),
    useEffect: () => {},
    useSyncExternalStore: (subscribe, get) => get(),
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

const client = loadClientBundle()
const core = client.core
const tabs = ['req', 'events', 'flows', 'roles', 'settings']

/** Find an element built by a named component anywhere in the page tree. */
function findComponent(node, name, seen = new Set()) {
  if (node === null || node === undefined || typeof node !== 'object' || seen.has(node)) return false
  seen.add(node)
  if (typeof node.type === 'function' && node.type.name === name) return true
  const children = node.children ?? node.props?.children
  if (Array.isArray(children)) return children.some(child => findComponent(child, name, seen))
  return findComponent(children, name, seen)
}

function pageTree(tab, composing) {
  core.panel.set({ tab, composing, issues: [], status: { counts: {} } })
  const tree = core.WorkbenchPage({ t: key => key, remote: {}, shell: undefined })
  assert.notEqual(tree, null, `${tab}: the page must render`)
  return tree
}

test('the compose drawer opens from every tab, not only the requirement tab', () => {
  for (const tab of tabs) {
    const tree = pageTree(tab, true)
    assert.ok(findComponent(tree, 'ComposeCard'), `${tab}: the compose drawer must be mounted`)
  }
})

test('the compose drawer also opens when the requirement list is empty', () => {
  const tree = pageTree('req', true)
  assert.ok(findComponent(tree, 'ComposeCard'), 'an empty board still has a working new-requirement button')
  assert.ok(findComponent(tree, 'EmptyCard'), 'the empty state replaces the list, not the compose drawer')
})

test('the compose drawer stays closed until the user opens it', () => {
  for (const tab of tabs) {
    const tree = pageTree(tab, false)
    assert.equal(findComponent(tree, 'ComposeCard'), false, `${tab}: no drawer while composing is false`)
  }
})
