import assert from 'node:assert/strict'
import { test, boot, MAIN, fakeAgent } from '../helpers/plugin-fixture.js'
import { DEFAULTS } from '../../src/host/plugin-config.js'

/**
 * A start that fails must not be retried on every pump and every heartbeat: the
 * fixture counts each create/rollback pair through `mountPreset`.
 */
async function failingRequirement(t, { fail = true, config = {} } = {}) {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const attempts = []
  const issueId = 'issue-start-retry'
  const { api } = await boot({
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    // Short cooldowns keep the test in milliseconds; the shape is the shipped one.
    config: { startCooldownMs: 30_000, startCooldownMaxMs: 300_000, startRetryLimit: 3, ...config },
    mountPreset: async (_ctx, preset) => {
      attempts.push({ preset, at: clock })
      if (fail) throw new Error(`Unknown agent preset: ${preset}`)
    },
  })
  const emit = (type, payload) => api.emit({
    source: 'workbench',
    type,
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, by: 'human', bySessionId: 'human', ...payload },
  })
  await emit('issue.created', { title: 'broken preset', body: '' })
  await emit('issue.assigned', { assignee: 'dev' })
  await api.pumpNow()
  return {
    api,
    issueId,
    attempts,
    row: () => api.listIssues({ limit: 10 }).find(issue => issue.id === issueId),
    startMeta: () => api.runtime.store.get('meta', `start:${issueId}`)?.value,
    setClock(value) { clock = value },
    advance(ms) { clock += ms },
    async allowSuccess() { fail = false },
    async pump() { await api.pumpNow() },
  }
}

test('a failed start costs one create per pump, then waits out its cooldown', async t => {
  const harness = await failingRequirement(t)
  const { api, attempts, row, startMeta } = harness

  // `pumpNow()` runs several passes and one trailing queue pump; the requirement
  // must still be attempted exactly once.
  assert.equal(attempts.length, 1, 'one create/rollback pair per pump')
  assert.equal(api.getIssue(harness.issueId).state, 'ready', 'a failed start leaves the requirement queued')
  assert.equal(startMeta().attempts, 1)
  assert.equal(startMeta().nextStartAt - startMeta().at, 30_000, 'first retry waits the base cooldown')

  // The row the panel reads carries the reason and the next attempt.
  const listed = row()
  assert.equal(listed.start.attempts, 1)
  assert.match(listed.start.error, /Unknown agent preset: dev/)
  assert.equal(listed.start.gaveUp, false)

  // Still inside the cooldown: the heartbeat must not create another session.
  harness.advance(10_000)
  await harness.pump()
  assert.equal(attempts.length, 1, 'the cooldown is respected across pumps')
})

test('each retry waits longer, and an exhausted budget blocks the requirement', async t => {
  const harness = await failingRequirement(t)
  const { api, attempts, startMeta } = harness

  harness.advance(31_000)
  await harness.pump()
  assert.equal(attempts.length, 2)
  assert.equal(startMeta().nextStartAt - startMeta().at, 60_000, 'the second wait doubles')

  harness.advance(61_000)
  await harness.pump()
  assert.equal(attempts.length, 3)

  const stopped = api.getIssue(harness.issueId)
  assert.equal(stopped.state, 'blocked', 'an exhausted start budget stops instead of looping')
  assert.match(stopped.blockedReason, /启动会话连续失败 3 次/)
  assert.match(stopped.blockedReason, /Unknown agent preset: dev/)
  const stop = api.runtime.store.entries('log')
    .flatMap(([, entry]) => (entry?.event ? [entry.event] : []))
    .find(event => event.type === 'issue.blocked')
  assert.ok(stop, 'the stop is an event, so the panel log shows why it stopped')
  assert.equal(stop.payload?.automated, true, 'an automatic stop wakes nobody')

  // Blocked is final: time passing must not create more sessions.
  harness.advance(600_000)
  await harness.pump()
  assert.equal(attempts.length, 3, 'an exhausted and blocked requirement is not retried')
})

test('a successful start clears the failure marker from the queue row', async t => {
  const harness = await failingRequirement(t)
  const { api, attempts, row, startMeta } = harness

  harness.advance(31_000)
  await harness.pump()
  assert.equal(attempts.length, 2)

  await harness.allowSuccess()
  harness.advance(61_000)
  await harness.pump()

  assert.equal(api.getIssue(harness.issueId).state, 'in_progress')
  assert.equal(startMeta(), undefined, 'the retry budget is dropped once a session exists')
  assert.equal(row().start, null, 'the panel stops showing the old failure')
})

test('unblocking an exhausted start budget gives the requirement a fresh budget', async t => {
  const harness = await failingRequirement(t)
  const { api, attempts } = harness

  harness.advance(31_000)
  await harness.pump()
  harness.advance(61_000)
  await harness.pump()
  assert.equal(api.getIssue(harness.issueId).state, 'blocked')
  assert.equal(attempts.length, 3)

  // A human fixed the preset (or believes they did): the fix deserves retries.
  await harness.allowSuccess()
  await api.unblockIssue(harness.issueId, 'preset fixed', 'human')
  harness.advance(1_000)
  await harness.pump()

  assert.equal(api.getIssue(harness.issueId).state, 'in_progress')
  assert.equal(harness.startMeta(), undefined)
})

test('the shipped defaults retry before giving up', async t => {
  // The defaults are what an unconfigured instance uses: an implementation that
  // gave up on the first failure would block on any transient host problem.
  assert.ok(DEFAULTS.startRetryLimit >= 2)
  assert.equal(DEFAULTS.startCooldownMs, 30_000)
  assert.ok(DEFAULTS.startCooldownMaxMs >= DEFAULTS.startCooldownMs)
  t.diagnostic(`start retry: limit ${DEFAULTS.startRetryLimit}, base ${DEFAULTS.startCooldownMs}ms, cap ${DEFAULTS.startCooldownMaxMs}ms`)
})
