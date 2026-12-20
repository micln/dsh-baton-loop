import assert from 'node:assert/strict'
import test from 'node:test'
import { openStore } from '../../src/storage/store.js'

function backend() {
  const tables = new Map()
  return { async open(spec) {
    for (const name of Object.keys(spec.tables)) if (!tables.has(name)) {
      const records = new Map()
      tables.set(name, { get: key => records.get(key), entries: () => records.entries(), put: async (key, value) => records.set(key, JSON.parse(JSON.stringify(value))), delete: async key => records.delete(key) })
    }
    return { table: name => tables.get(name), close: async () => {} }
  } }
}

test('shadow and reloaded durable event and decision have identical JSON representation', async () => {
  const domain = backend()
  const store = await openStore(domain)
  store.put('log', 'e1', { event: { id: 'e1', payload: { text: 'ok', optional: undefined }, subject: undefined } })
  store.put('decisions', 'd1', { decision: { mode: 'reuse', suppressed: undefined, values: [null, true, 0] } })
  const before = [store.get('log', 'e1'), store.get('decisions', 'd1')]
  assert.deepEqual(before, [{ event: { id: 'e1', payload: { text: 'ok' } } }, { decision: { mode: 'reuse', values: [null, true, 0] } }])
  assert.equal(await store.flush(), true)
  const reopened = await openStore(domain)
  assert.deepEqual([reopened.get('log', 'e1'), reopened.get('decisions', 'd1')], before)
})

test('invalid values reject synchronously without changing shadow or queue', async () => {
  const store = await openStore(backend())
  store.put('meta', 'key', { value: 'original' })
  const cycle = {}; cycle.self = cycle
  const sparse = new Array(1)
  for (const invalid of [undefined, NaN, Infinity, -Infinity, 2n, Symbol('x'), () => {}, [undefined], sparse, { value: NaN }, { value: () => {} }, cycle, new Date()]) {
    assert.throws(() => store.put('meta', 'key', invalid), /JSON/)
    assert.deepEqual(store.get('meta', 'key'), { value: 'original' })
  }
  assert.equal(await store.flush(), true)
})

test('caller and read references cannot mutate shadow or durable values', async () => {
  const domain = backend()
  const store = await openStore(domain)
  const input = { value: { list: [1, { x: 2 }] } }
  store.put('meta', 'key', input)
  input.value.list[1].x = 10
  store.get('meta', 'key').value.list[1].x = 20
  store.entries('meta')[0][1].value.list[1].x = 30
  assert.deepEqual(store.get('meta', 'key'), { value: { list: [1, { x: 2 }] } })
  assert.equal(await store.flush(), true)
  const reopened = await openStore(domain)
  assert.deepEqual(reopened.get('meta', 'key'), { value: { list: [1, { x: 2 }] } })
})

test('peek reads shadow, durable and tombstoned records without copying them', async () => {
  const domain = backend()
  const store = await openStore(domain)
  store.put('meta', 'key', { value: { list: [1, 2] } })
  const shadow = store.peek('meta', 'key')
  assert.deepEqual(shadow, { value: { list: [1, 2] } })
  assert.equal(store.peek('meta', 'key'), shadow, 'peek returns the live shadow record')
  assert.notEqual(store.get('meta', 'key'), shadow, 'get still returns a normalized copy')
  assert.equal(await store.flush(), true)
  assert.deepEqual(store.peek('meta', 'key'), { value: { list: [1, 2] } })
  store.del('meta', 'key')
  assert.equal(store.peek('meta', 'key'), undefined)
  assert.equal(store.get('meta', 'key'), undefined)
  assert.equal(await store.flush(), true)
  assert.equal(store.peek('meta', 'key'), undefined)
})
