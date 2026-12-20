import assert from 'node:assert/strict'
import test from 'node:test'
import { chunk } from '../helpers/client-chunks.mjs'

/**
 * Typography contract: the panel copies the shell's type scale instead of keeping
 * a private ladder. The rules live in the `client.styles.js` chunk, so they are
 * asserted against what `stylesheet(tokens)` returns — the same text the panel
 * installs into its `<style>` element. Theme tokens are passed as stable
 * placeholders, since only the structure of the rules is under test here.
 */
const TOKEN_NAMES = ['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT']
const placeholder = Object.fromEntries(TOKEN_NAMES.map(name => [name, 'VAR']))
const css = chunk('client.styles.js').stylesheet(placeholder)

// The placeholders keep each rule body self-contained, so slicing on `{`/`}` stays
// safe even where a theme token used to interpolate.

/** Every rule body whose selector ends with `selector`. */
function rulesOf(selector) {
  const found = []
  let at = css.indexOf(`${selector}{`)
  while (at >= 0) {
    const end = css.indexOf('}', at)
    assert.ok(end > at, `${selector} rule must close`)
    found.push(css.slice(at, end + 1))
    at = css.indexOf(`${selector}{`, end)
  }
  assert.ok(found.length > 0, `stylesheet must declare ${selector}`)
  return found
}

/** The rule carrying the type declarations (the base rule, not a media variant). */
function ruleOf(selector) {
  const rules = rulesOf(selector)
  return rules.find(rule => rule.includes('font-size')) ?? rules[0]
}

/** The token rule is the one declaring the --wb-ui step. */
function tokenRule() {
  const at = css.indexOf('--wb-ui:')
  assert.ok(at >= 0, 'stylesheet must declare --wb-ui')
  const start = css.lastIndexOf('\n', at) + 1
  const end = css.indexOf('}', at)
  return css.slice(start, end + 1)
}

const tokens = tokenRule()

// Portal roots are appended to document.body by portalToBody(), so they sit outside
// .wb-panel. Without them in this selector list every var(--wb-*) inside the drawer
// and the avatar popovers resolves to nothing and the text falls back to 14px.
const PORTAL_ROOTS = ['.wb-panel', '.wb-backdrop', '.wb-avatar-pop', '.wb-avatar-card']

test('the token rule declares the host steps', () => {
  for (const declaration of [
    '--wb-ui:13px',
    '--wb-ui-lh:20px',
    '--wb-meta:12px',
    '--wb-meta-lh:20px',
    '--wb-tag:11px',
    '--wb-tag-lh:17px',
  ]) {
    assert.ok(tokens.includes(declaration), `token rule must declare ${declaration}`)
  }
  assert.ok(
    tokens.includes('font-family:var(--dsw-font-family)'),
    'token rule must carry the host font family',
  )
  assert.ok(tokens.includes('font-size:14px'), 'token rule must set the 14px base size')
})

test('the token rule covers every portal root', () => {
  const selector = tokens.slice(0, tokens.indexOf('{'))
  for (const root of PORTAL_ROOTS) {
    assert.ok(selector.includes(root), `token rule selector must list ${root}`)
  }
})

test('markdown and the composer ride the host content font size', () => {
  for (const selector of ['.wb-md', '.wb-composer textarea']) {
    const rule = ruleOf(selector)
    assert.ok(
      rule.includes('var(--dsh-content-font-size'),
      `${selector} must follow --dsh-content-font-size`,
    )
    assert.ok(
      rule.includes('var(--dsh-content-font-delta'),
      `${selector} must grow its line height with the host delta`,
    )
  }
})

test('code surfaces follow the host code font', () => {
  for (const selector of ['.wb-md code', '.wb-devtag', '.wb-avatar-card-id']) {
    const rule = ruleOf(selector)
    assert.ok(
      rule.includes('var(--ds-font-family-code'),
      `${selector} must follow --ds-font-family-code`,
    )
  }
})

test('row titles and meta lines keep the session-list steps', () => {
  const title = ruleOf('.wb-row-title')
  assert.ok(title.includes('font-size:14px'), 'row titles are 14px')
  assert.ok(title.includes('line-height:20px'), 'row titles are 20px tall')
  assert.ok(!title.includes('font-weight:600'), 'row titles stay regular weight like .title')
})

test('compact header wraps its navigation and actions when space is tight', () => {
  assert.ok(ruleOf('.wb-head').includes('flex-wrap:wrap'))
  assert.ok(ruleOf('.wb-tabs').includes('flex-wrap:wrap'))
  assert.ok(ruleOf('.wb-head-right').includes('flex-wrap:wrap'))
  assert.ok(!css.includes('.wb-head-sub{'))
})

test('no off-ladder sizes sneak back in', () => {
  assert.ok(!/font-size:1[0-3]\.[05]px/.test(css), 'drop the 10.5/11.5/12.5/13.5 ladder')
  assert.ok(!css.includes('font-weight:650'), 'use the host weights 400/500/600/700')
  const literalSizes = [...css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)].map(m => Number(m[1]))
  const allowed = new Set([10, 12, 14, 16, 18, 19])
  for (const size of literalSizes) {
    assert.ok(allowed.has(size), `font-size:${size}px is not a host step`)
  }
})

test('the issue body reads like a document, not an input box', () => {
  const body = ruleOf('.wb-issue-body')
  assert.ok(!body.includes('border:'), 'drop the frame: it is not an editable field')
  assert.ok(!body.includes('border-radius:'), 'drop the rounded frame with the border')
  for (const kept of ['background:', 'padding:', 'margin:', 'max-width:']) {
    assert.ok(body.includes(kept), `keep ${kept} so the body still stands apart`)
  }
})
