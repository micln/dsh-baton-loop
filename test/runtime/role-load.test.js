import assert from 'node:assert/strict'
import { test, boot, callTool, fixture, fakeAgent, memoryStorageDomain } from '../helpers/plugin-fixture.js'

test('a new bot without a load takes the settings default', async () => {
  const five = await boot({ config: { cwd: fixture().root, agentLoadDefault: 5 } })
  const alpha = await five.api.saveRole({ id: 'alpha', name: 'alpha' })
  assert.equal(alpha.load, 5)

  // The default is read through config at save time (not frozen at boot), so a
  // settings change applies to bots saved afterwards; a saved bot keeps its own.
  assert.equal(five.api.listRoles().find(role => role.id === 'alpha').load, 5)
})

test('an explicit load wins; 0 means the default', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 4 } })
  assert.equal(plugin.api.saveRole({ id: 'one', load: 1 }).load, 1)
  assert.equal(plugin.api.saveRole({ id: 'zero', load: 0 }).load, 4, '0 keeps the default')
})

test('a later boot sees its own default', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 2 } })
  assert.equal(plugin.api.saveRole({ id: 'beta', name: 'beta' }).load, 2)
})

test('the saved bot load, not the settings default, bounds the queue', async () => {
  const created = []
  const plugin = await boot({
    createHook: options => created.push(options.sessionId),
    config: { cwd: fixture().root, agentLoadDefault: 1 },
  })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)

  const bot = await callTool(plugin.tools, 'baton_bot_save', { id: 'builder', name: 'builder', load: 3 }, author)
  assert.equal(bot.load, 3)

  for (const title of ['a', 'b', 'c']) {
    const issue = await callTool(plugin.tools, 'baton_issue_create', { title }, author)
    await plugin.api.assignIssue({ issueId: issue.issueId, assignee: 'builder', by: 'human' })
    await plugin.api.pumpNow()
    assert.equal(plugin.api.getIssue(issue.issueId).state, 'in_progress')
  }
  assert.equal(created.length, 3, 'the bot load of 3, not the settings default of 1, decides')
})


test('plugin reload releases and reapplies role policies on live bound sessions', async () => {
  const storage = memoryStorageDomain()
  const restrictions = []
  const released = []
  const agent = fakeAgent('live', filter => {
    restrictions.push(filter)
    return () => released.push(filter)
  })
  const agents = new Map([['live', agent]])
  const first = await boot({ storage, agents, config: { cwd: fixture().root } })
  first.api.saveRole({ id: 'dev', name: 'Dev', prompt: 'x', allow: ['bash'] })
  first.api.bindRole('live', 'dev')
  assert.equal(restrictions.length, 1)
  await first.dispose()
  assert.equal(first.api.runtime.roleApplies.size, 0)
  assert.equal(released.length, 1, 'the old policy disposer ran on unload')

  const second = await boot({ storage, agents, config: { cwd: fixture().root } })
  assert.equal(second.api.roleOf('live'), 'dev')
  assert.equal(restrictions.length, 2, 'boot re-applies the persisted binding to the live session')
})
