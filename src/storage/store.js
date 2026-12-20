/**
 * Local storage domain for the event queue and runtime bookkeeping.
 * Cross-process exclusion requires the separate explicit domain owner lock.
 *
 * Verified facts this file relies on (storage port in docs/contributing/ARCHITECTURE.md §2):
 * a domain name must match `^[a-z][a-z0-9_]*$`, `layout: 'per-record'` is the
 * only sane layout for an append-only log, and `open()` persists across host
 * restarts.
 *
 * @module dsh-workbench/store
 */

import { createHash } from 'node:crypto'

/** Table names; kept in one place because every reader indexes by them. */
export const TABLES = Object.freeze({
  log: 'log',
  dedupe: 'dedupe',
  cursors: 'cursors',
  claims: 'claims',
  dead: 'dead',
  decisions: 'decisions',
  issues: 'issues',
  tasks: 'tasks',
  rules: 'rules',
  meta: 'meta',
})

/** Records are validated by the modules that write them; the domain stays opaque. */
const OPAQUE = Object.freeze({ parse: value => value })

/** Domain declaration for the bus and its projections. */
export const WORKBENCH_DOMAIN = Object.freeze({
  name: 'baton',
  version: 1,
  layout: 'per-record',
  tables: Object.freeze({
    log: { valueSchema: OPAQUE },
    dedupe: { valueSchema: OPAQUE },
    cursors: { valueSchema: OPAQUE },
    claims: { valueSchema: OPAQUE },
    dead: { valueSchema: OPAQUE },
    decisions: { valueSchema: OPAQUE },
    issues: { valueSchema: OPAQUE },
    tasks: { valueSchema: OPAQUE },
    rules: { valueSchema: OPAQUE },
    meta: { valueSchema: OPAQUE },
  }),
})

/**
 * Open the domain and wrap it in the small synchronous port the bus expects.
 * The host table API is already synchronous reads plus async writes; the bus
 * treats writes as fire-and-forget via {@link Store.flush}, which awaits the
 * pending write queue; flush does not promise filesystem fsync durability.
 * @param storageDomain - the host `storageDomain` service.
 * @returns store handle with a bus port and a write barrier.
 */
export async function openStore(storageDomain) {
  const domain = await storageDomain.open(WORKBENCH_DOMAIN)
  try {
    const tables = new Map()
    for (const name of Object.values(TABLES)) tables.set(name, domain.table(name))
    return new Store(tables, domain)
  } catch (error) {
    await domain.close()
    throw error
  }
}

/** Keys the host per-record store accepts verbatim. */
const PATH_SAFE = /^[a-zA-Z0-9_-]+$/

/**
 * Make a logical key acceptable to the host per-record store, which rejects
 * anything outside `[a-zA-Z0-9_-]` (a colon-joined key fails the whole flush).
 * Readable prefix plus a content hash keeps it lossless and deterministic, so a
 * read after a restart maps to the same record.
 * @param key - logical key, e.g. a dedupe key or `budget:issue-x`.
 * @returns path-safe key.
 */
export function toPathKey(key) {
  const text = String(key)
  if (PATH_SAFE.test(text)) return text
  const digest = createHash('sha1').update(text).digest('hex').slice(0, 12)
  const readable = text.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48)
  return `${readable}-${digest}`
}

/** Copy a value into its lossless JSON representation before queueing a write. */
export function normalizeJsonValue(value) {
  const ancestors = new Set()
  const invalid = () => { throw new TypeError('value is not losslessly representable as JSON') }
  function copy(input) {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input
    if (typeof input === 'number') return Number.isFinite(input) && !Object.is(input, -0) ? input : invalid()
    if (typeof input !== 'object') return invalid()
    const array = Array.isArray(input)
    const prototype = Object.getPrototypeOf(input)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return invalid()
    if (ancestors.has(input)) return invalid()
    ancestors.add(input)
    try {
      const descriptors = Object.getOwnPropertyDescriptors(input)
      if (Object.getOwnPropertySymbols(input).length) return invalid()
      const result = array ? [] : {}
      if (array) {
        const keys = Object.keys(descriptors).filter(key => key !== 'length')
        if (keys.length !== input.length) return invalid()
        for (let i = 0; i < input.length; i++) {
          const descriptor = descriptors[String(i)]
          if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) return invalid()
          result.push(copy(descriptor.value))
        }
      } else {
        for (const [key, descriptor] of Object.entries(descriptors)) {
          if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) return invalid()
          if (descriptor.value !== undefined) Object.defineProperty(result, key, { value: copy(descriptor.value), enumerable: true, writable: true, configurable: true })
        }
      }
      return result
    } finally { ancestors.delete(input) }
  }
  return copy(value)
}

/** Tombstone marking a key deleted in the write-behind shadow. */
const DELETED = Symbol('deleted')

