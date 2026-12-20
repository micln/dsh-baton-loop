import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * Node-side loader for the package-local client chunks.
 *
 * `client.dicts.js` and `client.styles.js` are not part of the bundle: the host
 * fetches them through `require.async` (see `loadChunks()` in client.js and
 * AGENTS.md hard rule 0). A test that stubs only `require('react')` therefore
 * cannot see them, so read them here instead of reading them off `core`.
 */
export function loadChunk(file) {
  const source = readFileSync(new URL(`../../src/web/${file}`, import.meta.url), 'utf8')
  let captured
  const window = { __ModuleLoader__: { load: definition => { captured = definition } } }
  // eslint-disable-next-line no-new-func -- a chunk is a script, not a module
  new Function('window', source)(window)
  assert.ok(captured !== undefined, `${file} must call __ModuleLoader__.load`)
  assert.equal(captured.chunk, file, `${file} must register under its own file name`)
  return captured.factory()
}

const loaded = new Map()

/** The chunk's exports, loaded once per test process. */
export function chunk(file) {
  if (!loaded.has(file)) loaded.set(file, loadChunk(file))
  return loaded.get(file)
}

/** The en/zh pairs, as `apply()` sees them after `require.async`. */
export const DICTS = chunk('client.dicts.js').DICTS

/**
 * A `require` stub for a bundle loaded in node: `react` from `base`, plus the
 * sibling chunks through `require.async`. `apply()` needs the latter; tests
 * that only touch `core` can keep their plain `require`.
 */
export function chunkRequire(base = id => { throw new Error(`unexpected require: ${id}`) }) {
  const require = id => base(id)
  require.async = async spec => {
    const file = String(spec).replace(/^\.\//, '')
    assert.ok(/^client\.[\w.-]+\.js$/.test(file), `not a client chunk: ${spec}`)
    return chunk(file)
  }
  return require
}
