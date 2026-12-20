import assert from 'node:assert/strict'
import test from 'node:test'
import {
  foldIssue, foldTask, replayIssue, replayTask, emptyIssue, canTransition,
  ISSUE_TRANSITIONS, TASK_TRANSITIONS, commentTail, MAX_CRITERIA,
  parseCriteria, parseEvidence, acceptanceGaps,
} from '../../src/domain/issue.js'

let seq = 0
function event(type, payload, overrides = {}) {
  seq += 1
  return { id: `e${String(seq).padStart(12, '0')}`, seq, ts: 1_000 + seq, partition: 'p', source: 'tool', type, payload, depth: 0, ...overrides }
}

const created = overrides => event('issue.created', {
  issueId: 'issue-1', title: 'Ship the bus', body: 'detail', labels: ['v1'], mainSessionId: 's-main', by: 's-main', ...overrides,
})

test('issue.created starts at open with no comments', () => {
  const issue = foldIssue(undefined, created())
  assert.equal(issue.id, 'issue-1')
  assert.equal(issue.state, 'pool')
  assert.deepEqual(issue.labels, ['v1'])
  assert.deepEqual(issue.comments, [])
})

test('started issue preserves session origin for recovery diagnostics', () => {
  const issue = foldIssue(undefined, created())
  const started = foldIssue(issue, event('issue.started', { issueId: issue.id, sessionId: 's1', sessionOrigin: 'alice@host#dsh' }))
  assert.equal(started.sessionOrigin, 'alice@host#dsh')
  const legacy = foldIssue(issue, event('issue.started', { issueId: issue.id, sessionId: 's2' }))
  assert.equal(legacy.sessionOrigin, null)
  const replacement = foldIssue({ ...started, state: 'ready' }, event('issue.started', { issueId: issue.id, sessionId: 's3' }))
  assert.equal(replacement.sessionOrigin, null, 'an unknown replacement session must not inherit the previous origin')
})

test('a text edit rewrites the card and leaves the workflow alone', () => {
  const issue = foldIssue(undefined, created())
  const edited = foldIssue(issue, event('issue.updated', { issueId: issue.id, title: 'New title', body: 'Reworked detail' }))
  assert.equal(edited.title, 'New title')
  assert.equal(edited.body, 'Reworked detail')
  assert.equal(edited.state, issue.state, 'a typo fix does not move the requirement')
  assert.equal(edited.updatedAt, 1_000 + seq)
})

test('a body-only edit keeps the title, and an empty edit changes nothing', () => {
  const issue = foldIssue(undefined, created())
  const bodyOnly = foldIssue(issue, event('issue.updated', { issueId: issue.id, title: '', body: 'second draft' }))
  assert.equal(bodyOnly.title, 'Ship the bus', 'an empty title means "keep it"')
  assert.equal(bodyOnly.body, 'second draft')
  assert.equal(foldIssue(issue, event('issue.updated', { issueId: issue.id, title: '', body: undefined })), issue)
})

test('auto-assignment is on unless the created event opts out', () => {
  // Events written before the field existed must still be claimable, so only an
  // explicit `false` parks the requirement in the pool.
  assert.equal(foldIssue(undefined, created()).autoAssign, true)
  assert.equal(foldIssue(undefined, created({ autoAssign: false })).autoAssign, false)
  assert.equal(emptyIssue('issue-x', { title: 't', ts: 1 }).autoAssign, true)
})

test('an explicit per-requirement worktree choice folds, and stays absent without one', () => {
  assert.equal(foldIssue(undefined, created({ useWorktree: true })).useWorktree, true)
  assert.equal(foldIssue(undefined, created({ useWorktree: false })).useWorktree, false)
  assert.equal(Object.hasOwn(foldIssue(undefined, created()), 'useWorktree'), false)
  assert.equal(Object.hasOwn(emptyIssue('issue-x', { title: 't', ts: 1 }), 'useWorktree'), false)
})

test('comments append in order and carry their event sequence', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('issue.commented', { issueId: 'issue-1', comment: { id: 'c1', actor: 'human', body: 'first' } }))
  issue = foldIssue(issue, event('issue.commented', { issueId: 'issue-1', comment: { id: 'c2', actor: 's-main', body: 'second' } }))
  assert.deepEqual(issue.comments.map(c => c.body), ['first', 'second'])
  assert.ok(issue.comments[1].seq > issue.comments[0].seq, 'comments keep their log order')
  assert.equal(commentTail(issue, 1).length, 1)
})

