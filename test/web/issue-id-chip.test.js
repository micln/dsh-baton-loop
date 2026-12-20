import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'

/**
 * Every requirement shows its id next to its title: a five-digit face derived
 * from the full id that copies the full id on click. These tests pin the things
 * easy to break — the face stays five digits, the derivation is stable, the
 * clipboard gets the whole id (not the face), and the click must not bubble into
 * the row's "open the requirement" handler.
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
    useRef: () => ({ current: null }),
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

const { core } = loadClientBundle()
const en = key => DICTS.en[key]
const zh = key => DICTS.zh[key]
const ISSUE_ID = 'issue-ac7a1bb4-f9ad-4b18-9ce0-cc5eff54dc12'
const SHORT = '#28373'

test('the face is a five-digit code that stays put across reloads', () => {
  assert.equal(core.issueCode(ISSUE_ID), '28373')
  assert.equal(core.issueCode(ISSUE_ID), core.issueCode(ISSUE_ID))
  assert.match(core.issueCode(ISSUE_ID), /^\d{5}$/)
  assert.match(core.issueCode(''), /^\d{5}$/)
  assert.match(core.issueCode(undefined), /^\d{5}$/)
})

test('the chip shows the code but keeps the full id in its tooltip', () => {
  assert.deepEqual(core.idChipView(en, ISSUE_ID, false), {
    text: SHORT,
    title: `${ISSUE_ID} · Click to copy the full id`,
  })
  assert.deepEqual(core.idChipView(zh, ISSUE_ID, false), {
    text: SHORT,
    title: `${ISSUE_ID} · 点击复制完整 id`,
  })
  assert.equal(core.idChipView(en, ISSUE_ID, true).text, 'Copied')
  assert.equal(core.idChipView(zh, ISSUE_ID, true).text, '已复制')
})

test('a click copies the full id and never reaches the row underneath', async () => {
  const writes = []
  const previous = globalThis.navigator.clipboard
  globalThis.navigator.clipboard = { writeText: async text => { writes.push(text) } }
  try {
    const button = core.IssueIdChip({ t: en, id: ISSUE_ID })
    assert.equal(button.type, 'button')
    let stopped = 0
    await button.props.onClick({ stopPropagation: () => { stopped += 1 } })
    assert.deepEqual(writes, [ISSUE_ID], 'the clipboard gets the whole id, not the shortened face')
    assert.equal(stopped, 1, 'the row must not open as a side effect')
    button.props.onKeyDown({ stopPropagation: () => { stopped += 1 } })
    assert.equal(stopped, 2, 'Enter/Space on the chip must not open the row either')
  } finally {
    globalThis.navigator.clipboard = previous
  }
})

test('a failed copy stays silent instead of throwing or showing feedback', async () => {
  const previous = globalThis.navigator.clipboard
  globalThis.navigator.clipboard = { writeText: async () => { throw new Error('denied') } }
  try {
    const button = core.IssueIdChip({ t: zh, id: ISSUE_ID })
    await assert.doesNotReject(button.props.onClick({ stopPropagation: () => {} }))
    assert.deepEqual(button.props.children, [SHORT], 'the face is unchanged after a failure')
  } finally {
    globalThis.navigator.clipboard = previous
  }
})
