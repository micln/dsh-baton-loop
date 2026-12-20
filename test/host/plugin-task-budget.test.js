import assert from 'node:assert/strict'
import { test, boot, fixture } from '../helpers/plugin-fixture.js'
import { DEFAULTS, normalizeConfig } from '../../src/host/plugin-config.js'

/**
 * P0 task budget: a queued subtask whose session keeps going idle is woken a
 * bounded number of times, then reported instead of rewaking for ever. The
 * requirement side already had a budget; a task is a smaller unit and used to
 * count only failed wakes, so a "successfully woken" stuck task looped forever.
 */

const events = api => api.getStore().entries('log').map(([, row]) => row.event)

/** Dispatch one task and drive the sweep with a movable clock. */
async function stalledTask(t, { maxTaskAttempts = 2, withIssue = false, reliveCooldownMs = 0 } = {}) {
  const plugin = await boot({
    createHook: () => {},
    config: { cwd: fixture().root, agentLoadDefault: 1, reliveCooldownMs, maxTaskAttempts },
  })
  const issue = withIssue
    ? await plugin.api.createIssue({ title: 'task under a requirement', body: '' })
    : undefined
  const result = await plugin.api.dispatchTask({
    issueId: issue?.id,
    prompt: 'do the work',
    mode: 'fresh',
    bySessionId: 'session-initiator',
  })
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  return {
    ...plugin,
    issue,
    result,
    meta: () => plugin.api.runtime.store.get('meta', `relive-task:${result.taskId}`)?.value,
    recoveries: () => events(plugin.api).filter(event => event.type === 'task.recovery'),
    async minute() {
      clock += 61_000
      await plugin.api.pumpNow()
    },
  }
}

test('normalizeConfig clamps the task budget to a usable range', () => {
  assert.equal(normalizeConfig({}).maxTaskAttempts, DEFAULTS.maxTaskAttempts)
  assert.equal(normalizeConfig({ maxTaskAttempts: 0 }).maxTaskAttempts, 1)
  assert.equal(normalizeConfig({ maxTaskAttempts: 99 }).maxTaskAttempts, 20)
  assert.equal(normalizeConfig({ maxTaskAttempts: 2.5 }).maxTaskAttempts, DEFAULTS.maxTaskAttempts)
  assert.equal(normalizeConfig({ maxTaskAttempts: 4 }).maxTaskAttempts, 4)
})

test('every scheduled recovery spends one attempt', async (t) => {
  const { api, result, meta, recoveries, minute } = await stalledTask(t, { maxTaskAttempts: 3 })
  await minute()
  assert.equal(meta().attempts, 1, 'a delivered recovery is one attempt')
  assert.equal(api.getTask(result.taskId).state, 'queued')
  await minute()
  assert.equal(meta().attempts, 2)
  assert.equal(recoveries().length, 2)
  assert.equal(api.getTask(result.taskId).state, 'queued', 'the budget is not spent yet')
})

test('an exhausted budget fails the task instead of waking it for ever', async (t) => {
  const { api, result, meta, recoveries, minute } = await stalledTask(t, { maxTaskAttempts: 2 })
  for (let sweep = 0; sweep < 4; sweep += 1) await minute()
  assert.equal(recoveries().length, 2, 'no recovery beyond the budget')
  assert.equal(meta().gaveUp, true)
  const task = api.getTask(result.taskId)
  assert.equal(task.state, 'failed', 'the task stops instead of sitting queued')
  assert.ok(events(api).some(event => event.type === 'task.failed'), 'the stop is reported on the bus')
  assert.match(api.runtime.status.lastTaskRecovery.error, /人工处理/)
})

test('a failed task blocks its requirement so the slot is not silently held', async (t) => {
  const { api, issue, result, minute } = await stalledTask(t, { maxTaskAttempts: 1, withIssue: true })
  assert.equal(api.getIssue(issue.id).state, 'in_progress')
  await minute()
  await minute()
  const blocked = api.getIssue(issue.id)
  assert.equal(blocked.state, 'blocked')
  assert.equal(blocked.resumeState, 'in_progress')
  assert.match(blocked.blockedReason, /子任务 .* 自动续跑已达 1 次/)
  assert.ok(blocked.blockedReason.includes(result.taskId))
})

test('a recorded stop that never reached the bus is sent again, and only once', async (t) => {
  const { api, result, minute } = await stalledTask(t, { maxTaskAttempts: 1 })
  // Simulate a crash between writing `gaveUp` and emitting the stop: the task is
  // still queued, and the next sweep must report it rather than stall.
  api.runtime.store.put('meta', `relive-task:${result.taskId}`, {
    value: { attempts: 1, at: Date.now() - 120_000, gaveUp: true },
  })
  await api.runtime.store.flush()
  await minute()
  assert.equal(api.getTask(result.taskId).state, 'failed')
  const failed = events(api).filter(event => event.type === 'task.failed')
  assert.equal(failed.length, 1)
  await minute()
  assert.equal(events(api).filter(event => event.type === 'task.failed').length, 1, 'a landed stop is not repeated')
})
