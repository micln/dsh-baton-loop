import assert from 'node:assert/strict'
import { test, boot, fixture } from '../helpers/plugin-fixture.js'

/** Offer a second provider/model so the bot model string resolves without the real llm. */
function withModelCatalog(plugin) {
  const get = plugin.ctx.get
  plugin.ctx.get = name => name === 'llm'
    ? {
        listProviders: () => [{ id: 'test' }, { id: 'alt' }],
        listModels: async id => id === 'alt' ? [{ id: 'other-1' }] : [{ id: 'test-1' }],
      }
    : get(name)
}

test('a worker session started for a bot uses that bot model', async () => {
  const created = []
  const plugin = await boot({
    createHook: options => created.push(options),
    config: { cwd: fixture().root, agentLoadDefault: 1 },
  })
  withModelCatalog(plugin)
  plugin.api.saveRole({ id: 'coder', name: 'Coder', prompt: 'work', model: 'other-1', load: 1 })
  const issue = await plugin.api.createIssue({ title: 'worker model', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'coder', by: 'human' })
  await plugin.api.pumpNow()
  const lead = plugin.api.getIssue(issue.id).leadSessionId
  assert.ok(lead)
  assert.equal(created.length, 1)
  assert.deepEqual(
    { provider: created[0].agentOptions.provider, model: created[0].agentOptions.model },
    { provider: 'alt', model: 'other-1' },
  )
  assert.deepEqual(
    plugin.api.runtime.store.get('meta', `sessionModel_${lead}`)?.value,
    { provider: 'alt', model: 'other-1' },
    'the resolved model is pinned for later resumes',
  )
})

test('a bot model the host does not offer blocks the start instead of using the default silently', async () => {
  const created = []
  const plugin = await boot({
    createHook: options => created.push(options),
    config: { cwd: fixture().root, agentLoadDefault: 1, startRetryLimit: 1 },
  })
  withModelCatalog(plugin)
  plugin.api.saveRole({ id: 'coder', name: 'Coder', prompt: 'work', model: 'missing-model', load: 1 })
  const issue = await plugin.api.createIssue({ title: 'bad model', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'coder', by: 'human' })
  await plugin.api.pumpNow()
  const current = plugin.api.getIssue(issue.id)
  assert.equal(created.length, 0, 'no session was opened on the wrong model')
  assert.equal(current.state, 'blocked')
  assert.match(current.blockedReason, /bot model missing-model is not offered by any provider/)
})
