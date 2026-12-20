import assert from 'node:assert/strict'
import test from 'node:test'
import { Bus, eventIdOf, seqOfEventId, normalizeEvent, fallbackDedupeKey, cascadeDepth, deriveWakeMessageId, MAX_ATTEMPTS } from '../../src/domain/bus.js'

/** Minimal store port: a Map of table name to Map of key to value. */
function memoryStore() {
  const tables = new Map()
  const table = name => {
    if (!tables.has(name)) tables.set(name, new Map())
    return tables.get(name)
  }
  return {
    get: (name, key) => table(name).get(key),
    put: (name, key, value) => { table(name).set(key, value) },
    del: (name, key) => { table(name).delete(key) },
    keys: name => [...table(name).keys()],
    entries: name => [...table(name).entries()],
    update(name, key, fn) {
      const next = fn(table(name).get(key))
      table(name).set(key, next)
      return next
    },
  }
}

const base = { source: 'github', type: 'external.received', partition: 'repo:a', payload: { n: 1 } }

function newBus(options = {}) {
  return new Bus(memoryStore(), { maxDepth: 3, now: () => 1_000, ...options })
}

test('event ids round-trip through their sequence number', () => {
  assert.equal(eventIdOf(7), 'e000000000007')
  assert.equal(seqOfEventId('e000000000007'), 7)
  assert.throws(() => seqOfEventId('7'), /invalid event id/)
  assert.throws(() => seqOfEventId(undefined), /invalid event id/)
})

test('append allocates increasing sequence numbers', () => {
  const bus = newBus()
  assert.equal(bus.append(base).event.seq, 1)
  assert.equal(bus.append({ ...base, dedupeKey: 'k2' }).event.seq, 2)
})

test('a repeated dedupe key returns the stored event, not a second one', () => {
  const bus = newBus()
  const first = bus.append({ ...base, dedupeKey: 'delivery-1' })
  const second = bus.append({ ...base, dedupeKey: 'delivery-1', payload: { n: 99 } })
  assert.equal(first.duplicate, false)
  assert.equal(second.duplicate, true)
  assert.equal(second.event.id, first.event.id)
  assert.equal(second.event.payload.n, 1, 'the stored event wins over the retry body')
})

test('a body without a key collapses through the structural fallback key', () => {
  const bus = newBus()
  const first = bus.append({ ...base })
  const second = bus.append({ ...base, payload: { n: 1 } })
  assert.equal(second.duplicate, true)
  assert.equal(second.event.id, first.event.id)
  assert.equal(fallbackDedupeKey('github', 'external.received', { n: 1 }), first.event.dedupeKey)
})

test('a refused event leaves no hole in the sequence', () => {
  const bus = newBus()
  const refused = bus.append({ source: 'github', type: 'external.received', partition: 'p', depth: 2 })
  assert.equal(refused.event, undefined)
  assert.match(refused.errors.join(' '), /depth is owned by the bus/)
  assert.equal(bus.append({ ...base, dedupeKey: 'after' }).event.seq, 1)
})

test('producer-supplied identity fields are refused', () => {
  const bus = newBus()
  const result = bus.append({ ...base, id: 'e000000000001', seq: 5 })
  assert.match(result.errors.join(' '), /owned by the bus/)
})

test('an oversize inline payload must name a spill reference', () => {
  const bus = newBus()
  const big = { text: 'x'.repeat(20_000) }
  const refused = bus.append({ ...base, payload: big, dedupeKey: 'big' })
  assert.match(refused.errors.join(' '), /payloadRef/)
  const accepted = bus.append({ ...base, payload: big, payloadRef: 'file:///tmp/spill.json', dedupeKey: 'big2' })
  assert.equal(accepted.errors.length, 0)
  assert.equal(accepted.event.payloadRef, 'file:///tmp/spill.json')
  assert.deepEqual(accepted.event.payload, {})
})

