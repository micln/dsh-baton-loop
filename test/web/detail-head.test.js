import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { chunk } from '../helpers/client-chunks.mjs'

/** The detail header: project + age sit quietly at the title row's right edge. */
test('project and age live on the title row, not in the meta pills or their own line', () => {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  const tokens = Object.fromEntries(['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT'].map(name => [name, 'VAR']))
  const css = chunk('client.styles.js').stylesheet(tokens)
  assert.equal(source.includes('wb-crumb'), false, 'the standalone crumb row is gone')
  assert.equal(css.includes('.wb-crumb'), false, 'its stylesheet rules are gone too')
  const titleRow = source.slice(source.indexOf("className: 'wb-title-row'"), source.indexOf("className: 'wb-detail-meta'"))
  assert.ok(titleRow.indexOf("className: 'wb-title'") < titleRow.indexOf("className: 'wb-title-side'"), 'the title takes the free space before the right-side meta')
  assert.ok(titleRow.includes("className: 'wb-detail-project'"), 'the project name sits in the right-side meta')
  assert.ok(titleRow.includes("className: 'wb-detail-sep'"), 'a separator joins project and age')
  assert.ok(titleRow.includes('workspacePath'), 'the truncated project keeps the full path as its title')
  const meta = source.slice(source.indexOf("className: 'wb-detail-meta'"), source.indexOf("className: 'wb-pill wb-owner'"))
  assert.equal(meta.includes('relTime'), false, 'the meta row keeps only pills')
  assert.equal(meta.includes('wb-detail-project'), false)
  assert.match(css, /\.wb-title-row\{[^}]*align-items:baseline/)
  assert.match(css, /\.wb-title-side\{[^}]*flex:none/)
  assert.match(css, /\.wb-title-side\{[^}]*align-items:baseline/)
  assert.match(css, /\.wb-title-side\{[^}]*color:VAR/)
  assert.match(css, /\.wb-title-side\{[^}]*font-size:var\(--wb-meta\)/)
  assert.match(css, /\.wb-detail-project\{[^}]*text-overflow:ellipsis/)
  assert.match(css, /\.wb-detail-project\{[^}]*max-width:20ch/)
  assert.match(css, /@container \(max-width:520px\)\{\.wb-detail-project,\.wb-detail-sep\{display:none\}\}/)
})
