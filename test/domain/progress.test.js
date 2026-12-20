import assert from 'node:assert/strict'
import test from 'node:test'
import { foldIssue, emptyIssue } from '../../src/domain/issue.js'
import { decide } from '../../src/domain/policy.js'
import {
  PROGRESS_FIELD_LIMIT, PROGRESS_NOTES_LIMIT, PROGRESS_WAKE_LIMIT, TRUNCATION_MARK,
  clip, progressPatch, readProgress, progressWakeSection,
} from '../../src/domain/progress.js'
import { progressNoteFor, wakeMessageText } from '../../src/runtime/wake-message.js'

const base = () => ({ ...emptyIssue('issue-1', { title: 't', ts: 100 }), state: 'in_progress', leadSessionId: 'session-lead' })
const progressEvent = (payload, ts = 200) => ({ type: 'issue.progress', ts, payload: { issueId: 'issue-1', ...payload } })

test('clip keeps short text and marks a cut at exactly the limit', () => {
  assert.equal(clip('abc', 10), 'abc')
  const cut = clip('x'.repeat(50), 20)
  assert.equal(cut.length, 20)
  assert.ok(cut.endsWith(TRUNCATION_MARK))
})

test('a patch trims, clips each field to its own limit, and clears on empty string', () => {
  const patch = progressPatch({ tried: `  ${'a'.repeat(PROGRESS_FIELD_LIMIT + 5)}  `, notes: 'n'.repeat(PROGRESS_NOTES_LIMIT + 1), next: '' })
  assert.equal(patch.tried.length, PROGRESS_FIELD_LIMIT)
  assert.ok(patch.tried.endsWith(TRUNCATION_MARK))
  assert.equal(patch.notes.length, PROGRESS_NOTES_LIMIT)
  assert.equal(patch.next, null, 'an empty string clears the field')
  assert.equal(Object.hasOwn(patch, 'blocker'), false, 'an omitted field is kept')
})

test('a patch refuses non-strings and an empty call', () => {
  assert.throws(() => progressPatch({ tried: 3 }), /tried must be a string/)
  assert.throws(() => progressPatch({}), /nothing to record/)
  assert.throws(() => progressPatch(undefined), /nothing to record/)
})

test('the fold merges fields and never moves state or updatedAt', () => {
  const first = foldIssue(base(), progressEvent({ tried: 'ran tests', next: 'fix it', bySessionId: 'session-lead' }))
  assert.equal(first.state, 'in_progress')
  assert.equal(first.updatedAt, 100, 'progress is bookkeeping, not activity on the requirement')
  assert.deepEqual(readProgress(first), {
    tried: 'ran tests', blocker: null, next: 'fix it', notes: null,
    updatedAt: 200, bySessionId: 'session-lead', rejection: null,
  })
  const second = foldIssue(first, progressEvent({ blocker: 'flaky CI', next: null, bySessionId: 'session-other' }, 300))
  const progress = readProgress(second)
  assert.equal(progress.tried, 'ran tests', 'untouched fields are kept')
  assert.equal(progress.blocker, 'flaky CI')
  assert.equal(progress.next, null, 'null clears')
  assert.equal(progress.updatedAt, 300)
  assert.equal(progress.bySessionId, 'session-other')
  const injected = foldIssue(first, progressEvent({ tried: 'z'.repeat(PROGRESS_FIELD_LIMIT * 2) }))
  assert.equal(readProgress(injected).tried.length, PROGRESS_FIELD_LIMIT, 'an injected oversized event is clipped by the fold too')
  assert.equal(foldIssue(first, progressEvent({})), first, 'an empty event leaves the snapshot untouched')
})

test('a rejection records only its latest note and leaves the agent fields alone', () => {
  let issue = foldIssue(base(), progressEvent({ blocker: 'own words', bySessionId: 'session-lead' }))
  issue = { ...issue, state: 'awaiting_acceptance' }
  issue = foldIssue(issue, { type: 'issue.reviewed', ts: 400, payload: { issueId: 'issue-1', verdict: 'reject', by: 'human', note: 'first note' } })
  issue = { ...issue, state: 'awaiting_acceptance' }
  issue = foldIssue(issue, { type: 'issue.reviewed', ts: 500, payload: { issueId: 'issue-1', verdict: 'reject', by: 'human', note: 'second note' } })
  const progress = readProgress(issue)
  assert.equal(progress.blocker, 'own words', 'the agent blocker is not overwritten')
  assert.deepEqual(progress.rejection, { note: 'second note', by: 'human', at: 500 })
  assert.doesNotMatch(JSON.stringify(issue.progress), /first note/, 'notes do not pile up; the comment stream keeps history')
  const accepted = foldIssue({ ...issue, state: 'awaiting_acceptance' }, { type: 'issue.reviewed', ts: 600, payload: { issueId: 'issue-1', verdict: 'accept', by: 'human' } })
  assert.deepEqual(accepted.progress, issue.progress, 'acceptance keeps the record as it is')
})

