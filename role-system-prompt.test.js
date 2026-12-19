/**
 * A bot's prompt is an agent-scoped system prompt section (not a prefix in the
 * wake message), so editing it applies to already bound sessions on their next
 * turn, rebinding replaces it, and compacting the conversation cannot drop it.
 * Hosts without the system prompt service keep the legacy first-wake prefix.
 */
import assert from 'node:assert/strict'
import { test, boot, callTool, fakeAgent, MAIN } from './plugin-fixture.js'

const RULE = { id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }
const SECTION = 'workbench:bot-role'

/**
 * Minimal stand-in for the host system prompt service: one private layer per
 * agent scope where a duplicate name throws, like the real host.
 */
function fakeSystemPrompts() {
  const layers = new Map()
  const disposed = []
  const service = {
    // The plugin must only ever register on an agent's own scope.
    section() { throw new Error('the bot prompt must be registered on the agent scope') },
    scoped(agent) {
      return {
        section(section) {
          let layer = layers.get(agent)
          if (layer === undefined) {
            layer = new Map()
            layers.set(agent, layer)
          }
          if (layer.has(section.name)) throw new Error(`prompt section "${section.name}" already registered in this scope`)
          layer.set(section.name, section)
          return () => {
            const active = layers.get(agent)
            if (active?.get(section.name) === section) {
              active.delete(section.name)
              disposed.push(section.name)
            }
          }
        },
      }
    },
  }
  return {
    service,
    disposed,
    sectionsOf: agent => [...(layers.get(agent)?.values() ?? [])].map(section => ({ ...section })),
  }
}

/** One pre-existing fake agent whose own ctx carries the scoped prompt service. */
function agentWithSystemPrompt(prompts, id) {
  const agent = fakeAgent(id)
  agent.ctx.systemPrompt = prompts.service.scoped(agent)
  return agent
}

test('binding a bot registers its prompt as an agent-scoped system prompt section', async () => {
  const prompts = fakeSystemPrompts()
  const main = fakeAgent(MAIN)
  const target = agentWithSystemPrompt(prompts, 'session-target')
  const { tools } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    systemPromptService: prompts.service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '  你是开发机器人  ' }, main)
  const bound = await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.notEqual(bound.applied, 'failed')
  const sections = prompts.sectionsOf(target)
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, SECTION)
  assert.equal(sections[0].order, 450)
  // The section is the bot's own prompt followed by the compact roster of the
  // other bots, so every bot knows who it can hand work to.
  assert.match(sections[0].text, /^你是开发机器人\n\n工作台里的其他机器人/)
  assert.match(sections[0].text, /- steward（大总管）：/)
  assert.match(sections[0].text, /- verifier（审查员）：/)
  assert.doesNotMatch(sections[0].text, /- dev（Dev）/, 'the roster lists the other bots, not the bot itself')
  assert.match(sections[0].text, /baton_bot_list/)
  assert.deepEqual(prompts.sectionsOf(main), [], 'another session keeps its own scope')
})

test('saving a new prompt replaces the section on already bound sessions without a wake', async () => {
  const prompts = fakeSystemPrompts()
  const main = fakeAgent(MAIN)
  const target = agentWithSystemPrompt(prompts, 'session-target')
  const { tools } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    systemPromptService: prompts.service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '旧版提示词' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.match(prompts.sectionsOf(target)[0].text, /^旧版提示词\n\n工作台里的其他机器人/)

  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '新版提示词' }, main)
  assert.match(prompts.sectionsOf(target)[0].text, /^新版提示词\n\n工作台里的其他机器人/)
  assert.ok(prompts.disposed.length >= 1, 'the old section was released before the replacement')
  assert.equal(prompts.sectionsOf(target).length, 1)

  // Saving a blank prompt drops the bot's own text but keeps the roster section.
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '   ' }, main)
  assert.equal(prompts.sectionsOf(target).length, 1)
  assert.match(prompts.sectionsOf(target)[0].text, /^工作台里的其他机器人/)
  assert.doesNotMatch(prompts.sectionsOf(target)[0].text, /新版提示词/)

  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '再次生效' }, main)
  assert.match(prompts.sectionsOf(target)[0].text, /^再次生效\n\n工作台里的其他机器人/)
})