test('depth is derived from the causing event and stops at the cap', () => {
  const bus = newBus({ maxDepth: 2 })
  const root = bus.append({ ...base, dedupeKey: 'root' }).event
  const child = bus.append({ ...base, dedupeKey: 'child', causationId: root.id }).event
  const grandchild = bus.append({ ...base, dedupeKey: 'grandchild', causationId: child.id })
  const great = bus.append({ ...base, dedupeKey: 'great', causationId: grandchild.event.id })
  assert.equal(root.depth, 0)
  assert.equal(child.depth, 1)
  assert.equal(grandchild.event.depth, 2)
  assert.equal(grandchild.suppressed, undefined)
  assert.equal(great.event.depth, 3)
  assert.equal(great.suppressed, 'depth', 'a capped cascade is stored but flagged, never silently dropped')
  assert.equal(cascadeDepth(2, 2).suppressed, true)
})

test('an unknown causation id leaves the child at the root depth', () => {
  const bus = newBus()
  const event = bus.append({ ...base, causationId: 'e000000000999' }).event
  assert.equal(event.depth, 0)
})

test('since returns events above the cursor, oldest first', () => {
  const bus = newBus()
  bus.append({ ...base, dedupeKey: 'a' })
  bus.append({ ...base, dedupeKey: 'b' })
  bus.append({ ...base, dedupeKey: 'c' })
  assert.deepEqual(bus.since(0).map(event => event.seq), [1, 2, 3])
  assert.deepEqual(bus.since(2).map(event => event.seq), [3])
  assert.deepEqual(bus.since(3), [])
})

test('claim refuses a live foreign lease and takes over an expired one', () => {
  let now = 1_000
  const bus = new Bus(memoryStore(), { maxDepth: 3, now: () => now, owner: 'me' })
  const event = bus.append({ ...base, dedupeKey: 'claim' }).event
  assert.equal(bus.claim('dispatch', event.seq, 50), true)
  const other = new Bus(bus.store, { maxDepth: 3, now: () => now, owner: 'other' })
  assert.equal(other.claim('dispatch', event.seq, 50), false)
  now = 1_100
  assert.equal(other.claim('dispatch', event.seq, 50), true, 'an expired lease is taken over')
})

test('three failed attempts move a pair to the dead letter and advance its cursor', () => {
  const bus = newBus()
  const event = bus.append({ ...base, dedupeKey: 'x' }).event
  assert.deepEqual(bus.fail('dispatch', event.seq, 'boom'), { attempts: 1, dead: false })
  assert.deepEqual(bus.fail('dispatch', event.seq, 'boom'), { attempts: 2, dead: false })
  assert.deepEqual(bus.fail('dispatch', event.seq, 'boom'), { attempts: MAX_ATTEMPTS, dead: true })
  assert.equal(bus.cursorOf('dispatch'), event.seq, 'a dead letter must not block the queue')
  assert.equal(bus.deadLetters().length, 1)
  assert.match(bus.deadLetters()[0].lastError, /boom/)
})

test('retrying a dead letter requeues its subscription from that event', () => {
  const bus = newBus()
  const event = bus.append({ ...base, dedupeKey: 'retry-dead' }).event
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) bus.fail('dispatch', event.seq, 'boom')
  const key = bus.deadLetters()[0].key
  assert.deepEqual(bus.retryDeadLetter(key), { retried: true, subscriptionId: 'dispatch', seq: event.seq })
  assert.equal(bus.cursorOf('dispatch'), event.seq - 1)
  assert.equal(bus.deadLetters().length, 0)
  assert.deepEqual(bus.retryDeadLetter(key), { retried: false })
})

test('a pair that succeeds after one or two failures clears its stale retry count', () => {
  for (const failures of [1, 2]) {
    const bus = newBus()
    const event = bus.append({ ...base, dedupeKey: `retry-${failures}` }).event
    for (let attempt = 0; attempt < failures; attempt += 1) {
      assert.deepEqual(bus.fail('dispatch', event.seq, 'boom'), { attempts: attempt + 1, dead: false })
      assert.equal(bus.deadLetters().length, 0, 'a retrying pair is not a dead letter')
    }
    bus.ack('dispatch', event.seq)
    assert.deepEqual(bus.deadLetters(), [])
    assert.equal(bus.cursorOf('dispatch'), event.seq)
  }
})

