import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'

/**
 * The panel's decision rows used to leak the bus's internal tokens (`L-target`,
 * `self_trigger`) and could render a target with no session behind it. These
 * tests pin the wording contract: a level, gate and event type always resolve to
 * a sentence in the active locale, the target falls back to "unknown session",
 * and the raw `reason` never reaches the DOM.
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

const client = loadClientBundle()
const core = client.core
const dict = lang => key => (Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : key)

/** Every event type the host records a decision for (see the `decisions/` store). */
const EVENT_TYPES = [
  'issue.created', 'issue.assigned', 'issue.started', 'issue.commented', 'issue.submitted',
  'issue.blocked', 'issue.unblocked', 'issue.closed', 'issue.reviewed', 'issue.recovery',
  'issue.relocated', 'task.dispatched', 'task.completed', 'task.failed', 'task.recovery',
  'external.received',
]
const LEVELS = ['L-target', 'L0', 'L1', 'L2', 'L3', 'L4']
const GATES = ['unrouted', 'self_trigger', 'depth', 'quiet_hours', 'budget', 'concurrency', 'duplicate']

/** Flatten a rendered React tree into visible text and its elements. */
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

const SHELL = { titleOf: () => '新建需求仅入需求池' }

function render(decision, lang = 'zh') {
  const element = core.DecisionRow({ t: dict(lang), decision, shell: SHELL })
  return tree(element)
}

test('a decision level reads as a sentence, never as the bus token', () => {
  for (const lang of ['en', 'zh']) {
    for (const level of LEVELS) {
      const label = core.levelLabel(dict(lang), level)
      assert.ok(label.length > 0, `${lang} ${level} is empty`)
      assert.notEqual(label, level, `${lang} still shows the raw level ${level}`)
    }
  }
  // `L-target` used to be looked up as `levelL-target`, which never resolved.
  assert.equal(core.levelLabel(dict('zh'), 'L-target'), '生产者指定会话')
  assert.equal(core.levelLabel(dict('zh'), 'L0'), '任务完成回执')
  assert.equal(core.levelLabel(dict('zh'), 'L2'), '需求绑定会话')
  assert.equal(core.levelLabel(dict('zh'), 'L4'), '未路由')
})

test('every gate, including the self-trigger one, has a readable name', () => {
  for (const lang of ['en', 'zh']) {
    for (const gate of GATES) {
      const label = core.gateLabel(dict(lang), gate)
      assert.notEqual(label, gate, `${lang} still shows the raw gate ${gate}`)
    }
  }
  assert.equal(core.gateLabel(dict('zh'), 'self_trigger'), '会话自触发（不唤醒自己）')
})

test('a blocked wake explains what the gate did', () => {
  assert.match(core.gateOutcome(dict('zh'), 'unrouted'), /无处可唤醒/)
  assert.match(core.gateOutcome(dict('en'), 'unrouted'), /nothing could be woken/)
  // Gates without a dedicated line stay quiet instead of printing a token.
  assert.equal(core.gateOutcome(dict('zh'), 'quiet_hours'), '')
  assert.equal(core.gateOutcome(dict('zh'), undefined), '')
})

test('every recorded event type has a Chinese name', () => {
  for (const type of EVENT_TYPES) {
    assert.equal(core.eventLabel(dict('zh'), type), DICTS.zh[`event_${type.replace('.', '_')}`])
    assert.notEqual(core.eventLabel(dict('zh'), type), type, `${type} still shows raw`)
    assert.ok(DICTS.en[`event_${type.replace('.', '_')}`].length > 0, `${type} is missing in en`)
  }
  // An unknown type stays raw rather than turning into a wrong sentence.
  assert.equal(core.eventLabel(dict('zh'), 'issue.unknown'), 'issue.unknown')
  assert.equal(core.eventLabel(dict('zh'), undefined), '')
})

test('#255 renders the event, the level and the live session title', () => {
  // The stored decision this comes from (dispatch-255.json, type issue.started).
  const { text, elements } = render({
    seq: 255,
    type: 'issue.started',
    level: 'L-target',
    mode: 'reuse',
    sessionId: 'session-wb-55eb541f-d54b-4bcb-bde0-3a60670605f0',
    reason: 'producer named a session',
    suppressed: null,
    decidedAt: Date.now(),
  })
  assert.match(text, /#255/)
  assert.match(text, /需求开局/)
  assert.match(text, /生产者指定会话/)
  assert.match(text, /→/)
  assert.match(text, /会话/)
  assert.doesNotMatch(text, /L-target|L0|L1|L2|L3|L4/)
  assert.doesNotMatch(text, /producer named a session/, 'decision.reason is a log line, not UI text')
  const refs = elements.filter(node => typeof node.type === 'function' && node.props?.sessionId !== undefined)
  assert.equal(refs.length, 1, 'the target session is rendered as a session link')
  assert.equal(refs[0].props.sessionId, 'session-wb-55eb541f-d54b-4bcb-bde0-3a60670605f0')
})

test('a decision with no session says "unknown session" instead of an empty shell', () => {
  for (const sessionId of [null, undefined, '', 42]) {
    const { text, elements } = render({
      seq: 255, type: 'issue.started', level: 'L-target', mode: 'reuse', sessionId, decidedAt: Date.now(),
    })
    assert.match(text, /未知会话/, `sessionId ${String(sessionId)} must not render an empty target`)
    const refs = elements.filter(node => typeof node.type === 'function' && node.props?.sessionId !== undefined)
    assert.equal(refs.length, 0, 'no session link without a session id')
  }
})

test('a blocked decision keeps its event type and appends the outcome', () => {
  const unrouted = render({
    seq: 306, type: 'issue.created', level: 'L4', mode: 'none', sessionId: null,
    reason: 'unrouted (suppressed: unrouted)', suppressed: 'unrouted', decidedAt: Date.now(),
  })
  assert.match(unrouted.text, /需求创建/)
  assert.match(unrouted.text, /已拦截: 没有匹配去向/)
  assert.match(unrouted.text, /无处可唤醒/)
  assert.doesNotMatch(unrouted.text, /unrouted|nothing matched/, 'no raw gate token may survive')

  const selfTrigger = render({
    seq: 264, type: 'issue.commented', level: 'L2', mode: 'none', sessionId: null,
    reason: 'issue follower session (suppressed: self_trigger)', suppressed: 'self_trigger', decidedAt: Date.now(),
  })
  assert.match(selfTrigger.text, /新评论/)
  assert.match(selfTrigger.text, /已拦截: 会话自触发/)
  assert.doesNotMatch(selfTrigger.text, /self_trigger/)
})

test('a fresh wake and a no-wake decision still read as before', () => {
  const fresh = render({ seq: 7, type: 'task.completed', level: 'L0', mode: 'fresh', preset: 'standard', decidedAt: Date.now() })
  assert.match(fresh.text, /子任务完成/)
  assert.match(fresh.text, /任务完成回执/)
  assert.match(fresh.text, /新会话 · standard/)
  const none = render({ seq: 8, type: 'issue.assigned', level: 'L3', mode: 'none', decidedAt: Date.now() })
  assert.match(none.text, /需求指派/)
  assert.match(none.text, /不唤醒/)
})
