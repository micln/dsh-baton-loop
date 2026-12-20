import assert from 'node:assert/strict'
import test from 'node:test'
import { openStore } from '../../src/storage/store.js'
import { Bus, eventIdOf } from '../../src/domain/bus.js'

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
          next?.onStart?.()
          if (next?.gate) await next.gate
          if (next?.error) throw next.error
          records.set(key, JSON.parse(JSON.stringify(value)))
        },
        delete: async key => {
          const next = control.deletes.shift()
          next?.onStart?.()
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

test('a back-to-back newer write wins when the old write fails in flight', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  control.puts.push({ error: new Error('stale failure') })
  store.put('meta', 'k', { value: 'old' })
  store.put('meta', 'k', { value: 'new' })
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(durable('meta', 'k'), { value: 'new' })

  // The stale failure must not be queued for a retry that overwrites `new`.
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(durable('meta', 'k'), { value: 'new' })
})

test('a new write queued during a retry wins over the stale retry value', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  control.puts.push({ error: new Error('transient') })
  store.put('meta', 'k', { value: 'old' })
  assert.equal(await store.flush(), false)

  const started = deferred()
  const gate = deferred()
  control.puts.push({ gate: gate.promise, onStart: started.resolve })
  const flushing = store.flush()
  await started.promise
  const newer = store.put('meta', 'k', { value: 'new' })
  gate.resolve()
  assert.equal(await flushing, true)
  await newer
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.deepEqual(durable('meta', 'k'), { value: 'new' })
})

test('a stale retry that fails after being superseded is ignored', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  control.puts.push({ error: new Error('first failure') })
  store.put('meta', 'k', { value: 'old' })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError.message, 'first failure')

  const started = deferred()
  const gate = deferred()
  control.puts.push({ gate: gate.promise, error: new Error('stale retry failed'), onStart: started.resolve })
  const flushing = store.flush()
  await started.promise
  const newer = store.put('meta', 'k', { value: 'new' })
  gate.resolve()
  assert.equal(await flushing, true)
  assert.equal(store.lastWriteError, undefined)
  await newer
  assert.equal(await store.flush(), true)
  assert.deepEqual(durable('meta', 'k'), { value: 'new' })
})

test('a delete supersedes a failed put and a put supersedes a failed delete', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)

  control.puts.push({ error: new Error('put failed') })
  store.put('meta', 'k', { value: 'old' })
  store.del('meta', 'k')
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.equal(durable('meta', 'k'), undefined)
  assert.equal(await store.flush(), true)
  assert.equal(durable('meta', 'k'), undefined)

  control.deletes.push({ error: new Error('delete failed') })
  store.del('meta', 'k')
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError.message, 'delete failed')
  store.put('meta', 'k', { value: 'fresh' })
  assert.equal(await store.flush(), true)
  assert.equal(store.lastWriteError, undefined)
  assert.equal(await store.flush(), true)
  assert.deepEqual(durable('meta', 'k'), { value: 'fresh' })
})

test('a successful flush drops confirmed shadow values and write generations', async () => {
  const { domain, durable } = backend()
  const store = await openStore(domain)
  store.put('log', 'e1', { event: { id: 'e1', payload: { text: 'a' } } })
  store.put('log', 'e2', { event: { id: 'e2', payload: { text: 'b' } } })
  store.put('meta', 'seq', { value: 2 })
  assert.equal(store.shadow.get('log').size, 2)
  assert.ok(store.latestWrites.size > 0)

  assert.equal(await store.flush(), true)
  assert.equal(store.shadow.get('log').size, 0)
  assert.equal(store.shadow.get('meta').size, 0)
  assert.equal(store.latestWrites.size, 0)
  assert.equal(store.failedWrites.size, 0)
  assert.deepEqual(store.get('log', 'e1'), { event: { id: 'e1', payload: { text: 'a' } } })
  assert.deepEqual(durable('log', 'e1'), { event: { id: 'e1', payload: { text: 'a' } } })
  assert.deepEqual(store.entries('log').map(([key]) => key).sort(), ['e1', 'e2'])
  assert.deepEqual(store.entries('log').find(([key]) => key === 'e2')[1], { event: { id: 'e2', payload: { text: 'b' } } })
})

test('a failed write keeps its shadow value and generation until a retry lands', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const error = new Error('retryable put failed')
  control.puts.push({ error })
  store.put('meta', 'key', { value: 'pending' })
  assert.equal(await store.flush(), false)
  assert.equal(store.lastWriteError, error)
  assert.deepEqual(store.shadow.get('meta').get('key'), { value: 'pending' })
  assert.equal(store.latestWrites.size, 1)
  assert.equal(store.failedWrites.size, 1)
  assert.equal(durable('meta', 'key'), undefined)

  assert.equal(await store.flush(), true)
  assert.equal(store.shadow.get('meta').size, 0)
  assert.equal(store.latestWrites.size, 0)
  assert.equal(store.failedWrites.size, 0)
  assert.deepEqual(store.get('meta', 'key'), { value: 'pending' })
  assert.deepEqual(durable('meta', 'key'), { value: 'pending' })
})