test('a genuine dead letter survives ack and keeps its attempt count', () => {
  const bus = newBus()
  const event = bus.append({ ...base, dedupeKey: 'dead' }).event
  bus.fail('dispatch', event.seq, 'x')
  bus.fail('dispatch', event.seq, 'x')
  assert.deepEqual(bus.fail('dispatch', event.seq, 'x'), { attempts: MAX_ATTEMPTS, dead: true })
  assert.equal(bus.deadLetters().length, 1)
  bus.ack('dispatch', event.seq)
  assert.equal(bus.deadLetters().length, 1, 'acking a dead pair does not erase the letter')
  assert.equal(bus.deadLetters()[0].attempts, MAX_ATTEMPTS)
})

test('an out-of-order ack never advances the cursor past a gap', () => {
  const bus = newBus()
  const first = bus.append({ ...base, dedupeKey: 'a1' }).event
  const second = bus.append({ ...base, dedupeKey: 'a2' }).event
  const third = bus.append({ ...base, dedupeKey: 'a3' }).event
  bus.ack('dispatch', third.seq)
  bus.ack('dispatch', second.seq)
  assert.equal(bus.cursorOf('dispatch'), 0, 'the unacked first event still blocks the cursor')
  assert.deepEqual(bus.since(bus.cursorOf('dispatch')).map(event => event.seq), [first.seq, second.seq, third.seq])
  assert.equal(bus.isCompleted('dispatch', second.seq), true)
  assert.equal(bus.isCompleted('dispatch', first.seq), false)
  assert.equal(bus.isCompleted('projection', second.seq), false, 'completion is per subscription')
  bus.ack('dispatch', first.seq)
  assert.equal(bus.cursorOf('dispatch'), third.seq, 'filling the gap advances through the contiguous run')
  assert.deepEqual(bus.since(bus.cursorOf('dispatch')), [])
})

test('a late ack of an already-advanced pair never rewinds the cursor', () => {
  const bus = newBus()
  const first = bus.append({ ...base, dedupeKey: 'r1' }).event
  const second = bus.append({ ...base, dedupeKey: 'r2' }).event
  bus.ack('dispatch', first.seq)
  bus.ack('dispatch', second.seq)
  assert.equal(bus.cursorOf('dispatch'), second.seq)
  bus.ack('dispatch', first.seq)
  assert.equal(bus.cursorOf('dispatch'), second.seq)
})

test('a dead letter beyond a gap still waits for the earlier event', () => {
  const bus = newBus()
  const first = bus.append({ ...base, dedupeKey: 'd1' }).event
  const second = bus.append({ ...base, dedupeKey: 'd2' }).event
  bus.fail('dispatch', second.seq, 'boom')
  bus.fail('dispatch', second.seq, 'boom')
  assert.deepEqual(bus.fail('dispatch', second.seq, 'boom'), { attempts: MAX_ATTEMPTS, dead: true })
  assert.equal(bus.cursorOf('dispatch'), 0, 'fail() does not skip the unacked earlier event')
  assert.equal(bus.isCompleted('dispatch', second.seq), true)
  assert.equal(bus.deadLetters().length, 1)
  bus.ack('dispatch', first.seq)
  assert.equal(bus.cursorOf('dispatch'), second.seq, 'the gap fill carries the cursor over the dead pair')
  assert.equal(bus.deadLetters().length, 1, 'the dead letter survives the delayed cursor advance')
})

