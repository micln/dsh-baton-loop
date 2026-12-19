import assert from 'node:assert/strict'
import test from 'node:test'
import { openStore } from './store.js'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function backend() {
  const tables = new Map()
  const control = { puts: [], deletes: [], closed: 0 }
  const domain = { async open(spec) {
    for (const name of Object.keys(spec.tables)) if (!tables.has(name)) {
      const records = new Map()
      tables.set(name, {
        get: key => records.get(key),
        entries: () => records.entries(),
        put: async (key, value) => {
          const next = control.puts.shift()
          if (next?.gate) await next.gate
          if (next?.error) throw next.error
          records.set(key, JSON.parse(JSON.stringify(value)))
        },
        delete: async key => {
          const next = control.deletes.shift()
          if (next?.gate) await next.gate
          if (next?.error) throw next.error
          records.delete(key)
        },
      })
    }
    return { table: name => tables.get(name), close: async () => { control.closed += 1 } }
  } }
  const durable = (table, key) => tables.get(table)?.get(key)
  return { domain, control, durable }
}

test('a transient write failure is reported once and a later successful write recovers on flush', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('transient put failed')
  control.puts.push({ error })
  store.put('meta', 'lost', { value: 'first' })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  assert.deepEqual(store.get('meta', 'lost'), { value: 'first' })
  assert.equal(durable('meta', 'lost'), undefined)

  store.put('meta', 'saved', { value: 'second' })
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(store.get('meta', 'saved'), { value: 'second' })
  assert.deepEqual(durable('meta', 'saved'), { value: 'second' })
  assert.deepEqual(durable('meta', 'lost'), { value: 'first' })
})

test('the next flush retries reported failures and clears lastWriteError on success', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('transient put failed')
  control.puts.push({ error })
  store.put('meta', 'key', { value: 1 })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  assert.equal(durable('meta', 'key'), undefined)

  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(durable('meta', 'key'), { value: 1 })
})

test('a newer write to the same record supersedes its failed attempt', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('stale write failed')
  control.puts.push({ error })
  store.put('meta', 'key', { value: 'old' })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)

  store.put('meta', 'key', { value: 'new' })
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(store.get('meta', 'key'), { value: 'new' })
  assert.deepEqual(durable('meta', 'key'), { value: 'new' })
})

test('consecutive write failures keep flush false and expose the latest error', async () => {
  const { domain, control } = backend()
  const store = await openStore(domain)
  const first = new Error('first failure')
  const second = new Error('second failure')
  control.puts.push({ error: first })
  store.put('meta', 'a', { value: 1 })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, first)

  control.puts.push({ error: second })
  store.put('meta', 'b', { value: 2 })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, second)
  assert.deepEqual(store.get('meta', 'b'), { value: 2 })

  store.put('meta', 'c', { value: 3 })
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(store.get('meta', 'a'), { value: 1 })
  assert.deepEqual(store.get('meta', 'b'), { value: 2 })
})

test('a flush covering a mixed batch fails once and the next flush clears the error', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('batch failure')
  control.puts.push({ error })
  store.put('meta', 'a', { value: 1 })
  store.put('meta', 'b', { value: 2 })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  assert.equal(durable('meta', 'a'), undefined)
  assert.deepEqual(durable('meta', 'b'), { value: 2 })

  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(store.get('meta', 'a'), { value: 1 })
  assert.deepEqual(durable('meta', 'a'), { value: 1 })
  assert.deepEqual(durable('meta', 'b'), { value: 2 })
})

test('a flush only covers writes queued before its barrier', async () => {
  const { domain, control } = backend()
  const store = await openStore(domain)
  const firstGate = deferred()
  const secondError = new Error('late failure')
  control.puts.push({ gate: firstGate.promise })
  store.put('meta', 'first', { value: 1 })
  const firstFlush = store.flush()
  control.puts.push({ error: secondError })
  store.put('meta', 'second', { value: 2 })
  const secondFlush = store.flush()
  firstGate.resolve()
  assert.equal(await firstFlush, true)
  assert.equal(await secondFlush, false)
  assert.equal(store.lastWriteError, secondError)
  assert.deepEqual(store.get('meta', 'second'), { value: 2 })

  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(store.get('meta', 'first'), { value: 1 })
  assert.deepEqual(store.get('meta', 'second'), { value: 2 })
})

test('a failing write queued while flush is waiting is reported by the later flush', async () => {
  const { domain, control } = backend()
  const store = await openStore(domain)
  const firstGate = deferred()
  const secondGate = deferred()
  const firstError = new Error('first failure')
  const secondError = new Error('second failure')
  control.puts.push({ gate: firstGate.promise, error: firstError })
  store.put('meta', 'first', { value: 1 })
  const firstFlush = store.flush()
  control.puts.push({ gate: secondGate.promise, error: secondError })
  store.put('meta', 'second', { value: 2 })
  const secondFlush = store.flush()

  firstGate.resolve()
  assert.equal(await firstFlush, false)
  assert.equal(store.lastWriteError, firstError)
  secondGate.resolve()
  assert.equal(await secondFlush, false)
  assert.equal(store.lastWriteError, secondError)

  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
})

test('delete failures follow the same flush lifecycle as put', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  store.put('meta', 'key', { value: 1 })
  assert.equal(await store.flush(), true)

  const error = new Error('transient delete failed')
  control.deletes.push({ error })
  store.del('meta', 'key')
  assert.equal(store.get('meta', 'key'), undefined)
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  assert.deepEqual(durable('meta', 'key'), { value: 1 })

  store.del('meta', 'key')
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.equal(durable('meta', 'key'), undefined)
})

test('close reports an unreported write failure and still releases the domain', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  control.puts.push({ error: new Error('before close') })
  store.put('meta', 'key', { value: 1 })
  await assert.rejects(store.close(), /workbench storage flush failed: Error: before close/)
  assert.equal(control.closed, 1)
  assert.equal(durable('meta', 'key'), undefined)
})

test('close succeeds after the failed flush was already reported', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('reported failure')
  control.puts.push({ error })
  store.put('meta', 'key', { value: 1 })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  await store.close()
  assert.equal(control.closed, 1)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(durable('meta', 'key'), { value: 1 })
})