test('policy never wakes anyone for a progress update', () => {
  const issue = base()
  const decision = decide({ type: 'issue.progress', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', bySessionId: 'session-other' } }, { issues: () => issue })
  assert.equal(decision.mode, 'none')
  assert.equal(decision.reason, 'progress record update')
})

test('the wake section shows recorded fields, the rejection note, and is bounded', () => {
  assert.equal(progressWakeSection(base()), '', 'no record, no section')
  const issue = foldIssue(base(), progressEvent({ tried: 'a', blocker: 'b', next: 'c', notes: 'd', bySessionId: 's1' }))
  const section = progressWakeSection({ ...issue, progress: { ...issue.progress, rejection: { note: 'r', by: 'human', at: 1 } } })
  assert.match(section, /^上次进度（1970-01-01T00:00:00\.200Z · s1）：/)
  for (const line of ['- 试过：a', '- 卡在：b', '- 下一步：c', '- 最近一次打回批注：r', '- 备注：d']) assert.ok(section.includes(line), line)
  const huge = foldIssue(base(), progressEvent({ tried: 'a'.repeat(2000), blocker: 'b'.repeat(2000), next: 'c'.repeat(2000), notes: 'd'.repeat(4000) }))
  const bounded = progressWakeSection(huge)
  assert.equal(bounded.length, PROGRESS_WAKE_LIMIT)
  assert.ok(bounded.endsWith(TRUNCATION_MARK))
})

test('only resuming wakes carry the section; the text is unchanged without a record', () => {
  const issue = foldIssue(base(), progressEvent({ tried: 'ran tests' }))
  const event = type => ({ id: 'e000000000009', type, source: 'workbench', partition: 'issue:issue-1', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', verdict: 'reject' } })
  for (const type of ['issue.recovery', 'issue.reviewed', 'issue.unblocked', 'issue.started']) {
    assert.match(progressNoteFor(event(type), issue), /试过：ran tests/, type)
  }
  const taskWake = { id: 'e000000000010', type: 'task.recovery', source: 'workbench', partition: 'task:t-1', subject: { kind: 'task', id: 't-1' }, payload: { taskId: 't-1' } }
  assert.match(progressNoteFor(taskWake, issue), /试过：ran tests/, 'a task wake carries its requirement progress')
  assert.match(wakeMessageText(taskWake, { level: 'L-target', reason: 'r' }, progressNoteFor(taskWake, issue)), /上次进度/)
  assert.equal(progressNoteFor({ ...event('issue.reviewed'), payload: { verdict: 'accept' } }, issue), '')
  assert.equal(progressNoteFor(event('issue.commented'), issue), '')
  assert.equal(progressNoteFor(event('issue.recovery'), base()), '')

  const decision = { level: 'L-target', mode: 'reuse', sessionId: 's', reason: 'producer named a session' }
  const plain = wakeMessageText(event('issue.recovery'), decision)
  assert.doesNotMatch(plain, /上次进度/)
  assert.equal(wakeMessageText(event('issue.recovery'), decision, ''), plain, 'an empty note keeps the text byte-identical')
  const withNote = wakeMessageText(event('issue.recovery'), decision, progressNoteFor(event('issue.recovery'), issue))
  assert.match(withNote, /上次进度（[^）]*）：\n- 试过：ran tests/)
  assert.ok(withNote.indexOf('上次进度') < withNote.indexOf('你现在负责需求'), 'the section precedes the instructions')
})

test('start and rejection wakes remind the agent to record progress', () => {
  const decision = { level: 'L-target', mode: 'reuse', sessionId: 's', reason: 'r' }
  const mk = (type, payload) => ({ id: 'e000000000001', type, source: 'workbench', partition: 'issue:issue-1', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', ...payload } })
  assert.match(wakeMessageText(mk('issue.started'), decision), /baton_progress_update（issueId=issue-1/)
  assert.match(wakeMessageText(mk('issue.reviewed', { verdict: 'reject' }), decision), /baton_progress_update（issueId=issue-1/)
  assert.doesNotMatch(wakeMessageText(mk('issue.reviewed', { verdict: 'accept' }), decision), /baton_progress_update/)
})