test('claim and non-dead fail keep their lease semantics with ordered acks', () => {
  let now = 1_000
  const bus = new Bus(memoryStore(), { maxDepth: 3, now: () => now, owner: 'me' })
  const first = bus.append({ ...base, dedupeKey: 'c1' }).event
  const second = bus.append({ ...base, dedupeKey: 'c2' }).event
  assert.equal(bus.claim('dispatch', first.seq, 50), true)
  assert.equal(bus.claim('dispatch', second.seq, 50), true)
  bus.ack('dispatch', second.seq)
  assert.equal(bus.store.get('claims', `dispatch-${second.seq}`), undefined, 'ack drops only its own claim')
  assert.notEqual(bus.store.get('claims', `dispatch-${first.seq}`), undefined)
  assert.deepEqual(bus.fail('dispatch', first.seq, 'boom'), { attempts: 1, dead: false })
  assert.equal(bus.store.get('claims', `dispatch-${first.seq}`), undefined)
  assert.equal(bus.cursorOf('dispatch'), 0)
  assert.equal(bus.isCompleted('dispatch', second.seq), true)
  const other = new Bus(bus.store, { maxDepth: 3, now: () => now, owner: 'other' })
  assert.equal(other.claim('dispatch', first.seq, 50), true, 'an expired or released pair can be reclaimed')
})

test('wake message ids are deterministic per (event, target)', () => {
  assert.equal(deriveWakeMessageId(5, 'reuse:s1'), deriveWakeMessageId(5, 'reuse:s1'))
  assert.notEqual(deriveWakeMessageId(5, 'reuse:s1'), deriveWakeMessageId(5, 'reuse:s2'))
  assert.notEqual(deriveWakeMessageId(5, 'reuse:s1'), deriveWakeMessageId(6, 'reuse:s1'))
})

test('normalizeEvent rejects non-objects and bad subjects', () => {
  assert.deepEqual(normalizeEvent(null, { seq: 1, now: 0 }).errors, ['event must be an object'])
  const bad = normalizeEvent({ source: 's', type: 't', partition: 'p', subject: { kind: 'nope', id: 'x' } }, { seq: 1, now: 0 })
  assert.match(bad.errors.join(' '), /subject.kind/)
})

/** Old `since`: scan every log row, filter, sort, slice. The equivalence oracle. */
function referenceSince(store, cursor, limit = 100) {
  const out = []
  for (const [, row] of store.entries('log')) {
    if (row.event.seq > cursor) out.push(row.event)
  }
  out.sort((left, right) => left.seq - right.seq)
  return out.slice(0, limit)
}

/** Wrap a memory store to count full-table `entries` scans. */
function countingStore(inner) {
  const counts = { log: 0 }
  return {
    counts,
    get: (table, key) => inner.get(table, key),
    put: (table, key, value) => inner.put(table, key, value),
    del: (table, key) => inner.del(table, key),
    keys: table => inner.keys(table),
    entries: table => {
      if (table === 'log') counts.log += 1
      return inner.entries(table)
    },
    update: (table, key, fn) => inner.update(table, key, fn),
  }
}

test('since matches the direct scan across cursors, limits and large sequence gaps', () => {
  const store = memoryStore()
  const bus = new Bus(store, { maxDepth: 3, now: () => 1_000 })
  const append = key => bus.append({ ...base, dedupeKey: key, payload: { n: key } })
  for (let index = 1; index <= 8; index += 1) append(`k${index}`)
  store.put('meta', 'seq', { value: 1_000_000 })
  append('gap')
  append('gap2')
  assert.equal(append('k3').duplicate, true)

  const cursors = [0, 1, 3, 8, 9, 1_000_000, 1_000_001, 1_000_002, 1_000_003, Number.MAX_SAFE_INTEGER]
  const limits = [undefined, 1, 2, 5, 100, 500, 0, -1, 2.5, Infinity]
  for (const cursor of cursors) {
    for (const limit of limits) {
      const actual = limit === undefined ? bus.since(cursor) : bus.since(cursor, limit)
      const expected = limit === undefined ? referenceSince(store, cursor) : referenceSince(store, cursor, limit)
      assert.deepEqual(actual, expected, `cursor=${cursor} limit=${String(limit)}`)
    }
  }
})