test('a comment may move state, and an illegal state is ignored', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('issue.commented', { issueId: 'issue-1', comment: { id: 'c1', actor: 'h', body: 'go' }, state: 'in_progress' }))
  assert.equal(issue.state, 'in_progress')
  issue = foldIssue(issue, event('issue.commented', { issueId: 'issue-1', comment: { id: 'c2', actor: 'h', body: 'x' }, state: 'accepted' }))
  assert.equal(issue.state, 'accepted')
})

test('state_changed refuses transitions the table forbids', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('issue.state_changed', { issueId: 'issue-1', state: 'closed' }))
  assert.equal(issue.state, 'closed')
  issue = foldIssue(issue, event('issue.state_changed', { issueId: 'issue-1', state: 'in_progress' }))
  assert.equal(issue.state, 'closed', 'closed -> in_progress is not a legal move')
  assert.equal(canTransition(ISSUE_TRANSITIONS, 'closed', 'pool'), true)
})

test('dispatching a task moves an open issue to in_progress and records the task', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('task.dispatched', { taskId: 'task-1', issueId: 'issue-1' }))
  assert.equal(issue.state, 'in_progress')
  assert.deepEqual(issue.tasks, ['task-1'])
})

test('a dispatch may name the state it implies, and only a legal one is kept', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('issue.started', { issueId: 'issue-1', sessionId: 's1' }))
  issue = foldIssue(issue, event('issue.reviewed', { issueId: 'issue-1', verdict: 'accept', by: 'human' }))
  assert.equal(issue.state, 'accepted')
  issue = { ...issue, acceptedBy: 'human', acceptedAt: 2_000 }

  const reopened = foldIssue(issue, event('task.dispatched', { taskId: 'task-2', issueId: 'issue-1', state: 'in_progress' }))
  assert.equal(reopened.state, 'in_progress')
  assert.equal(reopened.acceptedAt, null, 'the old verdict no longer applies to the reopened requirement')
  assert.equal(reopened.acceptedBy, null)

  const ignored = foldIssue(issue, event('task.dispatched', { taskId: 'task-3', issueId: 'issue-1', state: 'awaiting_acceptance' }))
  assert.equal(ignored.state, 'accepted', 'accepted -> awaiting_acceptance is not a legal move')
})

test('a comment that reopens an accepted requirement drops the old verdict', () => {
  let issue = foldIssue(undefined, created())
  issue = foldIssue(issue, event('issue.started', { issueId: 'issue-1', sessionId: 's1' }))
  issue = foldIssue(issue, event('issue.reviewed', { issueId: 'issue-1', verdict: 'accept', by: 'human' }))
  const reopened = foldIssue(issue, event('issue.commented', {
    issueId: 'issue-1',
    comment: { id: 'c1', actor: 'human', body: 'one more MR' },
    state: 'in_progress',
  }))
  assert.equal(reopened.state, 'in_progress')
  assert.equal(reopened.acceptedAt, null)
  assert.equal(reopened.acceptedBy, null)
})

test('foldIssue never mutates the snapshot it was given', () => {
  const first = foldIssue(undefined, created())
  const frozen = JSON.stringify(first)
  foldIssue(first, event('issue.commented', { issueId: 'issue-1', comment: { id: 'c1', actor: 'h', body: 'x' } }))
  assert.equal(JSON.stringify(first), frozen)
})

test('unknown events leave a snapshot untouched', () => {
  const issue = foldIssue(undefined, created())
  assert.equal(foldIssue(issue, event('wake.decided', {})), issue)
})

test('an issue event for an unknown issue folds to undefined', () => {
  assert.equal(foldIssue(undefined, event('issue.commented', { issueId: 'nope', comment: { id: 'c', actor: 'h', body: 'x' } })), undefined)
})

test('task records session origin and legacy tasks remain unknown', () => {
  const base = { taskId: 'task-origin', issueId: 'issue-1', mode: 'reuse', sessionId: 's', prompt: 'p' }
  const task = foldTask(undefined, event('task.dispatched', { ...base, sessionOrigin: 'alice@host#DSH' }))
  assert.equal(task.sessionOrigin, 'alice@host#DSH')
  assert.equal(foldTask(undefined, event('task.dispatched', base)).sessionOrigin, null)
})

