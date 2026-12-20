import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { isClientChunk } from '../../scripts/watch-client-chunks.mjs'

test('the chunk watcher includes every pure-data chunk and ignores the main bundle', () => {
  assert.equal(isClientChunk('client.spec.js'), true)
  assert.equal(isClientChunk('client.dicts.js'), true)
  assert.equal(isClientChunk('client.styles.js'), true)
  assert.equal(isClientChunk('client.js'), false)
  assert.equal(isClientChunk('wire.js'), false)
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.match(pkg.scripts['watch:client'], /watch-client-chunks\.mjs/)
  assert.ok(pkg.files.includes('scripts/watch-client-chunks.mjs'))
})
