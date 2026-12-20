import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk, DICTS } from '../helpers/client-chunks.mjs'

/**
 * The quieter detail pane and toolbar: secondary facts sit behind one "More"
 * toggle, routine progress and wake rows start folded, the bot tool list is
 * searchable, and density lives in a small overflow menu.
 */
function loadClient() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const hooks = { slots: [], cursor: 0 }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useState(initial) {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === 'function' ? initial() : initial
      return [hooks.slots[slot], next => {
        hooks.slots[slot] = typeof next === 'function' ? next(hooks.slots[slot]) : next
      }]
    },
    useRef(value) {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = { current: value ?? null }
      return hooks.slots[slot]
    },
    useEffect: () => {},
    useSyncExternalStore: () => ({}),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  const { core } = captured.factory(require)
  return {
    core,
    react,
    begin: () => { hooks.cursor = 0 },
    reset: () => { hooks.slots = []; hooks.cursor = 0 },
  }
}

const dict = lang => key => (Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : key)

const kids = node => {
  const value = node?.props?.children
  return (Array.isArray(value) ? value : [value]).filter(child => child !== null && child !== undefined && child !== false)
}

function findAll(node, predicate, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of kids(node)) findAll(child, predicate, out)
  return out
}

const byClass = (node, className) => {
  const classes = typeof node?.props?.className === 'string' ? node.props.className.split(/\s+/) : []
  return classes.includes(className)
}

