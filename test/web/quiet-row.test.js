import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk, DICTS } from '../helpers/client-chunks.mjs'

/**
 * The list row's quiet contract: the title owns the first line at full width,
 * the avatar / assignment affordance starts the second line, and the id (plus
 * the assignment control) stays invisible until the row is hovered or focused.
 */
function loadClient() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useState: value => [value, () => {}],
    useRef: value => ({ current: value ?? null }),
    useEffect: () => {},
    useSyncExternalStore: () => ({}),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  return captured.factory(require)
}

const { core } = loadClient()
const t = key => DICTS.en[key] ?? key
const ROLES = [{ id: 'dev', name: 'Dev', avatar: '', prompt: '', model: 'm', load: 3, allow: [], deny: [] }]
const issue = {
  id: 'issue-ac7a1bb4-f9ad-4b18-9ce0-cc5eff54dc12',
  title: 'A long requirement title that needs the full width of the first row',
  state: 'in_progress',
  assignee: 'dev',
  labels: ['ui'],
  commentCount: 2,
  wakeCount: 3,
  workspaceTitle: 'project',
  workspacePath: '/project',
  createdAt: 1,
}

function renderRow(overrides = {}) {
  return core.IssueRow({
    t,
    issue: { ...issue, ...overrides },
    active: false,
    attention: null,
    pending: undefined,
    onOpen: () => {},
    roles: ROLES,
    onAssign: () => {},
    hideProject: true,
    issues: [issue],
    tools: [],
    quick: undefined,
    onQuick: () => {},
  })
}

const kids = node => {
  const value = node?.props?.children
  return (Array.isArray(value) ? value : [value]).filter(child => child !== null && child !== undefined && child !== false)
}

function find(node, predicate) {
  if (node === null || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of kids(node)) {
    const hit = find(child, predicate)
    if (hit !== null) return hit
  }
  return null
}

const byClass = (node, className) => {
  const classes = typeof node?.props?.className === 'string' ? node.props.className.split(/\s+/) : []
  return classes.includes(className)
}

test('the title is the only first-line content and keeps the full width', () => {
  const row = renderRow()
  const children = kids(row)
  assert.deepEqual(children.map(child => child.props.className), ['wb-row-title', 'wb-row-meta'])
  const title = children[0]
  assert.equal(title.props.title, issue.title)
  assert.equal(title.props.children, issue.title)
  assert.equal(find(title, node => node.type === core.IssueIdChip), null, 'the id must not squeeze the title')
})

test('the owner starts the second line and the id sits at its end', () => {
  const row = renderRow()
  const meta = kids(row)[1]
  const metaKids = kids(meta)
  assert.ok(byClass(metaKids[0], 'wb-row-owner'), 'owner slot leads the second line')
  assert.ok(byClass(metaKids.at(-1), 'wb-row-side'), 'quiet affordances sit at the end of the second line')
  const avatar = find(metaKids[0], node => typeof node.type === 'function' && node.type.name === 'RoleAvatar')
  assert.ok(avatar, 'an assigned row shows the follow-up agent avatar in the owner slot')
  const side = metaKids.at(-1)
  assert.ok(find(side, node => node.type === core.IssueIdChip), 'the id chip lives on the second line')
  assert.equal(find(meta, node => byClass(node, 'wb-row-head')), null, 'the old title-side flex row is gone')
})

test('an unassigned row offers the assignment control in the owner slot', () => {
  const row = renderRow({ assignee: null, state: 'pool' })
  const owner = kids(kids(row)[1])[0]
  assert.ok(find(owner, node => byClass(node, 'wb-assign-wrap')), 'assignment control shares the avatar slot')
})

test('the id and assignment affordances stay hidden until the row is hovered or focused', () => {
  const tokens = Object.fromEntries(['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT'].map(name => [name, 'VAR']))
  const css = chunk('client.styles.js').stylesheet(tokens)
  assert.ok(css.includes('@media (hover:hover){'), 'hover-only hiding must not strand touch users')
  assert.ok(css.includes('.wb-row:not(:hover):not(:focus-within) .wb-assign-wrap{opacity:0;pointer-events:none}'), 'the assignment control hides until row hover/focus')
  assert.ok(css.includes('.wb-row:not(:hover):not(:focus-within) .wb-idchip{width:0;padding:0;border-width:0;overflow:hidden;opacity:0;pointer-events:none}'), 'the id hides and collapses until row hover/focus')
  assert.ok(css.includes('.wb-row:not(:hover):not(:focus-within) .wb-idchip[data-copied=true]{width:auto;padding:0 6px;border-width:1px;opacity:1;pointer-events:auto}'), 'a copied confirmation stays readable')
  const quietChip = css.slice(css.indexOf('.wb-row .wb-idchip{'), css.indexOf('.wb-row .wb-idchip:hover{'))
  assert.ok(quietChip.includes('border-color:transparent'), 'the revealed chip is quiet until pointed at')
  assert.ok(quietChip.includes('background:transparent'), 'the revealed chip has no fill until pointed at')
  const hotChip = css.slice(css.indexOf('.wb-row .wb-idchip:hover{'), css.indexOf('.wb-row .wb-idchip[data-copied=true]{'))
  assert.ok(hotChip.includes('border-color:VAR'), 'pointing at the chip highlights its border')
  assert.ok(hotChip.includes('background:VAR'), 'pointing at the chip highlights its fill')
  assert.ok(css.includes('.wb-row-title{') && !css.includes('.wb-row-title{flex:'), 'the title is no longer a flex sibling of the id')
})