test('the index tracks suppressed depth appends and deduped retries', () => {
  const store = memoryStore()
  const bus = new Bus(store, { maxDepth: 2, now: () => 1_000 })
  const root = bus.append({ ...base, dedupeKey: 'root' }).event
  const child = bus.append({ ...base, dedupeKey: 'child', causationId: root.id }).event
  const grand = bus.append({ ...base, dedupeKey: 'grand', causationId: child.id }).event
  const greatResult = bus.append({ ...base, dedupeKey: 'great', causationId: grand.id })
  assert.equal(greatResult.suppressed, 'depth')
  assert.deepEqual(bus.since(0), referenceSince(store, 0))
  assert.equal(bus.since(0).at(-1).suppressed, 'depth')

  // Appends after the index exists must update it, including the suppressed path.
  const root2 = bus.append({ ...base, dedupeKey: 'root2' }).event
  const child2 = bus.append({ ...base, dedupeKey: 'child2', causationId: root2.id }).event
  const grand2 = bus.append({ ...base, dedupeKey: 'grand2', causationId: child2.id }).event
  const great2Result = bus.append({ ...base, dedupeKey: 'great2', causationId: grand2.id })
  assert.equal(great2Result.suppressed, 'depth')
  const great2 = great2Result.event
  assert.equal(bus.append({ ...base, dedupeKey: 'root2' }).duplicate, true)
  assert.equal(bus.since(0).length, referenceSince(store, 0).length)
  for (const cursor of [0, root.seq, grand.seq, grand2.seq, great2.seq]) {
    assert.deepEqual(bus.since(cursor), referenceSince(store, cursor))
  }
  assert.equal(bus.hasAfter(great2.seq), false)
  assert.equal(bus.hasAfter(great2.seq - 1), true)
})

test('two Bus instances sharing a store see each other through version invalidation', () => {
  const raw = memoryStore()
  const store = countingStore(raw)
  const first = new Bus(store, { maxDepth: 3, now: () => 1, owner: 'first' })
  const second = new Bus(store, { maxDepth: 3, now: () => 2, owner: 'second' })

  first.append({ ...base, dedupeKey: 'a1' })
  assert.deepEqual(first.since(0).map(event => event.seq), [1])
  assert.equal(store.counts.log, 1)
  first.since(0)
  first.append({ ...base, dedupeKey: 'a2' })
  first.since(0)
  assert.equal(store.counts.log, 1, 'same-bus appends keep the warmed index')

  assert.deepEqual(second.since(0).map(event => event.seq), [1, 2])
  assert.equal(store.counts.log, 2, 'another Bus builds its own index once')
  second.since(0)
  assert.equal(store.counts.log, 2, 'warm reads do not rescan')

  const third = second.append({ ...base, dedupeKey: 'b1' }).event
  assert.equal(third.seq, 3)
  assert.deepEqual(first.since(0).map(event => event.seq), [1, 2, 3])
  assert.equal(store.counts.log, 3, 'a foreign append invalidates and rebuilds once')
  assert.deepEqual(referenceSince(raw, 0), first.since(0))
  assert.deepEqual(referenceSince(raw, 0), second.since(0))
  assert.equal(store.counts.log, 3)

  const fourth = first.append({ ...base, dedupeKey: 'a3' }).event
  assert.equal(fourth.seq, 4)
  assert.equal(second.hasAfter(3), true)
  assert.equal(store.counts.log, 4)
  assert.equal(second.hasAfter(4), false)
  assert.equal(store.counts.log, 4)
})