test('unbinding the session or deleting the bot removes its prompt section', async () => {
  const prompts = fakeSystemPrompts()
  const main = fakeAgent(MAIN)
  const target = agentWithSystemPrompt(prompts, 'session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    systemPromptService: prompts.service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.equal(prompts.sectionsOf(target).length, 1)

  const unbound = await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: '' }, main)
  assert.equal(unbound.applied, 'unbound')
  assert.deepEqual(prompts.sectionsOf(target), [])

  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.equal(prompts.sectionsOf(target).length, 1)
  api.deleteRole('dev')
  assert.deepEqual(prompts.sectionsOf(target), [])
})

test('another bot\'s description refreshes the roster on the next policy apply', async () => {
  const prompts = fakeSystemPrompts()
  const main = fakeAgent(MAIN)
  const target = agentWithSystemPrompt(prompts, 'session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    systemPromptService: prompts.service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发', description: '写代码' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.match(prompts.sectionsOf(target)[0].text, /- verifier（审查员）：/)
  assert.doesNotMatch(prompts.sectionsOf(target)[0].text, /- dev（Dev）/)

  await callTool(tools, 'baton_bot_save', { id: 'qa', name: 'QA', prompt: '测试', description: '专门写测试' }, main)
  // dev's session is not bound to qa, so its section waits for the next apply
  // (every wake and queue start runs one).
  assert.doesNotMatch(prompts.sectionsOf(target)[0].text, /- qa（QA）/)
  assert.notEqual(api.applyRolePolicy('session-target'), 'failed')
  assert.match(prompts.sectionsOf(target)[0].text, /- qa（QA）：专门写测试/)

  // A new description for the bot itself refreshes its own bound sessions immediately.
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发', description: '只写后端' }, main)
  assert.match(prompts.sectionsOf(target)[0].text, /^开发\n\n/)
})

test('a host without systemPrompt keeps working and the first-wake prefix fallback is used', async () => {
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE] },
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人' }, main)
  const bound = await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.notEqual(bound.applied, 'failed')
  assert.equal(api.runtime.status.lastRoleError, undefined)

  await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { n: 1 } })
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  assert.match(target.received[0].content[0].text, /^你是开发机器人\n\n\[wb:/, 'old hosts still get the prompt as the first-wake prefix')
})

test('a host with agent-scoped system prompt keeps the prompt out of the wake message', async () => {
  const prompts = fakeSystemPrompts()
  const main = fakeAgent(MAIN)
  const target = agentWithSystemPrompt(prompts, 'session-target')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    config: { rulesSeed: [RULE] },
    systemPromptService: prompts.service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '你是开发机器人' }, main)
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)

  await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { n: 1 } })
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  const text = target.received[0].content[0].text
  assert.match(text, /^\[wb:/, 'the wake starts with its event line, not the bot prompt')
  assert.doesNotMatch(text, /你是开发机器人/, 'the prompt lives in the scoped system prompt, not the message')
  assert.match(prompts.sectionsOf(target)[0].text, /^你是开发机器人\n\n工作台里的其他机器人/)
  assert.equal(api.getStore().get('meta', 'rolePrompt_session-target'), undefined, 'the legacy prefix marker is not written')
})

test('a failing section registration or disposal is reported and fails the role policy', async () => {
  let failRegister = true
  let failDispose = false
  const prompts = fakeSystemPrompts()
  const service = {
    section: () => () => {},
    scoped(agent) {
      const scoped = prompts.service.scoped(agent)
      return {
        section(section) {
          if (failRegister) throw new Error('section register boom')
          const dispose = scoped.section(section)
          return () => {
            dispose()
            if (failDispose) throw new Error('section dispose boom')
          }
        },
      }
    },
  }
  const main = fakeAgent(MAIN)
  const target = fakeAgent('session-target')
  target.ctx.systemPrompt = service.scoped(target)
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-target', target]]),
    systemPromptService: service,
  })
  await callTool(tools, 'baton_bot_save', { id: 'dev', name: 'Dev', prompt: '开发机器人' }, main)
  await assert.rejects(
    () => callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main),
    /policy application failed/,
  )
  assert.match(api.runtime.status.lastRoleError, /section register boom/)

  failRegister = false
  await callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: 'dev' }, main)
  assert.equal(prompts.sectionsOf(target).length, 1)

  failDispose = true
  await assert.rejects(
    () => callTool(tools, 'baton_bot_bind', { sessionId: 'session-target', botId: '' }, main),
    /policy removal failed/,
  )
  assert.match(api.runtime.status.lastRoleError, /section dispose boom/)
  assert.equal(api.runtime.roleApplies.get('session-target')?.uncertain, true, 'a failed disposal stays fail-closed')
})
