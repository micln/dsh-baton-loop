/**
 * `baton_task_dispatch({ preset })` carries two meanings: a host agent preset id
 * (`standard`, `mini`) and a bot id (`dev`, `steward`). A bot supplies the prompt
 * and the tool policy; the session's tool surface still comes from a preset, so a
 * fresh dispatch by bot id opens the session on the default preset and binds the
 * bot to it. A name that is neither must be rejected before anything is written:
 * a wrong preset used to leave a session with no tools, no project attribution
 * and a dead letter that kept waking it.
 */
import assert from 'node:assert/strict'
import { createCommands } from '../../src/api/commands-api.js'
import { test, boot, callTool, MAIN, fakeAgent } from '../helpers/plugin-fixture.js'

test('a fresh dispatch by bot id keeps the default preset and binds the bot', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { tools, api, agents, restrictions } = await boot({
    agents: new Map([[MAIN, main]]),
    createHook: options => created.push(options),
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人', allow: ['bash'] }, main)

  const result = await callTool(tools, 'baton_task_dispatch', { prompt: '修这个 bug', mode: 'fresh', preset: 'dev' }, main)

  assert.equal(result.mode, 'fresh')
  assert.ok(result.sessionId.startsWith('session-wb-'))
  assert.equal(created.length, 1, 'the dispatched work opens exactly one session')
  assert.equal(created[0].sessionId, result.sessionId)
  // The bot id is not a preset: the session must open on the configured default.
  assert.equal(created[0].meta.agentPreset, 'standard')
  assert.equal(api.roleOf(result.sessionId), 'dev', 'the bot binding is persisted on the new session')
  const agent = agents.get(result.sessionId)
  assert.equal(agent.received.length, 1)
  assert.match(agent.received[0].content[0].text, /^你是开发机器人\n\n/, 'the bot prompt leads the wake message')
  assert.deepEqual(restrictions.at(-1), { allow: ['bash'] }, 'the bot tool policy is applied to the session')
  assert.equal(api.getTask(result.taskId).sessionId, result.sessionId)
})

test('an unknown preset is rejected before any session, task or event is written', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main]]),
    createHook: options => created.push(options),
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', allow: ['bash'] }, main)
  const store = api.getStore()
  const events = store.entries('log').length
  const tasks = store.entries('tasks').length

  await assert.rejects(
    callTool(tools, 'baton_task_dispatch', { prompt: 'x', mode: 'fresh', preset: 'no-such' }, main),
    error => {
      assert.match(error.message, /is neither a host agent preset nor a bot id/)
      assert.match(error.message, /Available presets: standard, mini/)
      assert.match(error.message, /bots: .*dev/)
      return true
    },
  )
  assert.equal(created.length, 0, 'no session is created')
  assert.equal(store.entries('log').length, events, 'no event is appended')
  assert.equal(store.entries('tasks').length, tasks, 'no task is written')
})

test('a host preset still opens the session on that preset, unbound', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { tools, api, agents } = await boot({
    agents: new Map([[MAIN, main]]),
    createHook: options => created.push(options),
  })

  const result = await callTool(tools, 'baton_task_dispatch', { prompt: 'look at the diff', mode: 'fresh', preset: 'mini' }, main)

  assert.equal(created.length, 1)
  assert.equal(created[0].meta.agentPreset, 'mini')
  assert.equal(api.roleOf(result.sessionId), null)
  const text = agents.get(result.sessionId).received[0].content[0].text
  assert.doesNotMatch(text, /你是开发机器人/)
})

test('a bot wins a name collision with a host preset, like an issue start does', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main]]),
    config: { wakePreset: 'mini' },
    createHook: options => created.push(options),
  })
  await callTool(tools, 'baton_bot_save', { id: 'standard', name: 'Standard bot', prompt: '按 standard 机器人做事' }, main)

  const result = await callTool(tools, 'baton_task_dispatch', { prompt: 'go', mode: 'fresh', preset: 'standard' }, main)

  // A preset would have opened the session on `standard`; the bot opens it on the
  // configured default instead and carries its own prompt.
  assert.equal(created[0].meta.agentPreset, 'mini')
  assert.equal(api.roleOf(result.sessionId), 'standard')
})

test('reuse ignores preset: no binding, no policy change on a session it did not open', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const { tools, api, restrictions } = await boot({ agents: new Map([[MAIN, main], ['session-target', target]]) })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人', allow: ['bash'] }, main)
  const before = restrictions.length

  const result = await callTool(tools, 'baton_task_dispatch', { prompt: 'continue', mode: 'reuse', sessionId: 'session-target', preset: 'dev' }, main)

  assert.equal(result.sessionId, 'session-target')
  assert.equal(api.roleOf('session-target'), null)
  assert.equal(restrictions.length, before, 'the existing session keeps its tool surface')
  assert.doesNotMatch(target.received[0].content[0].text, /你是开发机器人/)
})

test('an unreported preset roster skips validation instead of failing the dispatch', async () => {
  const events = []
  const emit = async input => {
    events.push(input)
    return { event: { id: 'event-1' } }
  }
  const commands = createCommands({
    runtime: { store: { flush: async () => true } },
    config: { cwd: '/tmp' },
    emit,
    commandKey: (type, id) => `c:${type}:${id}:1`,
    getRole: () => undefined,
    listRoles: () => [],
    // The host exposes no `agentPresets.list()` (headless, cropped).
    listPresets: async () => null,
    bindRole: () => { throw new Error('a dispatch without a bot must not bind a session') },
    resolveWorkspace: () => undefined,
    describeWorkspace: () => ({}),
    internal: () => ({ getIssue: () => undefined, emit, pumpNow: async () => {} }),
  })

  const result = await commands.dispatchTask({ prompt: 'x', mode: 'fresh', preset: 'no-such' })

  assert.equal(result.mode, 'fresh')
  assert.equal(events.length, 1, 'the dispatch keeps its old behaviour')
  assert.equal(events[0].payload.preset, 'no-such')
})
