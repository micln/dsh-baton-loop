/**
 * Event bus kernel: envelope normalization, dedupe, sequence allocation,
 * claim/lease, cursor advance, dead letter.
 *
 * Zero host imports on purpose: every rule here is unit-testable with
 * `node --test` and a plain in-memory store. Host coupling lives in index.js.
 *
 * @module dsh-workbench/bus
 */

/** Payloads at or below this size are stored inline on the envelope. */
export const MAX_PAYLOAD_INLINE = 16 * 1024

/** Event types with a meaning the kernel knows about (v1, closed set). */
export const EVENT_TYPES = Object.freeze([
  'external.received',
  'issue.created',
  'issue.commented',
  'issue.state_changed',
  'task.dispatched',
  'task.completed',
  'task.failed',
  'agent.idle',
  'wake.decided',
  'wake.suppressed',
])

/** Subjects the kernel validates: what an event is *about*. */
const SUBJECT_KINDS = Object.freeze(['issue', 'task', 'session', 'external'])

/** Total attempts one (event, subscription) pair gets before the dead letter. */
export const MAX_ATTEMPTS = 3

/** Stable, sortable event id; the sequence number detached from the envelope. */
export function eventIdOf(seq) {
  return `e${String(seq).padStart(12, '0')}`
}

/** Inverse of {@link eventIdOf}; throws on anything that is not one. */
export function seqOfEventId(id) {
  if (typeof id !== 'string' || !/^e\d{12}$/.test(id)) throw new Error(`invalid event id: ${id}`)
  return Number(id.slice(1))
}

/**
 * Dedupe key for a producer that has no idempotency key of its own.
 * Deliberately structural (JSON with sorted keys) so the same body, sent
 * twice, collapses.
 * @param source - producer channel.
 * @param type - event type.
 * @param payload - event payload.
 * @returns deterministic dedupe key.
 */
export function fallbackDedupeKey(source, type, payload) {
  return `h:${source}:${type}:${hashString(stableStringify(payload))}`
}

/** Deterministic JSON: object keys sorted, no whitespace. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

/** FNV-1a 32-bit, hex. Only used to keep dedupe keys short and stable. */
export function hashString(text) {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Identity of the inbox message a wake will append. Stable across restarts. */
export function deriveWakeMessageId(eventSeq, targetKey) {
  return `wb-${hashString(`${eventSeq}|${targetKey}`)}`
}

/** Everything a wake needs to decide *whether* it may run, derived per event. */
export function wakeTargetKey(decision) {
  if (decision.mode === 'fresh') return `fresh:${decision.preset ?? 'default'}`
  return `reuse:${decision.sessionId}`
}

/**
 * Validate and normalize one producer-supplied event.
 * Returns errors rather than throwing so the ingress can answer a webhook
 * with a 400 instead of a 500.
 * @param input - raw producer input.
 * @param options - bus-owned fields (seq, timestamp).
 * @returns normalized envelope plus a list of problems (empty on success).
 */
export function normalizeEvent(input, { seq, now }) {
  const errors = []
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { errors: ['event must be an object'], event: undefined }
  }
  const type = input.type
  if (typeof type !== 'string' || type.trim() === '') errors.push('type must be a non-empty string')
  if (typeof input.source !== 'string' || input.source.trim() === '') errors.push('source must be a non-empty string')
  if (typeof input.partition !== 'string' || input.partition.trim() === '') {
    errors.push('partition must be a non-empty string (ordering and catch-up are per partition)')
  }
  const subject = input.subject
  if (subject !== undefined) {
    if (typeof subject !== 'object' || subject === null || Array.isArray(subject)) {
      errors.push('subject must be an object when present')
    } else {
      if (!SUBJECT_KINDS.includes(subject.kind)) errors.push(`subject.kind must be one of ${SUBJECT_KINDS.join(', ')}`)
      if (typeof subject.id !== 'string' || subject.id === '') errors.push('subject.id must be a non-empty string')
    }
  }
  if (input.depth !== undefined) errors.push('depth is owned by the bus, not by producers')
  if (input.seq !== undefined || input.id !== undefined) errors.push('id and seq are owned by the bus')

  let payload = {}
  if (input.payload !== undefined) {
    if (input.payload === null || typeof input.payload !== 'object') errors.push('payload must be an object when present')
    else payload = input.payload
  }
  const inline = JSON.stringify(payload).length <= MAX_PAYLOAD_INLINE
  if (!inline && input.payloadRef === undefined) {
    // Oversize payload without a spill reference would be silently truncated;
    // refusing is the only honest option.
    errors.push(`payload exceeds ${MAX_PAYLOAD_INLINE} characters; store it and pass payloadRef instead`)
  }
  if (errors.length > 0) return { errors, event: undefined }

  const dedupeKey = typeof input.dedupeKey === 'string' && input.dedupeKey.trim() !== ''
    ? input.dedupeKey
    : fallbackDedupeKey(input.source, type, payload)

  return {
    errors: [],
    event: {
      id: eventIdOf(seq),
      seq,
      ts: now,
      source: input.source,
      type,
      dedupeKey,
      partition: input.partition,
      subject: subject === undefined ? undefined : { kind: subject.kind, id: subject.id },
      correlationId: input.correlationId,
      causationId: input.causationId,
      depth: 0,
      payload: inline ? payload : {},
      payloadRef: inline ? undefined : input.payloadRef,
    },
  }
}