test('external log edits and deletions are detected even with an unchanged meta seq', () => {
  const raw = memoryStore()
  const store = countingStore(raw)
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const events = [1, 2, 3].map(index => bus.append({ ...base, dedupeKey: `k${index}` }).event)
  assert.deepEqual(bus.since(0).map(event => event.seq), [1, 2, 3])

  const original = raw.get('log', events[1].id)
  raw.put('log', events[1].id, { event: { ...original.event, payload: { n: 99 } } })
  assert.equal(bus.since(0)[1].payload.n, 99, 'an external edit is not masked by the cached copy')
  assert.deepEqual(bus.since(0).map(event => event.seq), [1, 2, 3], 'an edited payload keeps its sequence slot')

  raw.del('log', events[0].id)
  assert.deepEqual(bus.since(0).map(event => event.seq), [2, 3])
  assert.equal(bus.hasAfter(1), true)
  raw.del('log', events[2].id)
  assert.deepEqual(bus.since(1).map(event => event.seq), [2])

  const external = {
    id: eventIdOf(10),
    seq: 10,
    ts: 1,
    source: 'external',
    type: 'external.received',
    partition: 'p',
    depth: 0,
    payload: {},
  }
  raw.put('log', external.id, { event: external })
  raw.put('meta', 'seq', { value: 10 })
  assert.deepEqual(bus.since(0).map(event => event.seq), [2, 10])
})

test('the log index keeps key and seq metadata only, never event clones', () => {
  const store = memoryStore()
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const event = bus.append({ ...base, dedupeKey: 'meta-only', payload: { text: 'x'.repeat(500), list: [1, 2, 3] } }).event
  assert.deepEqual(bus.logIndexEntries(), [{ key: event.id, seq: event.seq }])
  assert.deepEqual(Object.keys(bus.logIndex.entries[0]).sort(), ['key', 'seq'])
  assert.equal(JSON.stringify(bus.logIndex).includes('xxxx'), false)
  assert.equal('event' in bus.logIndex.entries[0], false)
  assert.equal(bus.since(0)[0].payload.text.length, 500, 'since still returns the live payload copy')
})

test('logIndexEntries follows shared version invalidation and hands out copies', () => {
  const raw = memoryStore()
  const first = new Bus(raw, { maxDepth: 3, now: () => 1 })
  const second = new Bus(raw, { maxDepth: 3, now: () => 2 })
  first.append({ ...base, dedupeKey: 'i1' })
  first.append({ ...base, dedupeKey: 'i2' })
  const snapshot = first.logIndexEntries()
  assert.deepEqual(snapshot.map(entry => entry.seq), [1, 2])
  snapshot[0].seq = 999
  assert.deepEqual(first.logIndexEntries().map(entry => entry.seq), [1, 2])
  second.append({ ...base, dedupeKey: 'i3' })
  assert.deepEqual(first.logIndexEntries().map(entry => entry.seq), [1, 2, 3], 'a foreign append invalidates the index')
})

test('validatedLogIndexEntries rebuilds once when a live row vanishes without a version bump', () => {
  const raw = memoryStore()
  const store = countingStore(raw)
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const events = [1, 2, 3].map(index => bus.append({ ...base, dedupeKey: `valid-${index}` }).event)
  assert.deepEqual(bus.validatedLogIndexEntries().map(entry => entry.seq), [1, 2, 3])
  assert.equal(store.counts.log, 1)
  raw.del('log', events[1].id)
  assert.deepEqual(bus.validatedLogIndexEntries().map(entry => entry.seq), [1, 3])
  assert.equal(store.counts.log, 2, 'one initial build plus one stale rebuild')
  assert.deepEqual(bus.validatedLogIndexEntries().map(entry => entry.seq), [1, 3])
  assert.equal(store.counts.log, 2, 'the rebuilt index validates warm without rescanning')
})

test('validatedLogIndexEntries detects a live row whose sequence moved under the same key', () => {
  const raw = memoryStore()
  const bus = new Bus(raw, { maxDepth: 3, now: () => 1 })
  const events = [1, 2].map(index => bus.append({ ...base, dedupeKey: `moved-${index}` }).event)
  assert.deepEqual(bus.validatedLogIndexEntries().map(entry => entry.seq), [1, 2])
  const original = raw.get('log', events[1].id)
  raw.put('log', events[1].id, { event: { ...original.event, seq: 5 } })
  assert.deepEqual(bus.validatedLogIndexEntries().map(entry => ({ key: entry.key, seq: entry.seq })), [
    { key: events[0].id, seq: 1 },
    { key: events[1].id, seq: 5 },
  ])
})

