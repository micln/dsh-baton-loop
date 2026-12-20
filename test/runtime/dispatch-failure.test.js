/**
 * Dispatch failures that used to leave a task queued for ever:
 * - a fresh wake whose session cannot be opened (preset mount failure rolls it
 *   back) is reported as `task.failed` to its dispatcher and acked;
 * - an uncertain delivery still keeps the original retry path;
 * - a queued task whose original session no longer exists stops after the first
 *   sweep instead of spending `maxTaskAttempts`.
 */
import assert from 'node:assert/strict'
import { test, boot, fakeAgent, MAIN } from '../helpers/plugin-fixture.js'

const logEvents = api => api.runtime.store.entries('log').map(([, row]) => row.event)

test('a task whose fresh session cannot start fails, notifies the dispatcher and leaves nothing queued', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { api, agents } = await boot({
    agents: new Map([[MAIN, main]]),
    createHook: options => created.push(options),
    mountPreset: async () => { throw new Error('preset mount failed') },
  })

  const result = await api.dispatchTask({
    prompt: 'do the work',
    mode: 'fresh',
    preset: 'standard',
    bySessionId: MAIN,
  })

  const task = api.getTask(result.taskId)
  assert.equal(task.state, 'failed', 'the task must not stay queued')
  assert.match(task.summary, /preset mount failed/)
  assert.equal(created.length, 1, 'the session was attempted once')
  assert.deepEqual([...agents.keys()], [MAIN], 'the half-created session is rolled back')
  assert.equal(api.runtime.ownedAgents.size, 0)
  assert.equal(api.deadLetters().length, 0, 'no dead letter is left behind')

  const events = logEvents(api)
  const failed = events.filter(event => event.type === 'task.failed')
  assert.equal(failed.length, 1, 'one failure receipt')
  assert.equal(failed[0].payload.notify, true)
  assert.match(failed[0].payload.summary, /preset mount failed/)
  assert.equal(main.received.length, 1, 'the dispatcher is notified')
  assert.match(main.received[0].content[0].text, /preset mount failed/)
  const maxSeq = Math.max(...events.map(event => event.seq))
  assert.equal(api.runtime.bus.cursorOf('dispatch'), maxSeq, 'the dispatch event is acked')
  assert.match(api.runtime.status.lastError ?? '', /preset mount failed/)
})

test('a delivery-uncertain wake keeps retrying instead of failing the task', async () => {
  const main = fakeAgent(MAIN)
  let failResume = true
  const config = { retryDelayMs: 30 }
  const { api } = await boot({
    agents: new Map([[MAIN, main]]),
    resumable: new Set(['session-task']),
    resumeHook: () => {
      if (failResume) throw new Error('temporary resume failure')
    },
    config,
  })

  const result = await api.dispatchTask({
    prompt: 'do the work',
    mode: 'reuse',
    sessionId: 'session-task',
    bySessionId: MAIN,
  })
  const dispatched = logEvents(api).find(event => event.type === 'task.dispatched')
  assert.equal(api.getTask(result.taskId).state, 'queued', 'a failed start attempt keeps the task queued')
  assert.equal(api.runtime.store.get('dead', `dispatch-${dispatched.seq}`)?.attempts, 1)

  // Let the retry run; the replay cannot verify what the session recorded, which
  // is the uncertain case: the task must stay queued and the event unacked.
  failResume = false
  if (api.runtime.timer !== undefined) {
    clearTimeout(api.runtime.timer)
    api.runtime.timer = undefined
  }
  await api.pumpNow()
  assert.equal(api.getTask(result.taskId).state, 'queued')
  assert.equal(logEvents(api).filter(event => event.type === 'task.failed').length, 0)
  assert.equal(api.runtime.store.get('dead', `dispatch-${dispatched.seq}`)?.attempts, 2)
  assert.equal(api.runtime.bus.cursorOf('dispatch'), 0, 'the uncertain event stays unacked')
  assert.match(api.runtime.status.lastError ?? '', /delivery uncertain/)
})

test('a queued task whose original session is gone fails once for manual redispatch', async t => {
  const main = fakeAgent(MAIN)
  const { api, agents } = await boot({
    agents: new Map([[MAIN, main]]),
    config: { reliveCooldownMs: 0, maxTaskAttempts: 3 },
  })
  const issue = await api.createIssue({ title: 'stale task', body: '' })
  const result = await api.dispatchTask({ issueId: issue.id, prompt: 'stale work', mode: 'fresh', preset: 'standard' })
  const task = api.getTask(result.taskId)
  assert.equal(task.state, 'queued')
  assert.equal(api.getIssue(issue.id).state, 'in_progress')

  // The recorded session is neither live nor resumable any more.
  agents.delete(result.sessionId)
  api.runtime.ownedAgents.delete(result.sessionId)
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  clock += 61_000
  await api.pumpNow()

  const failed = api.getTask(result.taskId)
  assert.equal(failed.state, 'failed')
  assert.match(failed.summary, /原会话 .* 不存在，需人工重新派发/)
  const events = logEvents(api)
  assert.equal(events.filter(event => event.type === 'task.failed').length, 1)
  assert.equal(events.filter(event => event.type === 'task.recovery').length, 0, 'no recovery attempt is spent')
  const mark = api.runtime.store.get('meta', `relive-task:${result.taskId}`)?.value
  assert.equal(mark.attempts ?? 0, 0, 'the retry budget is untouched')
  assert.equal(mark.gaveUp, true)
  assert.equal(mark.missingSession, true)
  assert.equal(api.runtime.status.lastTaskRecovery.action, 'stopped')
  const blocked = api.getIssue(issue.id)
  assert.equal(blocked.state, 'blocked')
  assert.match(blocked.blockedReason, /原会话不存在，需人工重新派发/)

  clock += 61_000
  await api.pumpNow()
  assert.equal(logEvents(api).filter(event => event.type === 'task.failed').length, 1, 'a repeated sweep reports nothing new')
  assert.equal(logEvents(api).filter(event => event.type === 'issue.blocked').length, 1)
})