/**
 * Depth of a child event given its parent, and whether the cascade cap stops it.
 * @param parentDepth - depth recorded on the causing event.
 * @param maxDepth - configured cap.
 * @returns child depth and the suppression verdict.
 */
export function cascadeDepth(parentDepth, maxDepth) {
  const depth = Number.isInteger(parentDepth) ? parentDepth + 1 : 1
  return { depth, suppressed: depth > maxDepth }
}

/** First index whose event seq is greater than `cursor`. */
function firstAfter(entries, cursor) {
  let low = 0
  let high = entries.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (entries[mid].seq > cursor) high = mid
    else low = mid + 1
  }
  return low
}

/**
 * In-memory bus over a synchronous-ish store port. The store port is the only
 * dependency; index.js adapts the host storage domain to it, tests pass a Map.
 *
 * Store port contract:
 *   get(table, key) -> value | undefined
 *   put(table, key, value) -> void
 *   del(table, key) -> void
 *   keys(table) -> string[]
 *   entries(table) -> [key, value][]
 *   update(table, key, fn) -> value
 */
export class Bus {
  /** @param store - store port. @param config - bus limits and clock. */
  constructor(store, config) {
    this.store = store
    this.maxDepth = config.maxDepth
    this.now = config.now ?? (() => Date.now())
    this.owner = config.owner ?? 'workbench'
    // Lazily built seq-ordered view of the log, tagged with the meta seq it
    // reflects so another Bus writing through the same store invalidates it.
    this.logIndex = undefined
  }

  /** Allocate the next global sequence number. */
  nextSeq() {
    const current = this.store.get('meta', 'seq')
    const next = (current === undefined ? 0 : current.value) + 1
    this.store.put('meta', 'seq', { value: next })
    return next
  }

  /**
   * Repair bookkeeping after a crash between the separate table writes of an
   * append (the storage port has no transaction):
   * - a durable `meta/seq` behind the highest stored event would hand out an
   *   event id that already exists and overwrite the log;
   * - a dedupe row whose log event never landed would turn every retry into
   *   `duplicate: true` with no event.
   * Missing log rows are dropped from dedupe so a producer can retry cleanly.
   * A sequence saved ahead of the log is harmless (only creates a gap).
   */
  repair() {
    let highest = 0
    for (const [, row] of this.store.entries('log')) {
      const seq = row?.event?.seq
      if (Number.isSafeInteger(seq) && seq > highest) highest = seq
    }
    const stored = this.store.get('meta', 'seq')?.value
    const current = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0
    if (current < highest) this.store.put('meta', 'seq', { value: highest })
    let removed = 0
    for (const [key, row] of this.store.entries('dedupe')) {
      const seq = row?.seq
      const event = Number.isSafeInteger(seq) ? this.store.get('log', eventIdOf(seq))?.event : undefined
      if (event === undefined) {
        this.store.del('dedupe', key)
        removed += 1
      }
    }
    if (current < highest || removed > 0) this.logIndex = undefined
    return { seq: Math.max(current, highest), removed }
  }

