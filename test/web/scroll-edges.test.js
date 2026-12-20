import assert from 'node:assert/strict'
import test from 'node:test'
import { client } from '../helpers/wire-fixture.js'
import { DICTS } from '../helpers/client-chunks.mjs'

const edges = client.core.scrollEdges

test('content that fits never shows a jump button', () => {
  assert.deepEqual(edges({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 }), {
    scrollable: false, atTop: true, atBottom: true,
  })
  // 1–2px of sub-pixel overflow is rounding, not a screenful.
  assert.equal(edges({ scrollTop: 0, scrollHeight: 401, clientHeight: 400 }).scrollable, false)
  assert.equal(edges({ scrollTop: 0, scrollHeight: 402, clientHeight: 400 }).scrollable, false)
  assert.equal(edges({ scrollTop: 0, scrollHeight: 403, clientHeight: 400 }).scrollable, true)
})

test('the top edge hides only the top button', () => {
  const at = top => edges({ scrollTop: top, scrollHeight: 1000, clientHeight: 400 })
  assert.deepEqual(at(0), { scrollable: true, atTop: true, atBottom: false })
  assert.equal(at(1).atTop, true, '1px is still the top')
  assert.equal(at(2).atTop, true, '2px is still the top')
  assert.equal(at(3).atTop, false)
})

test('the bottom edge hides only the bottom button', () => {
  // 1000 - 400 leaves a 600px travel range.
  const at = top => edges({ scrollTop: top, scrollHeight: 1000, clientHeight: 400 })
  assert.deepEqual(at(600), { scrollable: true, atTop: false, atBottom: true })
  assert.equal(at(598).atBottom, true, '2px short of the bottom still counts')
  assert.equal(at(597).atBottom, false, '3px short is not the bottom yet')
  assert.equal(at(599.4).atBottom, true, 'fractional scroll offsets are normal on zoomed screens')
})

test('the middle shows both buttons', () => {
  assert.deepEqual(edges({ scrollTop: 300, scrollHeight: 1000, clientHeight: 400 }), {
    scrollable: true, atTop: false, atBottom: false,
  })
})

test('negative, missing and NaN measurements fall back to the top', () => {
  assert.deepEqual(edges({ scrollTop: -40, scrollHeight: 1000, clientHeight: 400 }), {
    scrollable: true, atTop: true, atBottom: false,
  })
  assert.deepEqual(edges({ scrollTop: Number.NaN, scrollHeight: 1000, clientHeight: 400 }), {
    scrollable: true, atTop: true, atBottom: false,
  })
  assert.deepEqual(edges({ scrollTop: 900, scrollHeight: 1000, clientHeight: 400 }), {
    scrollable: true, atTop: false, atBottom: true,
  }, 'an over-scrolled offset clamps to the bottom, not past it')
  assert.deepEqual(edges({ scrollTop: -40, scrollHeight: Number.NaN, clientHeight: Number.NaN }), {
    scrollable: false, atTop: true, atBottom: true,
  })
  assert.deepEqual(edges({ scrollHeight: 900, clientHeight: 400 }), {
    scrollable: true, atTop: true, atBottom: false,
  }, 'a missing scrollTop is the top')
  assert.deepEqual(edges(undefined), { scrollable: false, atTop: true, atBottom: true })
  assert.deepEqual(edges(null), { scrollable: false, atTop: true, atBottom: true })
})

test('the jump buttons carry both locale wordings', () => {
  assert.equal(DICTS.zh.scrollTop, '回到顶部')
  assert.equal(DICTS.zh.scrollBottom, '前往底部')
  assert.equal(DICTS.en.scrollTop, 'Back to top')
  assert.equal(DICTS.en.scrollBottom, 'Go to bottom')
})
