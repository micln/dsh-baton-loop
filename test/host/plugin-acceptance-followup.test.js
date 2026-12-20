import assert from 'node:assert/strict'
import { test, boot, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

/**
 * Acceptance is a verdict on a finished round, not a dead end: the journey doc
 * has always said a later comment or dispatch takes the requirement back to
 * in_progress. Only the close path was implemented, so issue-2c4f93b9 stayed
 * "accepted" while its follower session was working again and then waiting for
 * a human answer — the board said "done" while the chat was still asking.
 */

/** Create a requirement, let it start, and accept it. */
async function acceptedIssue(options = {}) {
  const plugin = await boot({ createHook: () => {}, config: { cwd: fixture().root, agentLoadDefault: 1, ...options } })
  const created = await plugin.api.createIssue({ title: 'follow-up work', body: 'first round' })
  const started = await plugin.api.assignIssue({ issueId: created.id, assignee: 'steward', by: 'human' })
  assert.equal(started.state, 'in_progress')
  const accepted = await plugin.api.reviewIssue({ issueId: created.id, verdict: 'accept', by: 'human' })
  assert.equal(accepted.state, 'accepted')
  return { ...plugin, issue: accepted }
}

test('a human comment after acceptance reopens the requirement', async () => {
  const { api, issue } = await acceptedIssue()
  const result = await api.addComment({ issueId: issue.id, body: '再建一个 MR，推到 test 分支' })
  const reopened = api.getIssue(issue.id)
  assert.equal(result.state, 'in_progress')
  assert.equal(reopened.state, 'in_progress', 'new human work must not keep wearing the accepted badge')
  assert.equal(reopened.acceptedAt, null, 'the old verdict no longer applies')
  assert.equal(reopened.acceptedBy, null)
  assert.equal(reopened.comments.at(-1).body, '再建一个 MR，推到 test 分支')
})

test('an agent note after acceptance does not reopen it', async () => {
  // A follower session writing "merged, ready to close" is a status note, not a
  // request for another round; only the person who owns the verdict reopens it.
  const { api, issue } = await acceptedIssue()
  const result = await api.addComment({
    issueId: issue.id,
    body: 'MR 已合并，可以关闭了',
    actor: 'session-worker',
    bySessionId: 'session-worker',
  })
  assert.equal(result.state, 'accepted')
  assert.equal(api.getIssue(issue.id).state, 'accepted')
})

test('a comment may still set an explicit state instead of reopening', async () => {
  const { api, issue } = await acceptedIssue()
  const result = await api.addComment({ issueId: issue.id, body: '收尾', state: 'closed' })
  assert.equal(result.state, 'closed', 'an explicit state wins over the reopen default')
})

test('dispatching a task after acceptance reopens the requirement', async () => {
  const { api, agents, issue } = await acceptedIssue()
  agents.set('session-worker', fakeAgent('session-worker'))
  await api.dispatchTask({
    issueId: issue.id,
    prompt: '从 test 拉分支，开部署 MR',
    mode: 'reuse',
    sessionId: 'session-worker',
    bySessionId: 'human',
  })
  const reopened = api.getIssue(issue.id)
  assert.equal(reopened.state, 'in_progress', 'handing out work means the requirement is active again')
  assert.equal(reopened.acceptedAt, null)
  assert.ok(reopened.tasks.length >= 1)
})

test('accepting again after a reopen is a normal cycle', async () => {
  const { api, issue } = await acceptedIssue()
  await api.addComment({ issueId: issue.id, body: '再改一版' })
  assert.equal(api.getIssue(issue.id).state, 'in_progress')
  const acceptedAgain = await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  assert.equal(acceptedAgain.state, 'accepted')
  assert.notEqual(acceptedAgain.acceptedAt, null)
})