test('since returns copies that cannot corrupt the cached index or the stored log', () => {
  const store = memoryStore()
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const event = bus.append({ ...base, dedupeKey: 'copy', payload: { n: 1, list: [1, { deep: true }] } }).event
  const first = bus.since(0)
  first[0].payload.n = 999
  first[0].payload.list[1].deep = false
  first[0].extra = 'mutated'
  assert.equal(store.get('log', event.id).event.payload.n, 1, 'the stored log is untouched')
  const second = bus.since(0)
  assert.deepEqual(second[0].payload, { n: 1, list: [1, { deep: true }] })
  assert.equal(second[0].extra, undefined)
  assert.notEqual(first[0], second[0])
})

test('a refused append leaves the warmed index usable', () => {
  const store = memoryStore()
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  bus.append({ ...base, dedupeKey: 'ok' })
  assert.deepEqual(bus.since(0).map(event => event.seq), [1])
  assert.equal(bus.append({ ...base, depth: 1 }).event, undefined)
  assert.deepEqual(bus.since(0).map(event => event.seq), [1])
  assert.equal(bus.append({ ...base, dedupeKey: 'ok2' }).event.seq, 2)
  assert.deepEqual(bus.since(0).map(event => event.seq), [1, 2])
  assert.deepEqual(bus.since(0), referenceSince(store, 0))
})

test('a 5000-event log is scanned once, not once per since or hasAfter', () => {
  const raw = memoryStore()
  const store = countingStore(raw)
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  for (let index = 1; index <= 5000; index += 1) {
    bus.append({ ...base, dedupeKey: `k-${index}`, payload: { n: index % 17 } })
  }
  assert.equal(store.counts.log, 0, 'append alone does not build the lazy index')
  assert.deepEqual(bus.since(0, 50).map(event => event.seq), Array.from({ length: 50 }, (_, index) => index + 1))
  assert.equal(store.counts.log, 1)
  for (let round = 0; round < 100; round += 1) {
    const cursor = round * 37
    assert.deepEqual(bus.since(cursor, 25), referenceSince(raw, cursor, 25))
    assert.equal(bus.hasAfter(cursor), referenceSince(raw, cursor, 1).length > 0)
  }
  assert.equal(store.counts.log, 1, 'no warm read rescanned the log')
  assert.equal(bus.hasAfter(5000), false)
  assert.equal(store.counts.log, 1)
})

test('repair lifts a lagging seq and drops dedupe rows without a log event', () => {
  const store = memoryStore()
  store.put('log', eventIdOf(5), { event: { id: eventIdOf(5), seq: 5, dedupeKey: 'kept', source: 'test', type: 'ping', partition: 'p' } })
  store.put('dedupe', 'kept', { seq: 5 })
  store.put('dedupe', 'orphan', { seq: 9 })
  store.put('meta', 'seq', { value: 1 })
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const report = bus.repair()
  assert.deepEqual(report, { seq: 5, removed: 1 })
  assert.equal(store.get('meta', 'seq').value, 5)
  assert.equal(store.get('dedupe', 'orphan'), undefined)
  assert.deepEqual(store.get('dedupe', 'kept'), { seq: 5 })
  assert.equal(bus.append({ ...base, dedupeKey: 'next' }).event.seq, 6)
})

test('a duplicate lookup ignores a dedupe row whose log event is missing', () => {
  const store = memoryStore()
  store.put('dedupe', 'orphan', { seq: 3 })
  const bus = new Bus(store, { maxDepth: 3, now: () => 1 })
  const result = bus.append({ ...base, dedupeKey: 'orphan' })
  assert.equal(result.duplicate, false)
  assert.equal(result.event.seq, 1)
  assert.equal(store.get('dedupe', 'orphan').seq, 1)
})