/**
 * Synchronous reads over the domain tables plus a bounded write queue.
 *
 * The host table writes are async while the bus reads cursors, claims and
 * dedupe marks synchronously. A write-behind shadow keeps both halves
 * consistent inside one process: a read never sees a value older than the
 * last write queued by this process. Flush is not a power-loss guarantee.
 */
export class Store {
  /** @param tables - table name to host table handle. */
  constructor(tables, domain) {
    this.tables = tables
    this.domain = domain
    this.pending = Promise.resolve()
    this.lastWriteError = undefined
    // Failed writes stay here, keyed by table and stored key, until a retry
    // succeeds or a newer write to the same record supersedes them. `fresh`
    // marks failures no flush has reported yet.
    this.failedWrites = new Map()
    // Latest queued write sequence per record; an older op whose sequence is
    // no longer current was superseded and must never record a failure or retry.
    this.writeSeq = 0
    this.latestWrites = new Map()
    this.shadow = new Map()
    // Project snapshots are in-memory views, never persisted to the local domain.
    this.projectSnapshots = new Map()
  }

  setProjectSnapshot(table, records) {
    this.projectSnapshots.set(table, records)
  }

  /** Host table handle; throws on an unknown name so typos fail loudly. */
  table(name) {
    const table = this.tables.get(name)
    if (table === undefined) throw new Error(`unknown workbench table: ${name}`)
    return table
  }

  /** Per-table shadow map, created on first write. */
  shadowOf(name) {
    let map = this.shadow.get(name)
    if (map === undefined) {
      map = new Map()
      this.shadow.set(name, map)
    }
    return map
  }

  /** Read one record: shadow first, then the durable medium. */
  get(table, key) {
    if (this.projectSnapshots.has(table)) {
      const project = this.projectSnapshots.get(table).get(key)
      if (project !== undefined || table !== 'tasks') return project
    }
    const local = this.shadowOf(table).get(toPathKey(key))
    const value = local !== undefined ? (local === DELETED ? undefined : local) : this.table(table).get(toPathKey(key))
    if (this.projectSnapshots.has(table) && table === 'tasks' && value?.localOnly !== true) return undefined
    return value === undefined ? undefined : normalizeJsonValue(value)
  }

  /**
   * Read one live record without copying or normalizing its value. Validation
   * paths use this to check existence/identity; callers must not mutate it.
   */
  peek(table, key) {
    if (this.projectSnapshots.has(table)) {
      const project = this.projectSnapshots.get(table).get(key)
      if (project !== undefined || table !== 'tasks') return project
    }
    const stored = toPathKey(key)
    const local = this.shadowOf(table).get(stored)
    const value = local !== undefined ? (local === DELETED ? undefined : local) : this.table(table).get(stored)
    if (this.projectSnapshots.has(table) && table === 'tasks' && value?.localOnly !== true) return undefined
    return value
  }

  /** Iterate one table's records as `[key, value]` pairs, shadow applied. */
  entries(table) {
    if (this.projectSnapshots.has(table) && table !== 'tasks') return [...this.projectSnapshots.get(table).entries()]
    const merged = new Map(this.table(table).entries())
    for (const [key, value] of this.shadowOf(table)) {
      if (value === DELETED) merged.delete(key)
      else merged.set(key, value)
    }
    if (this.projectSnapshots.has(table)) {
      for (const [key, value] of merged) if (value?.localOnly !== true) merged.delete(key)
      for (const [key, value] of this.projectSnapshots.get(table)) merged.set(key, value)
    }
    return [...merged.entries()].map(([key, value]) => [key, normalizeJsonValue(value)])
  }

  /** List one table's keys, shadow applied. */
  keys(table) {
    return this.entries(table).map(([key]) => key)
  }

  /** Slot used to keep at most one pending failed write per record. */
  failedSlot(table, stored) {
    return `${table}\u0000${stored}`
  }

  /**
   * A newer write to the same record replaces any older failed attempt and
   * takes the record's next sequence number.
   */
  supersedeRecord(table, stored) {
    const slot = this.failedSlot(table, stored)
    this.failedWrites.delete(slot)
    const seq = ++this.writeSeq
    this.latestWrites.set(slot, seq)
    return { slot, seq }
  }

  /** Whether this queued write is still the newest one for its record. */
  isCurrentWrite(op) {
    return this.latestWrites.get(op.slot) === op.seq
  }

  /** Execute one queued write operation against its host table. */
  async executeWrite(op) {
    if (op.kind === 'put') await this.table(op.table).put(op.stored, op.value)
    else await this.table(op.table).delete(op.stored)
  }

  /**
   * A write current for its record has hit the durable table: drop the shadow
   * copy and its generation so successful writes do not accumulate in memory.
   * A newer queued write still owns the shadow and its own generation.
   */
  confirmWrite(op) {
    if (!this.isCurrentWrite(op)) return
    this.shadowOf(op.table).delete(op.stored)
    this.latestWrites.delete(op.slot)
  }

