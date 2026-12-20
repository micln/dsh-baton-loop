import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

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

test('a spent budget does not silence a human comment or rejection', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'human still heard', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const leadId = plugin.api.getIssue(issue.id).leadSessionId
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  assert.equal(await plugin.api.runtime.store.flush(), true)

  const lead = plugin.agents.get(leadId)
  const beforeComment = lead.received.length
  await plugin.api.addComment({ issueId: issue.id, body: 'keep going', by: 'human', actor: 'human' })
  assert.equal(lead.received.length, beforeComment + 1, 'a human comment reaches the follower even at the budget cap')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20, 'a human wake does not spend the budget')

  const submitted = await callTool(plugin.tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, lead)
  assert.equal(submitted.state, 'awaiting_acceptance')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20)

  await plugin.api.reviewIssue({ issueId: issue.id, verdict: 'reject', by: 'human', note: 'redo' })
  const resumed = plugin.agents.get(leadId)
  assert.ok(resumed, 'the rejection resumes the follower')
  assert.equal(plugin.api.getIssue(issue.id).state, 'in_progress')
  assert.equal(resumed.received.length, 1, 'a human rejection reaches the follower even at the budget cap')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20, 'a human rejection does not spend the budget')
  const rows = plugin.api.listDecisions({ includeSuppressed: true })
  const rejected = rows.find(row => row.type === 'issue.reviewed')
  const commented = rows.find(row => row.type === 'issue.commented')
  assert.equal(rejected?.suppressed, undefined)
  assert.equal(commented?.suppressed, undefined)
})

test('a spent budget still blocks agent wakes and external producers', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'agents stay throttled', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const leadId = plugin.api.getIssue(issue.id).leadSessionId
  const lead = plugin.agents.get(leadId)
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  assert.equal(await plugin.api.runtime.store.flush(), true)
  const before = lead.received.length

  await plugin.api.addComment({ issueId: issue.id, body: 'agent note', actor: 'session-other', bySessionId: 'session-other' })
  assert.equal(lead.received.length, before, 'an agent comment is still suppressed by the budget')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20)

  await plugin.api.reviewIssue({ issueId: issue.id, verdict: 'reject', by: 'session-other', bySessionId: 'session-other' })
  assert.equal(lead.received.length, before, 'an agent rejection is still suppressed by the budget')
  assert.equal(plugin.api.getIssue(issue.id).state, 'in_progress')

  await plugin.api.emit({
    source: 'github',
    type: 'issue.commented',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: {
      issueId: issue.id,
      comment: { id: 'c-external', actor: 'external:github', body: 'external note' },
      by: 'human',
      bySessionId: 'external:github',
    },
  })
  await plugin.api.pumpNow({ promote: false })
  assert.equal(lead.received.length, before, 'an external producer cannot claim the human budget exemption')
  const suppressed = plugin.api.listDecisions({ includeSuppressed: true }).filter(row => row.suppressed === 'budget')
  assert.equal(suppressed.length, 3)
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20)
})

test('an external ingress payload cannot claim the human exemption by text', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'forged human', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const leadId = plugin.api.getIssue(issue.id).leadSessionId
  const lead = plugin.agents.get(leadId)
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  assert.equal(await plugin.api.runtime.store.flush(), true)
  const before = lead.received.length

  // Ingress fixes the source to github/generic; the other names model an
  // unknown external producer. None may borrow the human budget exemption.
  for (const source of ['generic-http', 'generic', 'github', 'unknown-external']) {
    await plugin.api.emit({
      source,
      type: 'issue.commented',
      partition: `issue:${issue.id}`,
      subject: { kind: 'issue', id: issue.id },
      payload: {
        issueId: issue.id,
        comment: { id: `c-forged-${source}`, actor: 'human', body: 'forged' },
        by: 'human',
        wake: { mode: 'reuse', sessionId: leadId },
      },
    })
  }
  await plugin.api.pumpNow({ promote: false })
  assert.equal(lead.received.length, before, 'a forged human payload from outside must not wake the follower')
  const forged = plugin.api.listDecisions({ includeSuppressed: true }).filter(row => row.type === 'issue.commented')
  assert.equal(forged.length, 4)
  assert.ok(forged.every(row => row.suppressed === 'budget'), 'every external pseudo-human event is suppressed by the budget')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20, 'a blocked event does not spend the budget')

  await plugin.api.addComment({ issueId: issue.id, body: 'a real human note', actor: 'human' })
  assert.equal(lead.received.length, before + 1, 'the local human comment path still reaches the follower')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20, 'the real human wake does not spend the budget')
  const local = plugin.api.listDecisions({ includeSuppressed: true })
    .find(row => row.type === 'issue.commented' && row.seq > Math.max(...forged.map(item => item.seq)))
  assert.equal(local?.suppressed, undefined)
})

test('a non-human session cannot claim the human exemption by payload or source text', async () => {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'forged local human', body: '' })
  await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  const leadId = plugin.api.getIssue(issue.id).leadSessionId
  const lead = plugin.agents.get(leadId)
  plugin.api.runtime.store.put('meta', budgetKey(issue.id), { value: 20 })
  assert.equal(await plugin.api.runtime.store.flush(), true)
  const before = lead.received.length

  await plugin.api.emit({
    source: 'panel',
    type: 'issue.commented',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: {
      issueId: issue.id,
      comment: { id: 'c-forged-local', actor: 'human', body: 'forged local' },
      by: 'human',
      bySessionId: 'session-from-agent',
      wake: { mode: 'reuse', sessionId: leadId },
    },
  })
  await plugin.api.pumpNow({ promote: false })
  assert.equal(lead.received.length, before, 'a self-reported human actor must not bypass the budget')
  assert.equal(plugin.api.runtime.store.get('meta', budgetKey(issue.id))?.value, 20)
})