const textOf = node => {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

test('the detail More toggle hides secondary facts until opened', () => {
  const client = loadClient()
  const t = dict('zh')
  const child = { type: 'span', props: { children: '唤醒 3' } }
  client.reset()
  client.begin()
  const closed = client.core.DetailMore({ t, children: [child] })
  const closedButton = findAll(closed, node => node.type === 'button')[0]
  assert.equal(closedButton.props['aria-expanded'], false)
  assert.equal(closedButton.props.children[0], '更多')
  assert.equal(findAll(closed, node => byClass(node, 'wb-detail-more')).length, 0)

  closedButton.props.onClick()
  client.begin()
  const open = client.core.DetailMore({ t, children: [child] })
  const openButton = findAll(open, node => node.type === 'button')[0]
  assert.equal(openButton.props['aria-expanded'], true)
  assert.equal(openButton.props.children[0], '收起')
  assert.ok(findAll(open, node => byClass(node, 'wb-detail-more')).length === 1)
  assert.equal(textOf(open).includes('唤醒 3'), true)
})

test('routine progress starts folded but a blocker or a send-back opens it', () => {
  const client = loadClient()
  const t = dict('zh')
  const section = progress => {
    client.begin()
    return client.core.ProgressSection({ t, issue: { progress }, shell: undefined })
  }
  client.reset()
  assert.notEqual(section({ tried: '尝试过一版', updatedAt: 5 }).props.open, true, 'routine progress is folded')
  assert.equal(section({ tried: '尝试过一版', blocker: '卡在依赖', updatedAt: 5 }).props.open, true, 'a blocker opens it')
  assert.equal(section({ tried: '尝试过一版', rejection: { note: '缺测试' }, updatedAt: 5 }).props.open, true, 'a send-back opens it')
  client.reset()
})

test('routine wake decisions fold, blocked gate results stay on the timeline', () => {
  const client = loadClient()
  const decision = (seq, level, suppressed) => ({ kind: 'decision', key: 'd:' + seq + ':' + level, decision: { seq, level, suppressed } })
  const comment = { kind: 'comment', key: 'c:1', comment: { id: '1' } }
  const grouped = client.core.groupActivity([
    decision(1, 'L2'), decision(2, 'L2'), comment,
    decision(3, 'L1'), decision(4, 'L2', true), decision(5, 'L2'), decision(6, 'L3'), decision(7, 'L2', 'budget'),
  ])
  assert.deepEqual(grouped.map(item => item.kind), ['group', 'comment', 'group', 'decision', 'group', 'decision'])
  assert.deepEqual(grouped[0].items.map(item => item.decision.seq), [1, 2])
  assert.equal(grouped[2].items.length, 1, 'a single routine wake folds too')
  assert.deepEqual(grouped[4].items.map(item => item.decision.seq), [5, 6], 'consecutive routine wakes share one fold')
  assert.equal(grouped[3].decision.suppressed, true)
  assert.equal(grouped[5].decision.suppressed, 'budget', 'gate results are exceptions, not routine noise')
})

test('the toolbar view menu offers both densities and only calls back on a change', () => {
  const client = loadClient()
  const t = dict('zh')
  const calls = []
  const menu = client.core.ViewMenu({ t, density: 'comfortable', onDensity: value => calls.push(value) })
  assert.equal(menu.type, 'details')
  const summary = kids(menu).find(node => node.type === 'summary')
  assert.equal(summary.props['aria-label'], '视图选项')
  const pop = findAll(menu, node => byClass(node, 'wb-viewmenu-pop'))[0]
  const items = kids(pop)
  assert.deepEqual(items.map(item => item.props['aria-checked']), [true, false])
  assert.deepEqual(items.map(item => textOf(item)), ['舒适', '紧凑'])

  const details = { open: true }
  items[1].props.onClick({ currentTarget: { closest: () => details } })
  assert.deepEqual(calls, ['compact'])
  assert.equal(details.open, false, 'picking an option closes the menu')
  details.open = true
  items[0].props.onClick({ currentTarget: { closest: () => details } })
  assert.deepEqual(calls, ['compact'], 'picking the active density is a no-op')
  assert.equal(details.open, false)

  const compact = client.core.ViewMenu({ t, density: 'compact', onDensity: () => {} })
  assert.deepEqual(kids(findAll(compact, node => byClass(node, 'wb-viewmenu-pop'))[0]).map(item => item.props['aria-checked']), [false, true])
})

test('tool search matches case-insensitively and filters the bot tool list', () => {
  const client = loadClient()
  const t = dict('zh')
  const { core } = client
  assert.deepEqual(core.filterToolNames(['bash', 'Read', 'wb_issue_get'], ''), ['bash', 'Read', 'wb_issue_get'])
  assert.deepEqual(core.filterToolNames(['bash', 'Read', 'wb_issue_get'], ' read '), ['Read'])
  assert.deepEqual(core.filterToolNames(['bash', 'Read', 'wb_issue_get'], 'issue'), ['wb_issue_get'])
  assert.deepEqual(core.filterToolNames(['bash', 'Read'], 'nope'), [])
  assert.deepEqual(core.filterToolNames(undefined, 'x'), [])

  const state = {
    roleId: 'dev',
    roles: [{ id: 'dev', name: '开发', avatar: '', prompt: '', allow: [], deny: [], model: '', load: '' }],
    roleDraft: { id: 'dev', name: '开发', avatar: '', prompt: '', allow: ['bash', 'read'], deny: [], model: '', load: '' },
    tools: ['bash', 'read', 'search_web'],
    issues: [],
    models: [],
    busy: false,
  }
  client.reset()
  client.begin()
  let tree = core.RoleBody({ t, state, remote: {} })
  let search = findAll(tree, node => node.type === 'input' && byClass(node, 'wb-search'))[0]
  assert.ok(search, 'the tool card has a search box')
  assert.equal(search.props.placeholder, '搜索工具')
  assert.equal(findAll(tree, node => byClass(node, 'wb-check')).length, 3)

  search.props.onChange({ target: { value: 'READ' } })
  client.begin()
  tree = core.RoleBody({ t, state, remote: {} })
  let labels = findAll(tree, node => byClass(node, 'wb-check'))
  assert.deepEqual(labels.map(label => kids(label)[1].props.children), ['read'])
  assert.equal(findAll(tree, node => node.type === 'input' && byClass(node, 'wb-search'))[0].props.value, 'READ')

  search = findAll(tree, node => node.type === 'input' && byClass(node, 'wb-search'))[0]
  search.props.onChange({ target: { value: 'nope' } })
  client.begin()
  tree = core.RoleBody({ t, state, remote: {} })
  assert.equal(findAll(tree, node => byClass(node, 'wb-check')).length, 0)
  assert.equal(textOf(tree).includes('没有匹配的工具。'), true)
})

test('the quiet panel controls and the new glyph are declared in the stylesheet', () => {
  const chunkModule = chunk('client.styles.js')
  const tokens = Object.fromEntries(['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT'].map(name => [name, 'VAR']))
  const css = chunkModule.stylesheet(tokens)
  for (const selector of ['.wb-more-btn{', '.wb-detail-more{', '.wb-viewmenu{', '.wb-viewmenu-pop{', '.wb-role-toolsearch{']) {
    assert.ok(css.includes(selector), `stylesheet must declare ${selector}`)
  }
  assert.equal(chunkModule.GLYPHS.more.length, 3)
  assert.ok(!css.includes('.wb-density{'), 'the always-visible density button is gone')
})