  /** Remember a failed write until a later flush retries or a write supersedes it. */
  recordFailure(op, error) {
    // A newer write queued while this one was in flight owns the record now;
    // its own outcome decides durability, so the stale failure is ignored.
    if (!this.isCurrentWrite(op)) return
    this.failedWrites.set(op.slot, { ...op, error, fresh: true })
    this.lastWriteError = error
  }

  /** Queue one write; the shadow makes it readable immediately. */
  put(table, key, value) {
    if (this.closePromise !== undefined) throw new Error('workbench store is closing')
    const stored = toPathKey(key)
    const normalized = normalizeJsonValue(value)
    this.shadowOf(table).set(stored, normalized)
    const { slot, seq } = this.supersedeRecord(table, stored)
    const op = { kind: 'put', table, stored, value: normalized, slot, seq }
    this.pending = this.pending
      .then(async () => {
        try { await this.executeWrite(op); this.confirmWrite(op) } catch (error) { this.recordFailure(op, error) }
      })
    return this.pending
  }

  /** Queue one delete with the same failure policy as {@link put}. */
  del(table, key) {
    if (this.closePromise !== undefined) throw new Error('workbench store is closing')
    const stored = toPathKey(key)
    this.shadowOf(table).set(stored, DELETED)
    const { slot, seq } = this.supersedeRecord(table, stored)
    const op = { kind: 'del', table, stored, slot, seq }
    this.pending = this.pending
      .then(async () => {
        try { await this.executeWrite(op); this.confirmWrite(op) } catch (error) { this.recordFailure(op, error) }
      })
    return this.pending
  }

  /** Read-modify-write with the shadow kept in step. */
  update(table, key, fn) {
    const next = fn(this.get(table, key))
    this.put(table, key, next)
    return next
  }

  /** Flush queued writes before releasing the host's domain reservation. */
  close() {
    if (this.closePromise === undefined) {
      this.closePromise = (async () => {
        const flushed = await this.flush()
        await this.domain.close()
        if (!flushed) throw new Error(`workbench storage flush failed: ${this.lastWriteError}`)
      })()
    }
    return this.closePromise
  }

  /**
   * Await the writes queued when flush was called and settle their failures.
   *
   * Failure lifecycle:
   * - A flush that sees a write fail reports it once: it returns false and
   *   leaves the error in `lastWriteError` for the caller to read after await.
   * - A later flush retries those failed writes. Retried writes that succeed
   *   are forgotten and the flush returns true with `lastWriteError` cleared;
   *   a retry that still fails keeps them pending and the flush returns false.
   * - A newer put/del for the same record supersedes its failed attempt (the
   *   newer write is the recovery), so an old value is never replayed over it.
   * - Writes queued after a flush call run after that flush (they belong to a
   *   later flush), so a flush's result only covers writes queued before it.
   */
  flush() {
    const run = this.pending.then(() => this.settleWrites())
    // Keep the queue alive regardless of the outcome of this flush.
    this.pending = run.then(() => undefined, () => undefined)
    return run
  }

  /** The flush critical section; runs serialized with every queued write. */
  async settleWrites() {
    for (const [slot, entry] of [...this.failedWrites]) {
      if (!this.isCurrentWrite(entry)) this.failedWrites.delete(slot)
    }
    const fresh = [...this.failedWrites.values()].filter(entry => entry.fresh)
    if (fresh.length > 0) {
      for (const entry of fresh) entry.fresh = false
      this.lastWriteError = fresh[fresh.length - 1].error
      return false
    }
    const retries = [...this.failedWrites.entries()]
    if (retries.length === 0) {
      this.lastWriteError = undefined
      return true
    }
    let failure
    for (const [slot, entry] of retries) {
      // A put/del queued while the retry was awaiting supersedes this attempt.
      if (this.failedWrites.get(slot) !== entry || !this.isCurrentWrite(entry)) continue
      try {
        await this.executeWrite(entry)
        if (this.failedWrites.get(slot) === entry && this.isCurrentWrite(entry)) {
          this.failedWrites.delete(slot)
          this.confirmWrite(entry)
        }
      } catch (error) {
        // The stale attempt may also have failed after a newer write was queued;
        // ignore it so it neither reports an error nor schedules another retry.
        if (this.failedWrites.get(slot) !== entry || !this.isCurrentWrite(entry)) continue
        entry.error = error
        this.lastWriteError = error
        failure = error
      }
    }
    if (failure !== undefined) return false
    if (this.failedWrites.size > 0) {
      this.lastWriteError = [...this.failedWrites.values()].at(-1).error
      return false
    }
    this.lastWriteError = undefined
    return true
  }
}

/** Serialize async critical sections (one bus pump at a time). */
export class Mutex {
  /** @param task - async function run exclusively. @returns its result. */
  run(task) {
    const next = this.tail.then(task, task)
    // Keep the chain alive regardless of the outcome of this task.
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  constructor() {
    this.tail = Promise.resolve()
  }
}