test('task lifecycle folds from queued through done', () => {
  let task = foldTask(undefined, event('task.dispatched', {
    taskId: 'task-1', issueId: 'issue-1', preset: 'reviewer', mode: 'fresh', sessionId: undefined, prompt: 'do it', initiator: { sessionId: 's-boss' },
  }))
  assert.equal(task.state, 'queued')
  assert.equal(task.preset, 'reviewer')
  task = foldTask(task, event('task.completed', { taskId: 'task-1', summary: 'done' }))
  assert.equal(task.state, 'done')
  assert.equal(task.summary, 'done')
  const after = foldTask(task, event('task.failed', { taskId: 'task-1', summary: 'late' }))
  assert.equal(after.state, 'done', 'a finished task cannot fail afterwards')
  assert.equal(canTransition(TASK_TRANSITIONS, 'done', 'failed'), false)
})

test('replaying the log equals folding it incrementally', () => {
  const events = [
    created(),
    event('issue.commented', { issueId: 'issue-1', comment: { id: 'c1', actor: 'h', body: 'go' }, state: 'in_progress' }),
    event('task.dispatched', { taskId: 'task-1', issueId: 'issue-1' }),
    event('issue.commented', { issueId: 'issue-1', comment: { id: 'c2', actor: 'a', body: 'ok' }, state: 'done' }),
  ]
  let incremental
  for (const item of events) incremental = foldIssue(incremental, item)
  assert.deepEqual(replayIssue(events), incremental)
  const taskEvents = [event('task.dispatched', { taskId: 'task-9', issueId: 'issue-1', mode: 'reuse', sessionId: 's', prompt: 'p' })]
  assert.deepEqual(replayTask(taskEvents), foldTask(undefined, taskEvents[0]))
})

test('emptyIssue defaults are explicit, not accidental', () => {
  const issue = emptyIssue('issue-x', { title: 't', ts: 1 })
  assert.equal(issue.body, '')
  assert.deepEqual(issue.labels, [])
  assert.equal(issue.mainSessionId, null)
  assert.equal(issue.state, 'pool')
  assert.equal(issue.wakeCount, 0)
})

test('a command criterion only accepts evidence for the same command', () => {
  const criteria = [{ id: 'crit-1', text: 'suite passes', command: 'npm test' }]
  assert.deepEqual(
    acceptanceGaps(criteria, [{ criterionId: 'crit-1', command: 'true', exitCode: 0 }]),
    ['missing evidence for crit-1'],
    'a passing run of some other command does not prove the criterion',
  )
  assert.deepEqual(
    acceptanceGaps(criteria, [{ criterionId: 'crit-1', command: ' npm test ', exitCode: 0 }]),
    [],
    'the comparison ignores surrounding whitespace',
  )
  assert.deepEqual(
    acceptanceGaps(criteria, [{ criterionId: 'crit-1', command: 'npm test', exitCode: 1 }]),
    ['criterion crit-1 failed (exitCode=1)'],
    'a failing run of the matching command keeps the failed gap',
  )
  assert.deepEqual(
    acceptanceGaps(criteria, [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 1 },
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
    ]),
    [],
    'a later passing run of the same command satisfies the criterion',
  )
})

test('evidence for a different command never counts as a failure either', () => {
  const criteria = [{ id: 'crit-1', text: 'suite passes', command: 'npm test' }]
  assert.deepEqual(
    acceptanceGaps(criteria, [{ criterionId: 'crit-1', command: 'npm run lint', exitCode: 2 }]),
    ['missing evidence for crit-1'],
  )
})

test('a manual criterion keeps its verdict gate', () => {
  const criteria = [{ id: 'crit-2', text: 'docs mention it' }]
  assert.deepEqual(acceptanceGaps(criteria, []), ['missing verdict for crit-2'])
  assert.deepEqual(acceptanceGaps(criteria, [{ criterionId: 'crit-2', verdict: 'fail' }]), ['criterion crit-2 marked failed'])
  assert.deepEqual(acceptanceGaps(criteria, [{ criterionId: 'crit-2', verdict: 'pass' }]), [])
})
