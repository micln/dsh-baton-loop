/**
 * A bot's prompt opens a conversation once. Every later wake explains why it
 * happened and what to do next, but repeating a full role prompt on each wake
 * buries that and wastes the context window. The decision is made when the wake
 * intent is written and carried in the intent, so a crash replay still rebuilds
 * byte-identical content even if the session was rebound meanwhile.
 */
import assert from 'node:assert/strict'
import { test, boot, callTool, fakeAgent, memoryStorageDomain, MAIN } from '../helpers/plugin-fixture.js'

const RULE = { id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }

async function emitEvent(api, n) {
  return api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { n } })
}

test('a bound session hears its bot prompt on the first wake only', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE] },
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await emitEvent(api, 1)
  await api.pumpNow()
  await emitEvent(api, 2)
  await api.pumpNow()

  assert.equal(target.received.length, 2)
  assert.match(target.received[0].content[0].text, /^你是开发机器人\n\n\[wb:/, 'the first wake opens with the prompt')
  const second = target.received[1].content[0].text
  assert.doesNotMatch(second, /你是开发机器人/, 'the prompt is not repeated')
  assert.match(second, /^\[wb:e/, 'later wakes start with the event line')
  assert.match(second, /唤醒原因：/, 'the wake still says why it happened')
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target')?.value.role, 'dev')
})

test('rebinding a session to another bot injects the new prompt once', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE] },
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人' }, main)
  await callTool(tools, 'baton_bot_save', { id: 'ops', name: 'Ops', prompt: '运维机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await emitEvent(api, 1)
  await api.pumpNow()
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'ops' }, main)
  await emitEvent(api, 2)
  await api.pumpNow()
  await emitEvent(api, 3)
  await api.pumpNow()

  assert.equal(target.received.length, 3)
  assert.match(target.received[0].content[0].text, /^开发机器人\n\n/)
  assert.match(target.received[1].content[0].text, /^运维机器人\n\n/, 'the newly bound bot introduces itself')
  assert.doesNotMatch(target.received[1].content[0].text, /开发机器人/)
  assert.doesNotMatch(target.received[2].content[0].text, /机器人/, 'the new prompt is not repeated either')
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target')?.value.role, 'ops')
})

test('a fresh dispatch by bot id injects once and later reuse wakes stay short', async () => {
  const main = fakeAgent(MAIN)
  const { tools, api, agents } = await boot({ agents: new Map([[MAIN, main]]) })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人' }, main)

  const first = await callTool(tools, 'baton_task_dispatch', { prompt: '修这个 bug', mode: 'fresh', preset: 'dev' }, main)
  const session = agents.get(first.sessionId)
  assert.match(session.received[0].content[0].text, /^你是开发机器人\n\n/)

  await callTool(tools, 'baton_task_dispatch', { prompt: '继续', mode: 'reuse', sessionId: first.sessionId }, main)
  assert.equal(session.received.length, 2)
  assert.doesNotMatch(session.received[1].content[0].text, /你是开发机器人/, 'the new session is already introduced')
})

test('an unbound session and a bot without a prompt never gain a prompt', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE] },
  })
  await callTool(tools, 'baton_bot_save', { id: 'quiet', name: 'Quiet' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'quiet' }, main)

  await emitEvent(api, 1)
  await api.pumpNow()
  await emitEvent(api, 2)
  await api.pumpNow()

  assert.equal(target.received.length, 2)
  for (const message of target.received) assert.match(message.content[0].text, /^\[wb:e/)
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target'), undefined, 'an empty prompt leaves no marker')
})

test('a crash replay rebuilds the recorded prompt decision, not the current binding', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const queued = []
  const followup = target.followup.bind(target)
  target.inbox = { nextTurn: queued }
  target.followup = message => {
    queued.push(message)
    followup(message)
  }
  let flushes = 0
  const storage = memoryStorageDomain()
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    storage,
    config: { rulesSeed: [RULE], retryDelayMs: 10 },
    // The first delivery reaches the session but the flush fails: the intent
    // survives without a delivered mark, exactly like a crash after followup.
    sessionFlush: () => Promise.resolve((flushes += 1) > 1),
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人' }, main)
  await callTool(tools, 'baton_bot_save', { id: 'ops', name: 'Ops', prompt: '运维机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await emitEvent(api, 1)
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  assert.match(target.received[0].content[0].text, /^开发机器人\n\n/, 'the first attempt used the recorded bot')

  // Rebind before the retry: a fresh decision would prepend `运维机器人`, which is
  // not what is already queued. The retry must reuse the intent's decision.
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'ops' }, main)
  target.status = 'running'
  await new Promise(resolve => setTimeout(resolve, 40))
  await api.pumpNow()

  assert.equal(target.received.length, 1, 'the retry reconciles instead of delivering twice')
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target')?.value.role, 'dev', 'the bot that actually spoke is recorded')

  // The next wake is a new decision: the new binding introduces itself once.
  target.status = 'idle'
  await emitEvent(api, 2)
  await api.pumpNow()
  assert.equal(target.received.length, 2)
  assert.match(target.received[1].content[0].text, /^运维机器人\n\n/)
})

test('two wakes dispatched before the first wake settles prepend the prompt only once', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  // The first turn never finishes: settle stays pending for its full window, so
  // the second wake is built while the first wake has not marked itself delivered.
  target.whenIdle = () => new Promise(() => {})
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE], wakeFlushTimeoutMs: 20 },
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await Promise.all([emitEvent(api, 1), emitEvent(api, 2)])
  await api.pumpNow()

  assert.equal(target.received.length, 2)
  assert.match(target.received[0].content[0].text, /^你是开发机器人\n\n/, 'the first wake opens with the prompt')
  assert.doesNotMatch(target.received[1].content[0].text, /你是开发机器人/, 'the second wake must not repeat the prompt')
  assert.match(target.received[1].content[0].text, /^\[wb:e/, 'the second wake starts with its event line')
})

test('a replay rebuilds the prompt text frozen in the intent, not an edited prompt', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  let flushes = 0
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE], retryDelayMs: 10 },
    // First delivery reaches the session but the flush fails: the intent
    // survives without a delivered mark, exactly like a crash after followup.
    sessionFlush: () => Promise.resolve((flushes += 1) > 1),
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人旧版' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await emitEvent(api, 1)
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  assert.match(target.received[0].content[0].text, /^开发机器人旧版\n\n/)

  // The prompt is edited before the retry. The queued message still holds the
  // old text, so the retry must rebuild from the frozen intent text — not the
  // current prompt, which would trip the identity check and dead-letter the wake.
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人新版' }, main)
  target.status = 'running'
  await new Promise(resolve => setTimeout(resolve, 40))
  await api.pumpNow()

  assert.equal(target.received.length, 1, 'the retry reconciles instead of delivering twice')
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target')?.value.role, 'dev')
})