  /**
   * Append one event. Idempotent by `dedupeKey`: the same key returns the
   * event already stored, with `duplicate: true`.
   * @param input - producer event.
   * @returns stored event plus dedupe and cascade verdicts.
   */
  append(input) {
    const dedupeProbe = typeof input?.dedupeKey === 'string' && input.dedupeKey !== ''
      ? input.dedupeKey
      : fallbackDedupeKey(input?.source, input?.type, input?.payload ?? {})
    const seen = this.store.get('dedupe', dedupeProbe)
    if (seen !== undefined) {
      const stored = this.store.get('log', eventIdOf(seen.seq))
      if (stored?.event !== undefined && stored.event.dedupeKey === dedupeProbe) {
        return { event: stored.event, duplicate: true, errors: [] }
      }
      // A dedupe row without its event is a leftover from a partial write.
      // Let the producer append again instead of swallowing the event.
      this.store.del('dedupe', dedupeProbe)
    }

    const previousVersion = this.store.get('meta', 'seq')?.value ?? 0
    let seq = this.nextSeq()
    const { errors, event } = normalizeEvent(input, { seq, now: this.now() })
    if (event === undefined) {
      // Roll the sequence back so refused events leave no hole behind.
      this.store.put('meta', 'seq', { value: seq - 1 })
      seq = undefined
      return { event: undefined, duplicate: false, errors }
    }

    if (event.causationId !== undefined) {
      const parent = this.store.get('log', event.causationId)
      if (parent !== undefined) {
        const cascade = cascadeDepth(parent.event.depth, this.maxDepth)
        event.depth = cascade.depth
        if (cascade.suppressed) {
          const storedEvent = { ...event, suppressed: 'depth' }
          this.store.put('dedupe', event.dedupeKey, { seq: event.seq })
          this.store.put('log', event.id, { event: storedEvent })
          this.indexAppend(event.id, storedEvent, previousVersion, event.seq)
          return { event, duplicate: false, errors: [], suppressed: 'depth' }
        }
      }
    }

    this.store.put('log', event.id, { event })
    this.store.put('dedupe', event.dedupeKey, { seq: event.seq })
    this.indexAppend(event.id, event, previousVersion, event.seq)
    return { event, duplicate: false, errors: [] }
  }

  /** Keep an already-built index in step with a successful append on this Bus. */
  indexAppend(key, event, previousVersion, nextVersion) {
    const index = this.logIndex
    if (index === undefined) return
    if (index.version !== previousVersion) {
      // Another Bus appended since this index was built; rebuild on next read.
      this.logIndex = undefined
      return
    }
    const entry = { key, seq: event.seq }
    const entries = index.entries
    let position = entries.length
    while (position > 0 && entries[position - 1].seq > event.seq) position -= 1
    entries.splice(position, 0, entry)
    index.version = nextVersion
  }

  /** Rebuild the seq-ordered index from the log table. */
  rebuildLogIndex(version) {
    const entries = []
    for (const [key, row] of this.store.entries('log')) {
      const event = row?.event
      if (event === undefined || event === null) continue
      entries.push({ key, seq: event.seq })
    }
    entries.sort((left, right) => left.seq - right.seq)
    const index = { version, entries }
    this.logIndex = index
    return index
  }

  /** Current index, rebuilt whenever the shared log version moved under us. */
  orderedLogIndex() {
    const version = this.store.get('meta', 'seq')?.value ?? 0
    const index = this.logIndex
    if (index !== undefined && index.version === version) return index
    return this.rebuildLogIndex(version)
  }

