import assert from 'node:assert/strict'
import { test, boot, callTool, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

/** Let the fire-and-forget retirement run its microtasks. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

/** Create a requirement owned by `steward` and return it with its live session. */
async function started(hooks = {}) {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 }, ...hooks })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)
  const created = await callTool(plugin.tools, 'baton_issue_create', { title: 'finish me' }, author)
  await plugin.api.assignIssue({ issueId: created.issueId, assignee: 'steward', by: 'human' })
  const issue = plugin.api.getIssue(created.issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(typeof issue.leadSessionId, 'string')
  assert.ok(plugin.agents.has(issue.leadSessionId), 'the requirement owns a live follow-up session')
  return { ...plugin, issue, author }
}

test('a submitted requirement ends its follow-up session', async () => {
  // "仍在运行" next to "待人验收" was the whole bug (issue-60333c45): the agent
  // had submitted and the panel still showed a running session.
  const { api, tools, agents, issue } = await started()
  const sessionId = issue.leadSessionId
  const worker = agents.get(sessionId)

  const submitted = await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  assert.equal(submitted.state, 'awaiting_acceptance')

  await settle()
  assert.equal(api.getIssue(issue.id).state, 'awaiting_acceptance', 'the state survives the retirement')
  assert.equal(agents.has(sessionId), false, 'the session is no longer running')
  const { lastRetire } = api.status()
  assert.equal(lastRetire.sessionId, sessionId)
  assert.equal(lastRetire.issueId, issue.id)
})

test('accepting a requirement ends its follow-up session', async () => {
  const { api, tools, agents, issue } = await started()
  const sessionId = issue.leadSessionId
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, agents.get(sessionId))
  await settle()

  // The submit above already retired it; accepting must stay a no-op rather
  // than resurrect anything.
  const before = api.status().lastWake
  await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  await settle()
  assert.equal(api.getIssue(issue.id).state, 'accepted')
  assert.equal(agents.has(sessionId), false)
  assert.deepEqual(api.status().lastWake, before, 'acceptance must not wake the retired follow-up session')
})

test('a comment arriving before the session drains keeps it alive', async () => {
  // Retirement must lose to a wake: a human commenting on a just-submitted
  // requirement is talking to that requirement's session, and ending it under
  // the message would swallow the comment.
  const { api, tools, agents, issue } = await started()
  const sessionId = issue.leadSessionId
  const worker = agents.get(sessionId)
  worker.status = 'running'
  worker.whenIdle = () => new Promise(resolve => setTimeout(resolve, 40))

  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  await api.addComment({ issueId: issue.id, body: 'one more thing', by: 'human' })
  await settle()
  await settle()

  assert.equal(api.getIssue(issue.id).state, 'awaiting_acceptance')
  assert.equal(agents.has(sessionId), true, 'the comment woke the session, so it stays')
  assert.equal(api.status().lastRetire, undefined, 'the arriving wake cancelled the retirement')
  assert.ok(
    agents.get(sessionId).received.some(message => JSON.stringify(message).includes('one more thing')),
    'the comment reached the session it was written to',
  )
})

test('a comment on a retired requirement resumes the same session', async () => {
  // Ending a session is not deleting it: the log stays resumable, so the human
  // can still reach the agent after the fact.
  const { api, tools, agents, issue } = await started()
  const sessionId = issue.leadSessionId
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, agents.get(sessionId))
  await settle()
  assert.equal(agents.has(sessionId), false)

  await api.addComment({ issueId: issue.id, body: 'after the fact', by: 'human' })
  await settle()

  assert.equal(agents.has(sessionId), true, 'the same session id comes back, not a replacement')
  assert.ok(agents.get(sessionId).received.some(message => JSON.stringify(message).includes('after the fact')))
})
