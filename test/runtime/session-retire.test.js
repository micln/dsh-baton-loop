import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRetirement } from '../../src/runtime/session-retire.js'

/** A handle whose agent goes idle on demand. */
function fakeHandle(sessionId, { idle = true } = {}) {
  const agent = { id: sessionId, statusText: idle ? 'idle' : 'running', status: () => agent.statusText, whenIdle: () => new Promise(resolve => { agent.idleWaiters.push(resolve) }), idleWaiters: [] }
  return { agent, disposed: 0, async dispose() { this.disposed += 1 } }
}

const issues = new Map()
const readIssue = id => issues.get(id)

function issue(state, leadSessionId) {
  return { id: 'issue-1', state, leadSessionId }
}

test('a settled requirement ends the session it owns', async () => {
  const retired = []
  const retirement = createRetirement({ readIssue, onRetire: info => retired.push(info) })
  issues.set('issue-1', issue('awaiting_acceptance', 's1'))
  const handle = fakeHandle('s1')
  retirement.track('s1', handle)

  retirement.settle({ type: 'issue.submitted', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(handle.disposed, 1)
  assert.deepEqual(retired.map(info => info.sessionId), ['s1'])
  assert.deepEqual(retirement.tracked(), [])
})

test('a requirement that did not settle is left alone', async () => {
  // Rejection reopens the work; only the closing verdicts end a session.
  for (const [type, state, verdict] of [
    ['issue.reviewed', 'in_progress', 'reject'],
    ['issue.submitted', 'in_progress', undefined],
    ['issue.updated', 'awaiting_acceptance', undefined],
  ]) {
    const retirement = createRetirement({ readIssue })
    issues.set('issue-1', issue(state, 's1'))
    const handle = fakeHandle('s1')
    retirement.track('s1', handle)
    retirement.settle({ type, payload: { issueId: 'issue-1', verdict } })
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(handle.disposed, 0, `${type}/${verdict ?? '-'} on ${state} keeps the session`)
  }
})

test('sessions this plugin did not open are never ended', async () => {
  const retirement = createRetirement({ readIssue })
  issues.set('issue-1', issue('accepted', 'human-session'))
  retirement.settle({ type: 'issue.closed', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(retirement.tracked(), [])
})

test('a wake arriving during the wait keeps the session alive', async () => {
  const retirement = createRetirement({ readIssue })
  issues.set('issue-1', issue('awaiting_acceptance', 's1'))
  const handle = fakeHandle('s1', { idle: false })
  retirement.track('s1', handle)

  retirement.settle({ type: 'issue.submitted', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  retirement.keep('s1')
  handle.agent.statusText = 'idle'
  for (const resolve of handle.agent.idleWaiters) resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(handle.disposed, 0, 'the comment resumed the session, so it stays')
  assert.deepEqual(retirement.tracked(), ['s1'])
})

test('a requirement reopened while the turn drains is not ended', async () => {
  // The wait is real time: the requirement can be rejected or rebound meanwhile.
  const retirement = createRetirement({ readIssue })
  issues.set('issue-1', issue('awaiting_acceptance', 's1'))
  const handle = fakeHandle('s1', { idle: false })
  retirement.track('s1', handle)

  retirement.settle({ type: 'issue.submitted', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  issues.set('issue-1', issue('in_progress', 's1'))
  handle.agent.statusText = 'idle'
  for (const resolve of handle.agent.idleWaiters) resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(handle.disposed, 0)
})

test('a session stuck on a question ends when the bound expires', async () => {
  const retirement = createRetirement({ readIssue, waitMs: 10 })
  issues.set('issue-1', issue('closed', 's1'))
  const handle = fakeHandle('s1', { idle: false })
  retirement.track('s1', handle)

  retirement.settle({ type: 'issue.closed', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(handle.disposed, 1, 'an unanswerable session must not pin the requirement')
})

test('a failing dispose is reported, not swallowed', async () => {
  const errors = []
  const retirement = createRetirement({ readIssue, onError: info => errors.push(info) })
  issues.set('issue-1', issue('accepted', 's1'))
  retirement.track('s1', { agent: { id: 's1', status: () => 'idle' }, dispose: async () => { throw new Error('write handle refused') } })

  retirement.settle({ type: 'issue.reviewed', payload: { issueId: 'issue-1', verdict: 'accept' } })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(errors.length, 1)
  assert.match(errors[0].error.message, /write handle refused/)
})

test('untracking drops the handle and any pending retirement', async () => {
  const retirement = createRetirement({ readIssue })
  issues.set('issue-1', issue('awaiting_acceptance', 's1'))
  const handle = fakeHandle('s1', { idle: false })
  retirement.track('s1', handle)
  assert.equal(retirement.handle('s1'), handle)

  retirement.settle({ type: 'issue.submitted', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  retirement.untrack('s1')
  handle.agent.statusText = 'idle'
  for (const resolve of handle.agent.idleWaiters) resolve()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(handle.disposed, 0, 'a rolled-back session must not be disposed again later')
  assert.deepEqual(retirement.tracked(), [])
  assert.equal(retirement.handle('s1'), undefined)
})
