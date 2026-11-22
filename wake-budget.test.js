import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent } from './plugin-fixture.js'

/** Pretend the requirement has been untouched for ten minutes. */
function ageIssue(id) {
  const file = join(fixture().root, '.baton/issues', `${id}.json`)
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.record.updatedAt = Date.now() - 10 * 60 * 1000
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

const budgetKey = id => `budget:${id}`

test('a spent wake budget blocks the requirement instead of emitting recoveries', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'stuck', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(plugin.api.getIssue(issue.id).state, 'in_progress')

  // The dispatcher drops every wake once this reaches `perIssueWakeBudget` (20).
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  await plugin.api.runtime.store.flush()
  ageIssue(issue.id)

  await plugin.api.pumpNow()

  const current = plugin.api.getIssue(issue.id)
  assert.equal(current.state, 'blocked', 'the slot is released with a visible reason')
  assert.match(current.blockedReason, /唤醒预算/)
  const recoveries = plugin.api.runtime.bus.since(0, 1000).filter(event => event.type === 'issue.recovery')
  assert.equal(recoveries.length, 0, 'no recovery is emitted once the dispatcher would drop it')
  assert.match(plugin.api.status().lastRelive.error, /唤醒预算/)
})

test('unblocking a requirement resets its wake budget', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'blocked then retried', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  await plugin.api.emit({
    source: 'workbench',
    type: 'issue.blocked',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: { issueId: issue.id, reason: 'waiting on a human', by: 'human' },
  })
  await plugin.api.pumpNow()
  assert.equal(plugin.api.getIssue(issue.id).state, 'blocked')
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  await plugin.api.runtime.store.flush()

  await plugin.api.unblockIssue(issue.id, 'try again', 'human')

  assert.equal(plugin.api.getIssue(issue.id).state, 'in_progress')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 0, 'a human retry gets a fresh budget')
})

test('a wake caused by a human does not spend the budget', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'human wakes', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const before = plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value ?? 0
  assert.ok(before >= 1, 'the automatic start of work is counted')

  await plugin.api.addComment({ issueId: issue.id, body: 'keep going', by: 'human', actor: 'human' })

  const after = plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value ?? 0
  assert.equal(after, before, 'a comment from a human must not be throttled by the budget')
})
