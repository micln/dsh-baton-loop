import assert from 'node:assert/strict'
import { test, boot, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

const FLUSH_MS = 150

/** Boot with never-idle target sessions and record the wake concurrency they observe. */
async function concurrentRun(maxConcurrentWakes, ids) {
  const agents = new Map()
  const seen = []
  const starts = new Map()
  let runtime
  for (const id of ids) {
    const agent = fakeAgent(id, undefined, { neverIdle: true })
    const followup = agent.followup.bind(agent)
    agent.followup = message => {
      followup(message)
      agent.receivedAt = Date.now()
    }
    agent.whenIdle = () => {
      seen.push(runtime.activeWakes)
      starts.set(id, Date.now())
      return new Promise(() => {})
    }
    agents.set(id, agent)
  }
  const plugin = await boot({
    agents,
    neverIdle: true,
    config: {
      cwd: fixture().root,
      agentLoadDefault: ids.length,
      wakeFlushTimeoutMs: FLUSH_MS,
      maxConcurrentWakes,
    },
  })
  runtime = plugin.api.runtime
  const events = []
  const start = Date.now()
  for (const id of ids) {
    const result = await plugin.api.emit({
      source: 'test',
      type: 'external.received',
      partition: `partition:${id}`,
      payload: { bySessionId: 'test-runner', wake: { mode: 'reuse', sessionId: id }, summary: id },
    })
    events.push(result.event)
  }
  await plugin.api.pumpNow()
  const elapsed = Date.now() - start
  const wakeRows = runtime.store.entries('meta')
    .filter(([key]) => key.startsWith('wake-'))
    .map(([, row]) => row.value)
  return {
    plugin,
    elapsed,
    seen,
    maxActive: Math.max(0, ...seen),
    agents,
    events,
    wakeRows,
    starts,
  }
}

test('maxConcurrentWakes lets two wake settles overlap; 1 keeps them serial', async () => {
  const parallel = await concurrentRun(3, ['a', 'b'])
  assert.equal(parallel.maxActive, 2, 'both wakes hold a slot while their settle waits run')
  assert.equal(parallel.agents.get('a').received.length, 1)
  assert.equal(parallel.agents.get('b').received.length, 1)
  assert.equal(parallel.wakeRows.length, 2)
  assert.ok(parallel.wakeRows.every(row => row.delivered === true), 'pumpNow returns only after both wakes are flushed as delivered')
  const parallelDelivered = new Map(parallel.wakeRows.map(row => [row.sessionId, row]))
  const parallelDurations = ['a', 'b'].map(id => parallelDelivered.get(id).at - parallel.starts.get(id))
  const parallelSum = parallelDurations.reduce((sum, value) => sum + value, 0)
  const parallelSpan = Math.max(...parallel.wakeRows.map(row => row.at)) - Math.min(...parallel.starts.values())
  assert.ok(parallelSpan < parallelSum * 0.9, `two overlapping wakes finish well under the sum of both settle waits (span ${parallelSpan}ms, waits ${parallelDurations.join('+')}ms)`)
  for (const id of ['a', 'b']) assert.ok(parallel.starts.get(id) < Math.min(...parallel.wakeRows.map(row => row.at)), 'both settle waits start before either wake is delivered')
  const maxSeq = Math.max(...parallel.events.map(event => event.seq))
  assert.equal(parallel.plugin.api.runtime.bus.cursorOf('dispatch'), maxSeq)
  assert.equal(parallel.plugin.api.runtime.bus.cursorOf('projection'), maxSeq)
  assert.equal(parallel.plugin.api.runtime.activeWakes, 0)
  assert.equal(parallel.plugin.api.deadLetters().length, 0)
  await parallel.plugin.dispose()

  const serial = await concurrentRun(1, ['a', 'b'])
  assert.equal(serial.maxActive, 1, 'with one slot the second wake waits for the first to settle')
  assert.equal(serial.agents.get('a').received.length, 1)
  assert.equal(serial.agents.get('b').received.length, 1)
  const serialDelivered = new Map(serial.wakeRows.map(row => [row.sessionId, row]))
  const serialDurations = ['a', 'b'].map(id => serialDelivered.get(id).at - serial.starts.get(id))
  const serialSum = serialDurations.reduce((sum, value) => sum + value, 0)
  const serialSpan = Math.max(...serial.wakeRows.map(row => row.at)) - Math.min(...serial.starts.values())
  assert.ok(serialSpan >= serialSum * 0.9, 'serial wakes pay both settle waits back to back')
  assert.ok(serial.starts.get('b') >= serialDelivered.get('a').at, 'the second settle wait starts only after the first wake is delivered')
  const serialMax = Math.max(...serial.events.map(event => event.seq))
  assert.equal(serial.plugin.api.runtime.bus.cursorOf('dispatch'), serialMax)
  assert.equal(serial.plugin.api.runtime.bus.cursorOf('projection'), serialMax)
  assert.equal(serial.plugin.api.runtime.activeWakes, 0)
  assert.ok(serial.wakeRows.every(row => row.delivered === true))
})

test('three wakeable events with a window of two overlap but never exceed it', async () => {
  const run = await concurrentRun(2, ['a', 'b', 'c'])
  assert.equal(run.maxActive, 2, 'the third event waits for a released slot instead of overrunning the window')
  for (const id of ['a', 'b', 'c']) {
    const agent = run.agents.get(id)
    assert.equal(agent.received.length, 1, `${id} receives exactly one wake`)
    assert.match(agent.received[0].content[0].text, /external\.received/)
  }
  assert.equal(run.wakeRows.length, 3)
  assert.ok(run.wakeRows.every(row => row.delivered === true), 'every wake is delivered before pumpNow returns')
  assert.equal(new Set(run.agents.get('a').received.map(message => message.id)).size, 1)
  const maxSeq = Math.max(...run.events.map(event => event.seq))
  const { api } = run.plugin
  const runtime = api.runtime
  assert.equal(runtime.bus.cursorOf('dispatch'), maxSeq, 'the dispatch cursor covers every concurrent event')
  assert.equal(runtime.bus.cursorOf('projection'), maxSeq)
  assert.equal(runtime.activeWakes, 0)
  assert.equal(api.deadLetters().length, 0)
  const decisions = api.listDecisions({ includeSuppressed: true })
  assert.equal(decisions.length, 3, 'one decision row per event, no duplicates')
  assert.ok(decisions.every(row => row.suppressed === undefined))
})

test('a failed wake releases its slot and does not spend budget', async () => {
  const failing = fakeAgent('failing', undefined, { neverIdle: true })
  failing.followup = () => { throw new Error('injected followup failure') }
  const plugin = await boot({
    agents: new Map([['failing', failing]]),
    config: { cwd: fixture().root, agentLoadDefault: 1, wakeFlushTimeoutMs: FLUSH_MS, maxConcurrentWakes: 2, retryDelayMs: 600 },
  })
  const issue = await plugin.api.createIssue({ title: 'failing wake', body: '' })
  const before = plugin.api.runtime.store.get('meta', `budget:${issue.id}`)?.value ?? 0
  const cursorBefore = plugin.api.runtime.bus.cursorOf('dispatch')
  const event = await plugin.api.emit({
    source: 'test',
    type: 'issue.commented',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: {
      issueId: issue.id,
      comment: { id: 'c-fail', actor: 'session-other', body: 'try' },
      bySessionId: 'session-other',
      wake: { mode: 'reuse', sessionId: 'failing' },
    },
  })
  await plugin.api.pumpNow()
  assert.equal(plugin.api.runtime.activeWakes, 0, 'the failed wake frees its concurrency slot')
  assert.equal(plugin.api.runtime.store.get('meta', `budget:${issue.id}`)?.value ?? 0, before, 'a wake that never delivered does not spend the budget')
  assert.equal(plugin.api.runtime.store.get('dead', `dispatch-${event.event.seq}`)?.attempts, 1)
  assert.equal(plugin.api.runtime.bus.cursorOf('dispatch'), cursorBefore, 'the failed event stays unacked')
  assert.notEqual(plugin.api.runtime.timer, undefined, 'the pump waits for retryDelayMs instead of spinning')
  assert.equal(failing.received.length, 0)
})

test('dispose cancels a pump waiting for a slot even when an active settle flush never returns', async () => {
  const stuck = fakeAgent('stuck', undefined, { neverIdle: true })
  const plugin = await boot({
    agents: new Map([['stuck', stuck]]),
    config: { cwd: fixture().root, agentLoadDefault: 1, wakeFlushTimeoutMs: 10, maxConcurrentWakes: 1 },
    sessionFlush: () => new Promise(() => {}),
  })
  const send = n => plugin.api.emit({
    source: 'test',
    type: 'external.received',
    partition: 'partition:dispose',
    dedupeKey: `dispose-${n}`,
    payload: { bySessionId: 'test-runner', wake: { mode: 'reuse', sessionId: 'stuck' } },
  })
  const first = await send(1)
  const second = await send(2)
  assert.ok(first.event.seq < second.event.seq)
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    const decision = plugin.api.runtime.store.get('decisions', `dispatch-${second.event.seq}`)?.decision
    if (decision?.suppressed === 'concurrency') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(plugin.api.runtime.store.get('decisions', `dispatch-${second.event.seq}`)?.decision?.suppressed, 'concurrency', 'the pump is waiting for the one occupied wake slot')
  assert.equal(plugin.api.runtime.activeWakes, 1, 'the active wake is stuck in its settle flush')
  // Let the pump finish its decision flush and enter waitForSlot before stopping.
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.notEqual(plugin.api.runtime.pumpPromise, undefined, 'the pump is still in flight while it waits for a slot')

  let timer
  const outcome = await Promise.race([
    plugin.dispose().then(() => 'disposed'),
    new Promise(resolve => { timer = setTimeout(() => resolve('hung'), 1000) }),
  ])
  clearTimeout(timer)
  assert.equal(outcome, 'disposed', 'teardown must not hang on a waiting pump or a stuck settle flush')
  assert.equal(plugin.api.runtime.pumpPromise, undefined)
})
