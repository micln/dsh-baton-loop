import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/** Load `client.js` with the host's module loader stubbed (same shape as wire.test.js). */
function loadClientBundle() {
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
  return captured.factory(require)
}

const { core } = loadClientBundle()

test('parseMarkdown splits paragraphs, headings, fences, quotes, lists and rules', () => {
  const blocks = core.parseMarkdown([
    '# Title',
    '',
    'first',
    'second',
    '',
    '```js',
    'const a = 1',
    '```',
    '',
    '> quoted',
    '> more',
    '',
    '- one',
    '- two',
    '',
    '1. first',
    '2. second',
    '',
    '---',
  ].join('\n'))
  assert.deepEqual(blocks, [
    { type: 'h', level: 1, text: 'Title' },
    { type: 'p', text: 'first\nsecond' },
    { type: 'code', lang: 'js', text: 'const a = 1' },
    { type: 'quote', text: 'quoted\nmore' },
    { type: 'ul', items: ['one', 'two'] },
    { type: 'ol', items: ['first', 'second'] },
    { type: 'hr' },
  ])
})

test('parseMarkdown tolerates empty input, CRLF and unclosed fences', () => {
  assert.deepEqual(core.parseMarkdown(''), [])
  assert.deepEqual(core.parseMarkdown(undefined), [])
  assert.deepEqual(core.parseMarkdown('a\r\nb'), [{ type: 'p', text: 'a\nb' }])
  assert.deepEqual(core.parseMarkdown('```\nraw'), [{ type: 'code', lang: '', text: 'raw' }])
  assert.deepEqual(core.parseMarkdown('##   spaced  ##'), [{ type: 'h', level: 2, text: 'spaced' }])
})

test('parseInline marks code, emphasis, strike and links', () => {
  assert.deepEqual(core.parseInline('plain'), [{ type: 'text', text: 'plain' }])
  assert.deepEqual(
    core.parseInline('a `code` **bold** *em* ~~gone~~ [doc](/x)'),
    [
      { type: 'text', text: 'a ' },
      { type: 'code', text: 'code' },
      { type: 'text', text: ' ' },
      { type: 'strong', text: 'bold' },
      { type: 'text', text: ' ' },
      { type: 'em', text: 'em' },
      { type: 'text', text: ' ' },
      { type: 'del', text: 'gone' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'doc', href: '/x' },
    ],
  )
})

test('parseInline leaves unmatched markers as text', () => {
  assert.deepEqual(core.parseInline('a ** b'), [{ type: 'text', text: 'a ** b' }])
  assert.deepEqual(core.parseInline('`unclosed'), [{ type: 'text', text: '`unclosed' }])
})

test('safeHref admits web and in-app targets only', () => {
  assert.equal(core.safeHref('https://example.com/a'), 'https://example.com/a')
  assert.equal(core.safeHref('HTTP://example.com'), 'HTTP://example.com')
  assert.equal(core.safeHref('/issues/1'), '/issues/1')
  assert.equal(core.safeHref('#top'), '#top')
  assert.equal(core.safeHref('javascript:alert(1)'), null)
  assert.equal(core.safeHref('data:text/html,x'), null)
  assert.equal(core.safeHref(' //example.com'), null)
  assert.equal(core.safeHref(null), null)
})

test('stateTone maps workflow states to pill tones', () => {
  assert.equal(core.stateTone('in_progress'), 'warn')
  assert.equal(core.stateTone('awaiting_acceptance'), 'review')
  assert.equal(core.stateTone('blocked'), 'danger')
  assert.equal(core.stateTone('accepted'), 'success')
  assert.equal(core.stateTone('closed'), 'muted')
  assert.equal(core.stateTone('nonsense'), 'neutral')
  assert.equal(core.stateTone(undefined), 'neutral')
})

test('activityOf merges comments and decisions by timestamp', () => {
  const items = core.activityOf(
    [{ id: 'c2', ts: 20, body: 'later' }, { id: 'c1', ts: 10, body: 'earlier' }],
    [{ seq: 3, decidedAt: 15, level: 'L0' }, { seq: 2, decidedAt: 5, level: 'L-target' }],
  )
  assert.deepEqual(items.map(item => item.key), ['d:2:L-target', 'c:c1', 'd:3:L0', 'c:c2'])
  assert.equal(items[1].kind, 'comment')
  assert.equal(items[0].kind, 'decision')
})

test('activityOf survives missing or malformed streams', () => {
  assert.deepEqual(core.activityOf(undefined, undefined), [])
  assert.deepEqual(core.activityOf([{ id: 'c', body: 'no ts' }], []), [
    { kind: 'comment', key: 'c:c', ts: 0, comment: { id: 'c', body: 'no ts' } },
  ])
})
