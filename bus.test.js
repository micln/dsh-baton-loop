import assert from 'node:assert/strict'
import test from 'node:test'
import { Bus, eventIdOf, seqOfEventId, normalizeEvent, fallbackDedupeKey, cascadeDepth, deriveWakeMessageId, MAX_ATTEMPTS } from './bus.js'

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

test('reviving a dead letter rewinds its cursor so the event is offered again', () => {
  const bus = newBus()
  const first = bus.append({ ...base, dedupeKey: 'a' }).event
  const second = bus.append({ ...base, dedupeKey: 'b' }).event
  bus.fail('dispatch', first.seq, 'x')
  bus.fail('dispatch', first.seq, 'x')
  bus.fail('dispatch', first.seq, 'x')
  bus.ack('dispatch', second.seq)
  const [letter] = bus.deadLetters()
  bus.reviveDeadLetter(letter.key)
  assert.equal(bus.deadLetters().length, 0)
  assert.ok(bus.cursorOf('dispatch') < first.seq + 1)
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
