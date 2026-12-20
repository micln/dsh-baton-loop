import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'
import { buildFlows } from '../../src/domain/flows.js'

/**
 * Rendered tree assertions for the stage pipeline UI: the detail block names
 * who runs the current stage and where it hands off, the settings editor draws
 * its cards and its raw-repair fallback, and the relations tab draws the
 * project's stages without asking for a browser.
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

const STAGES = [
  { id: 'dev', label: '技术开发', bot: 'coder', gate: 'none', maxRounds: 5, criteria: [{ id: 'dev.1', text: 'suite passes', command: 'npm test' }] },
  { id: 'qa', label: '功能测试', bot: 'tester', gate: 'none' },
]

test('the detail stage block names the running bot, this stage\'s criteria and the handoff', () => {
  const issue = {
    state: 'in_progress', stage: 'dev', assignee: 'coder', stageRounds: { dev: 1 }, stageStartedAt: 1000,
    stageOutputs: {}, stageGate: null, stageDefs: STAGES,
  }
  const rendered = tree(core.StageSection({ t: dict('zh'), issue }))
  assert.match(rendered.text, /执行：coder/)
  assert.match(rendered.text, /放行：无门禁/)
  assert.match(rendered.text, /本阶段标准/)
  assert.match(rendered.text, /suite passes/)
  assert.match(rendered.text, /npm test/)
  assert.match(rendered.text, /下一站：功能测试 → tester · 新会话/)
  const empty = tree(core.StageSection({ t: dict('zh'), issue: { ...issue, stageDefs: [{ id: 'dev', label: '技术开发' }], stage: 'dev' } }))
  assert.match(empty.text, /执行：coder/, 'without a stage bot the current owner runs it')
})

test('the relations tab renders the project\'s stage pipeline and designed stage moves', () => {
  const t = dict('zh')
  const data = buildFlows({ workspace: 'ws', stages: STAGES })
  const rendered = tree(core.StageFlowBody({ t, data }))
  assert.match(rendered.text, /项目阶段流程/)
  assert.match(rendered.text, /执行机器人: coder/)
  assert.match(rendered.text, /评审|技术开发/)
  assert.match(rendered.text, /本阶段标准|suite passes/)
  assert.match(rendered.text, /进入下一阶段（换机器人接棒）/)
  assert.match(rendered.text, /无门禁且下一阶段换机器人/)
  const state = tree(core.StateFlowBody({ t, data }))
  assert.match(state.text, /项目阶段流程/)
  const plain = tree(core.StateFlowBody({ t, data: buildFlows() }))
  assert.doesNotMatch(plain.text, /项目阶段流程/)
})

test('a broken stage file is called out in the relations tab instead of looking builtin', () => {
  const t = dict('zh')
  const data = { ...buildFlows(), stagesError: '.baton/stages.json: stages[0].maxRound is not a stage field' }
  const rendered = tree(core.FlowsBody({ t, state: { flows: data, flowsView: 'state', flowsBusy: false }, onView: () => {} }))
  assert.match(rendered.text, /阶段文件无效/)
  assert.match(rendered.text, /maxRound is not a stage field/)
})

test('the stage editor draws editable cards for a valid project file', () => {
  const t = dict('zh')
  const state = {
    settingsWorkspace: '/p', stagesWorkspace: '/p',
    stages: { file: '.baton/stages.json', exists: true, text: '', stages: STAGES, error: null, revision: 'r1' },
    stagesDraft: { stages: core.toStageDrafts(STAGES) },
    stagesText: '', stagesRaw: false, stagesBusy: false, stagesError: undefined,
    settings: { roles: [{ id: 'coder', name: 'coder' }, { id: 'tester', name: 'tester' }] },
  }
  const rendered = tree(core.StageEditor({ t, state, remote: {} }))
  assert.match(rendered.text, /阶段流程/)
  assert.match(rendered.text, /添加阶段/)
  assert.match(rendered.text, /保存阶段流程/)
  assert.match(rendered.text, /技术开发/)
  const inputs = rendered.elements.filter(node => node?.type === 'input')
  assert.ok(inputs.some(node => node.props.value === 'suite passes'), 'the criterion text is an editable input value')
  assert.ok(inputs.some(node => node.props.value === 'npm test'), 'the criterion command is an editable input value')
  assert.ok(rendered.elements.some(node => node?.type === 'select' && node.props.value === 'coder'), 'the stage bot is a bot dropdown')
  const cards = rendered.elements.filter(node => node?.props?.className === 'wb-stage-card')
  assert.equal(cards.length, 2)
  const selects = rendered.elements.filter(node => node?.type === 'select')
  assert.ok(selects.length >= 4, 'bot / gate / reviewer selects are drawn')
  assert.ok(rendered.elements.some(node => node?.type === 'textarea') === false, 'a valid file uses the form, not the raw box')
})

test('an invalid stage file falls back to the raw text box and warns about missing bots', () => {
  const t = dict('zh')
  const raw = {
    settingsWorkspace: '/p', stagesWorkspace: '/p',
    stages: { file: '.baton/stages.json', exists: true, text: '{broken', stages: [], error: 'invalid JSON: bad', revision: 'r1' },
    stagesDraft: undefined, stagesText: '{broken', stagesRaw: true, stagesBusy: false, stagesError: undefined,
    settings: { roles: [] },
  }
  const rendered = tree(core.StageEditor({ t, state: raw, remote: {} }))
  assert.match(rendered.text, /阶段文件无效/)
  assert.match(rendered.text, /invalid JSON: bad/)
  const box = rendered.elements.find(node => node?.type === 'textarea')
  assert.ok(box !== undefined, 'the raw repair box is drawn')
  assert.equal(box.props.value, '{broken')

  const form = { ...raw, stages: { ...raw.stages, error: null, text: '', stages: [STAGES[0]] }, stagesRaw: false, stagesDraft: { stages: core.toStageDrafts([STAGES[0]]) } }
  const warned = tree(core.StageEditor({ t, state: form, remote: {} }))
  assert.match(warned.text, /机器人不存在/)
  assert.ok(warned.elements.some(node => node?.type === 'select' && node.props.children.flat().some(option => option?.props?.value === '')), 'an empty bot choice keeps the owner')
})

test('a host without the stage RPCs gets a restart hint, not an empty editor', async () => {
  const t = dict('zh')
  core.panel.set({ stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesBusy: false, stagesError: undefined })
  assert.equal(await core.loadStages({}, t, '/p'), false)
  const state = core.panel.get()
  assert.equal(state.stagesError, DICTS.zh.stagesNeedsRestart)
  const rendered = tree(core.StageEditor({ t, state, remote: {} }))
  assert.match(rendered.text, /重启 DSH/)
})
