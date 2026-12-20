import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'
import { buildFlows } from '../../src/domain/flows.js'

/**
 * The relations tab shows a model, not a report: state meanings, the designed
 * moves, the event pipeline and an events × (triggers + consumers) matrix. These
 * tests pin the two views, the wording, the older-host fallback and the stale
 * response guard.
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
    useRef: () => ({ current: null }),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  assert.ok(captured !== undefined, 'client bundle must call __ModuleLoader__.load')
  return captured.factory(require).core
}

const core = loadClientBundle()
const dict = lang => key => (Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : key)

function tree(node, out = { text: '', elements: [] }) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) tree(child, out)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.text += String(node)
    return out
  }
  out.elements.push(node)
  tree(node?.props?.children, out)
  return out
}

const model = () => buildFlows()

test('the relations tab is one of the panel tabs and switches two model views', () => {
  assert.equal(core.tabOf('flows'), 'flows')
  assert.equal(DICTS.en.tabFlows, 'Relations')
  assert.equal(DICTS.zh.tabFlows, '关系')
  for (const key of ['flowViewState', 'flowViewEvent', 'flowsNeedsRestart', 'flowSourceBuiltin']) {
    assert.equal(typeof DICTS.en[key], 'string')
    assert.equal(typeof DICTS.zh[key], 'string')
  }
  const rendered = tree(core.FlowsBody({
    t: dict('zh'),
    state: { flows: model(), flowsView: 'state', flowsBusy: false, flowsProject: '' },
    onView: () => {},
  }))
  assert.match(rendered.text, /状态模型/)
  assert.match(rendered.text, /事件模型/)
  assert.match(rendered.text, /定义来源：内置/)
})

test('the state view defines every state and lists the designed moves', () => {
  const t = dict('zh')
  const rendered = tree(core.StateFlowBody({ t, data: model() }))
  for (const heading of ['需求生命周期', '设计迁移（需求）', '子任务生命周期']) {
    assert.match(rendered.text, new RegExp(heading))
  }
  // meanings, not just names
  assert.match(rendered.text, /已创建但还没有负责人/)
  assert.match(rendered.text, /不是终点/)
  assert.match(rendered.text, /保留状态/)
  // the designed moves and their conditions
  assert.match(rendered.text, /指派/)
  assert.match(rendered.text, /验收通过/)
  assert.match(rendered.text, /验收后人工评论/)
  assert.match(rendered.text, /解除阻塞：回到原步骤/)
  assert.match(rendered.text, /#12/)
  assert.doesNotMatch(rendered.text, /flowStateMeaning_|flowCond_|state_in_progress/)
})

test('both diagrams render one node per state and the right trigger/consumer boxes', () => {
  const t = dict('zh')
  const issue = tree(core.IssueStateDiagram({ t, data: model() }))
  const issueNodes = issue.elements.filter(node => node?.props?.className === 'wb-flow-box')
  assert.equal(issueNodes.length, 7, 'seven requirement states')
  const pipeline = tree(core.EventPipelineDiagram({ t, data: model() }))
  const boxes = pipeline.elements.filter(node => node?.props?.className === 'wb-flow-box')
  assert.equal(boxes.length, 8 + 1 + 1 + 4 + 1, 'triggers + write + bus + consumers + dead letter')
})

test('the event view shows the pipeline, the matrix, and every definition', () => {
  const t = dict('zh')
  const rendered = tree(core.EventFlowBody({ t, data: model() }))
  for (const heading of ['事件全景', '事件关系矩阵', '事件定义', '触发器', '消费方']) {
    assert.match(rendered.text, new RegExp(heading))
  }
  assert.match(rendered.text, /事件类型 29/)
  assert.match(rendered.text, /3 次失败/)
  assert.match(rendered.text, /需求创建/)
  assert.match(rendered.text, /建立需求卡/)
  assert.match(rendered.text, /面板/)
  assert.match(rendered.text, /状态投影/)
  assert.match(rendered.text, /任何类型都可以由通用入口/)
  assert.doesNotMatch(rendered.text, /flowEventMeaning_|flowTrigger_|flowConsumer_|flowShort_/)
})

test('the matrix has one row per event and marks triggers and consumers apart', () => {
  const t = dict('zh')
  const rendered = core.FlowMatrix({ t, data: model() })
  const rows = rendered.props.children.flat()
  assert.equal(rows.length, 30, 'header + 29 events')
  const body = rows[1]
  const cells = body.props.children.flat().slice(1)
  assert.equal(cells.length + 1, 14, 'event + 8 triggers + 5 consumers')
  assert.ok(cells.some(cell => cell.props['data-group'] === 'trigger' && cell.props['data-on'] === 'true'))
  assert.ok(cells.some(cell => cell.props['data-group'] === 'consumer' && cell.props['data-on'] === 'true'))
  assert.equal(cells.filter(cell => cell.props['data-on'] === 'true').length, 5, 'issue.created: panel+agent+ingress produce it, state+wake consume it')
})

test('an older host says to restart instead of showing an empty model', async () => {
  const t = dict('zh')
  core.panel.set({ project: '', flows: undefined, flowsProject: null, flowsError: undefined, flowsBusy: false })
  assert.equal(await core.loadFlows({}, t), false)
  assert.equal(core.panel.get().flowsError, DICTS.zh.flowsNeedsRestart)
  assert.equal(core.panel.get().flowsBusy, false)
})

test('the loader scopes the request and drops a stale response', async () => {
  const t = dict('zh')
  const current = { ...model(), workspace: 'ws-a' }
  const calls = []
  const remote = { flows: workspace => { calls.push(workspace); return { ok: true, value: current } } }
  core.panel.set({ project: 'ws-a', flows: undefined, flowsProject: null, flowsError: undefined, flowsBusy: false })
  assert.equal(await core.loadFlows(remote, t), true)
  assert.deepEqual(calls, ['ws-a'])
  assert.equal(core.panel.get().flows, current)

  let release
  const older = new Promise(resolve => { release = resolve })
  const newer = { ...model(), workspace: 'ws-b' }
  const racing = {
    flows: workspace => (workspace === 'ws-a' ? older : { ok: true, value: newer }),
  }
  core.panel.set({ project: 'ws-a', flows: undefined, flowsProject: null, flowsBusy: false, flowsError: undefined })
  const pending = core.loadFlows(racing, t)
  core.panel.set({ project: 'ws-b' })
  assert.equal(await core.loadFlows(racing, t), true)
  release({ ok: true, value: current })
  assert.equal(await pending, false)
  assert.equal(core.panel.get().flows, newer, 'the stale ws-a response is dropped')
  assert.equal(core.panel.get().flowsProject, 'ws-b')
})