  /** Live stored event for an indexed entry, or undefined when the row vanished or moved. */
  liveEvent(entry) {
    const live = this.store.get('log', entry.key)?.event
    if (live === undefined || live === null) return undefined
    if (live.seq !== entry.seq || live.id !== entry.key) return undefined
    return live
  }

  /** Check that a cached entry still matches the live row (external edit/delete guard). */
  entryIsCurrent(entry) {
    return this.liveEvent(entry) !== undefined
  }

  /** Live row for metadata validation; use the store's non-copying peek when available. */
  validationEvent(key) {
    const row = typeof this.store.peek === 'function' ? this.store.peek('log', key) : this.store.get('log', key)
    return row?.event
  }

  /**
   * Seq-ordered log metadata (record key + sequence), oldest first.
   * Payloads are not cached: callers read live rows on demand.
   */
  logIndexEntries() {
    return this.orderedLogIndex().entries.map(entry => ({ key: entry.key, seq: entry.seq }))
  }

  /**
   * Seq-ordered log metadata checked against the live rows. A row deleted or
   * moved without a meta/seq bump invalidates the index and rebuilds it once;
   * if validation still fails, fall back to the store's log table view.
   */
  validatedLogIndexEntries() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entries = this.orderedLogIndex().entries
      let stale = false
      for (const entry of entries) {
        const live = this.validationEvent(entry.key)
        if (live === undefined || live === null || live.seq !== entry.seq || live.id !== entry.key) {
          stale = true
          break
        }
      }
      if (!stale) return entries.map(entry => ({ key: entry.key, seq: entry.seq }))
      this.logIndex = undefined
    }
    const entries = []
    for (const [key, row] of this.store.entries('log')) {
      const event = row?.event
      if (event === undefined || event === null) continue
      entries.push({ key, seq: event.seq })
    }
    entries.sort((left, right) => left.seq - right.seq)
    return entries
  }

  /** Events with a sequence number above `cursor`, oldest first. */
  since(cursor, limit = 100) {
    const cap = Number(limit)
    if (cap === 0 || Number.isNaN(cap)) return []
    const wanted = cap < 0 || cap === Infinity ? Infinity : Math.max(0, Math.floor(cap))
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entries = this.orderedLogIndex().entries
      const start = firstAfter(entries, cursor)
      const picked = []
      let stale = false
      for (let index = start; index < entries.length && picked.length < wanted; index += 1) {
        const live = this.liveEvent(entries[index])
        if (live === undefined) {
          stale = true
          break
        }
        picked.push(live)
      }
      if (!stale) return picked.map(event => structuredClone(event)).slice(0, limit)
      this.logIndex = undefined
    }
    return this.sinceUnindexed(cursor, limit)
  }

  /** Last-resort direct scan, used only if the index keeps failing validation. */
  sinceUnindexed(cursor, limit) {
    const out = []
    for (const [, row] of this.store.entries('log')) {
      const event = row?.event
      if (event !== undefined && event !== null && event.seq > cursor) out.push(structuredClone(event))
    }
    out.sort((left, right) => left.seq - right.seq)
    return out.slice(0, limit)
  }

  /** Whether at least one event above `cursor` exists, without copying a page. */
  hasAfter(cursor) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const entries = this.orderedLogIndex().entries
      const start = firstAfter(entries, cursor)
      if (start >= entries.length) return false
      if (this.entryIsCurrent(entries[start])) return true
      this.logIndex = undefined
    }
    for (const [, row] of this.store.entries('log')) {
      const event = row?.event
      if (event !== undefined && event !== null && event.seq > cursor) return true
    }
    return false
  }

  /** Current cursor of one subscription (0 when it never ran). */
  cursorOf(subscriptionId) {
    const row = this.store.get('cursors', subscriptionId)
    return row === undefined ? 0 : row.seq
  }

  /**
   * Claim one (subscription, event) pair under a lease.
   * A live claim owned by somebody else refuses; an expired one is taken over.
   * @returns true when the caller owns the work.
   */
  claim(subscriptionId, seq, ttlMs = 60_000) {
    const key = `${subscriptionId}-${seq}`
    const existing = this.store.get('claims', key)
    if (existing !== undefined && existing.until > this.now() && existing.owner !== this.owner) return false
    this.store.put('claims', key, { owner: this.owner, until: this.now() + ttlMs })
    return true
  }

  /**
   * Advance a subscription cursor and drop the claim it just finished.
   *
   * Completions may arrive out of order once several wakes run concurrently.
   * The cursor only moves through a contiguous run, so a later event can never
   * skip an earlier one; leftover completions live in memory and are replayed
   * after a restart (the wake intent makes that replay idempotent).
   */
  ack(subscriptionId, seq) {
    const key = `${subscriptionId}-${seq}`
    this.store.del('claims', key)
    // A retry counter below MAX_ATTEMPTS is stale once the pair succeeds or is
    // abandoned. A row at MAX_ATTEMPTS is a real dead letter and must survive
    // fail() advancing the cursor through ack().
    const row = this.store.get('dead', key)
    if (row !== undefined && row.attempts < MAX_ATTEMPTS) this.store.del('dead', key)
    const cursor = this.cursorOf(subscriptionId)
    if (seq <= cursor) return
    if (this.completed === undefined) this.completed = new Map()
    let done = this.completed.get(subscriptionId)
    if (done === undefined) {
      done = new Set()
      this.completed.set(subscriptionId, done)
    }
    done.add(seq)
    let next = cursor
    while (done.has(next + 1)) {
      next += 1
      done.delete(next)
    }
    if (next > cursor) this.store.put('cursors', subscriptionId, { seq: next })
    if (done.size === 0) this.completed.delete(subscriptionId)
  }

  /** Whether one pair is already reflected in the cursor or a pending ack. */
  isCompleted(subscriptionId, seq) {
    if (seq <= this.cursorOf(subscriptionId)) return true
    return this.completed?.get(subscriptionId)?.has(seq) === true
  }

  /** Record one failed attempt; the third one moves the pair to the dead letter. */
  fail(subscriptionId, seq, message) {
    const key = `${subscriptionId}-${seq}`
    const current = this.store.get('dead', key)
    const attempts = (current === undefined ? 0 : current.attempts) + 1
    const row = { attempts, lastError: String(message).slice(0, 500), at: this.now() }
    if (attempts >= MAX_ATTEMPTS) {
      this.store.put('dead', key, row)
      this.ack(subscriptionId, seq)
      return { attempts, dead: true }
    }
    this.store.put('dead', key, row)
    this.store.del('claims', key)
    return { attempts, dead: false }
  }

  /** Dead letters, oldest first. */
  deadLetters() {
    return this.store.entries('dead')
      .filter(([, row]) => row.attempts >= MAX_ATTEMPTS)
      .map(([key, row]) => ({ key, ...row }))
  }

  /**
   * Put one dead-lettered subscription/event pair back in front of the pump by
   * rewinding that subscription's cursor to the event's predecessor. Events
   * after it may be replayed too (the bus has no per-event replay channel yet);
   * wake intents keep already-delivered wakes from running twice.
   */
  retryDeadLetter(key) {
    const row = typeof key === 'string' ? this.store.get('dead', key) : undefined
    if (row === undefined || row.attempts < MAX_ATTEMPTS) return { retried: false }
    const match = /^(.+)-(\d+)$/.exec(key)
    const seq = Number(match?.[2])
    if (!match || !Number.isSafeInteger(seq) || seq < 1) throw new Error(`invalid dead letter key: ${key}`)
    const subscriptionId = match[1]
    this.store.del('dead', key)
    this.store.del('claims', key)
    this.completed?.delete(subscriptionId)
    if (seq - 1 < this.cursorOf(subscriptionId)) this.store.put('cursors', subscriptionId, { seq: seq - 1 })
    return { retried: true, subscriptionId, seq }
  }
}
