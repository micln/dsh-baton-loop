import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { client } from '../helpers/wire-fixture.js'

const { jumpBehavior } = client.core
const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')

test('a jump is smooth unless the OS asks for less motion', () => {
  assert.equal(jumpBehavior(false), 'smooth')
  assert.equal(jumpBehavior(true), 'auto')
  // Anything that is not an actual "matched" media query keeps the animation.
  assert.equal(jumpBehavior(undefined), 'smooth')
  assert.equal(jumpBehavior(null), 'smooth')
  assert.equal(jumpBehavior('reduce'), 'smooth', 'only a boolean true disables the animation')
})

test('the detail scroller reads prefers-reduced-motion and passes it to the jump', () => {
  assert.ok(
    source.includes("window.matchMedia('(prefers-reduced-motion: reduce)')"),
    'the jump must consult the reduced-motion media query',
  )
  assert.ok(
    source.includes('scrollToEdge(ref.current, edge, jumpBehavior(reducedMotion()))'),
    'the measured preference must reach scrollToEdge, not be computed and dropped',
  )
  assert.ok(
    !source.includes("scrollTo({ top, behavior: 'smooth' })"),
    'scrollToEdge must take the behavior as an argument instead of hardcoding smooth',
  )
})