test('back-to-back puts keep the newest shadow until that write lands', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  const gate = deferred()
  control.puts.push({ gate: gate.promise })
  store.put('meta', 'k', { value: 'old' })
  store.put('meta', 'k', { value: 'new' })
  assert.deepEqual(store.get('meta', 'k'), { value: 'new' })
  assert.equal(store.latestWrites.size, 1)
  gate.resolve()
  assert.equal(await store.flush(), true)
  assert.equal(store.shadow.get('meta').size, 0)
  assert.equal(store.latestWrites.size, 0)
  assert.deepEqual(durable('meta', 'k'), { value: 'new' })
  assert.deepEqual(store.get('meta', 'k'), { value: 'new' })
})

test('a confirmed delete drops its tombstone and a failed one keeps it until retry', async () => {
  const { domain, control, durable } = backend()
  const store = await openStore(domain)
  store.put('meta', 'key', { value: 1 })
  assert.equal(await store.flush(), true)

  store.del('meta', 'key')
  assert.equal(store.shadow.get('meta').get('key') !== undefined, true)
  assert.equal(store.get('meta', 'key'), undefined)
  assert.equal(await store.flush(), true)
  assert.equal(store.shadow.get('meta').size, 0)
  assert.equal(store.latestWrites.size, 0)
  assert.equal(durable('meta', 'key'), undefined)
  assert.equal(store.get('meta', 'key'), undefined)
  assert.deepEqual(store.entries('meta'), [])

  store.put('meta', 'key', { value: 2 })
  assert.equal(await store.flush(), true)
  control.deletes.push({ error: new Error('retryable delete failed') })
  store.del('meta', 'key')
  assert.equal(store.get('meta', 'key'), undefined)
  assert.equal(await store.flush(), false)
  assert.equal(store.shadow.get('meta').size, 1)
  assert.equal(store.latestWrites.size, 1)
  assert.deepEqual(durable('meta', 'key'), { value: 2 })
  assert.equal(await store.flush(), true)
  assert.equal(store.shadow.get('meta').size, 0)
  assert.equal(store.latestWrites.size, 0)
  assert.equal(durable('meta', 'key'), undefined)
})

test('a crash after a failed seq write cannot reuse the event id on restart', async () => {
  const { domain, control, durable } = backend()
  const first = await openStore(domain)
  const bus = new Bus(first, { maxDepth: 3, now: () => 1 })
  const input = { source: 'test', type: 'ping', partition: 'p', dedupeKey: 'first' }
  control.puts.push({ error: new Error('seq write failed') })
  assert.equal(bus.append(input).event.seq, 1)
  assert.equal(await first.flush(), false)
  assert.notEqual(durable('log', eventIdOf(1)), undefined)
  assert.equal(durable('meta', 'seq'), undefined)

  const reopened = await openStore(domain)
  const recovered = new Bus(reopened, { maxDepth: 3, now: () => 2 })
  recovered.repair()
  assert.equal(await reopened.flush(), true)
  assert.equal(recovered.append({ ...input, dedupeKey: 'second' }).event.seq, 2)
  assert.equal(await reopened.flush(), true)
  assert.equal(durable('log', eventIdOf(1)).event.seq, 1, 'the first event is still in the log')
  assert.equal(durable('log', eventIdOf(2)).event.seq, 2)
})

test('a crash after a failed log write does not swallow a retry as a duplicate', async () => {
  const { domain, control, durable } = backend()
  const first = await openStore(domain)
  const bus = new Bus(first, { maxDepth: 3, now: () => 1 })
  const input = { source: 'test', type: 'ping', partition: 'p', dedupeKey: 'retry-me' }
  control.puts.push(undefined, { error: new Error('log write failed') })
  assert.equal(bus.append(input).event.seq, 1)
  assert.equal(await first.flush(), false)
  assert.equal(durable('log', eventIdOf(1)), undefined)
  assert.notEqual(durable('dedupe', 'retry-me'), undefined)

  const reopened = await openStore(domain)
  const recovered = new Bus(reopened, { maxDepth: 3, now: () => 2 })
  recovered.repair()
  assert.equal(await reopened.flush(), true)
  assert.equal(durable('dedupe', 'retry-me'), undefined)
  const retry = recovered.append(input)
  assert.equal(retry.duplicate, false)
  assert.equal(retry.event.seq, 2)
  assert.equal(await reopened.flush(), true)
  assert.equal(durable('log', eventIdOf(2)).event.dedupeKey, 'retry-me')
})
