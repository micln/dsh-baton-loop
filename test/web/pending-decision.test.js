import assert from 'node:assert/strict'
import test from 'node:test'
import { client } from '../helpers/wire-fixture.js'
import { DICTS } from '../helpers/client-chunks.mjs'

const t = key => DICTS.en[key]

/** A live `uiSession.pendingInteractions` value: a question card, as the shell publishes it. */
function questionCard(sessionId, questions, kind = 'question') {
  return { kind, key: `q:${sessionId}`, sessionId, questions, callId: 'call-1' }
}

const agents = [{ sessionId: 's-run', status: 'running' }, { sessionId: 's-idle', status: 'idle' }]
const now = 1_000_000

test('one pending interaction collapses to the fields the board can render', () => {
  const card = questionCard('s-run', [
    { id: 'q1', header: 'test 部署被卡', question: 'CI 因 2 个无关用例失败，怎么处理？', options: [{ label: 'A' }] },
    { id: 'q2', question: '要顺手修吗？' },
  ])
  assert.deepEqual(client.core.pendingSummary(card), {
    kind: 'question',
    count: 2,
    header: 'test 部署被卡',
    question: 'CI 因 2 个无关用例失败，怎么处理？',
    toolName: '',
    reason: '',
  })
  // An approval carries no question list; its tool name is the whole story.
  const approval = client.core.pendingSummary({ kind: 'approval', sessionId: 's-run', toolName: 'bash', reason: 'rm -rf build' })
  assert.equal(approval.kind, 'approval')
  assert.equal(approval.toolName, 'bash')
  assert.equal(approval.count, 0)
  assert.equal(client.core.pendingSummary(undefined), undefined)
  assert.equal(client.core.pendingSummary('nope'), undefined)
})

test('the live map becomes a plain sessionId → summary record', () => {
  const map = new Map([
    ['s-run', questionCard('s-run', [{ id: 'q1', question: 'continue?' }])],
    // The interaction's own sessionId wins over the map key when both exist.
    ['stale-key', questionCard('s-other', [{ id: 'q1', question: 'approve the plan?' }], 'plan-review')],
    ['broken', { kind: 'question' }],
  ])
  const pending = client.core.pendingDecisions(map)
  assert.deepEqual(Object.keys(pending).sort(), ['broken', 's-other', 's-run'])
  assert.equal(pending['s-run'].question, 'continue?')
  assert.equal(pending['s-other'].kind, 'plan-review')
  // A value with no sessionId of its own falls back to the map key (the shell
  // keys the map by session), and a bare card still yields a renderable shell.
  assert.equal(pending.broken.count, 0)
  assert.equal(pending.broken.question, '')
  assert.deepEqual(client.core.pendingDecisions(undefined), {})
  assert.deepEqual(client.core.pendingDecisions({}), {}, 'a non-Map value degrades instead of throwing')
})

test('a requirement joins the pending interaction of its lead session, then its main session', () => {
  const pending = {
    's-lead': { kind: 'question', question: 'lead?', count: 1 },
    's-main': { kind: 'approval', toolName: 'bash', count: 0 },
    's-other': { kind: 'question', question: 'someone else', count: 1 },
  }
  assert.equal(client.core.pendingDecision(pending, { leadSessionId: 's-lead', mainSessionId: 's-main' }).question, 'lead?')
  assert.equal(client.core.pendingDecision(pending, { leadSessionId: null, mainSessionId: 's-main' }).toolName, 'bash')
  assert.equal(client.core.pendingDecision(pending, { leadSessionId: 'gone', mainSessionId: null }), undefined)
  assert.equal(client.core.pendingDecision(pending, { leadSessionId: null, mainSessionId: null }), undefined)
  assert.equal(client.core.pendingDecision(undefined, { leadSessionId: 's-lead' }), undefined)
  assert.equal(client.core.pendingDecision(pending, undefined), undefined)
})

test('a session blocked on an answer is a "needs me" reason, whatever the workflow state', () => {
  const pending = { kind: 'question', question: 'CI 红了怎么处理？', count: 1 }
  const base = { state: 'in_progress', leadSessionId: 's-run', updatedAt: now - 10 * 60e3 }
  assert.equal(client.core.needsMeReason(base, agents, now, pending), 'decision')
  // The reported contradiction: accepted, but the session asked again.
  assert.equal(client.core.needsMeReason({ ...base, state: 'accepted' }, agents, now, pending), 'decision')
  // Blocked and review are their own, more actionable steps.
  assert.equal(client.core.needsMeReason({ ...base, state: 'blocked' }, agents, now, pending), 'blocked')
  assert.equal(client.core.needsMeReason({ ...base, state: 'awaiting_acceptance' }, agents, now, pending), 'review')
  // A closed requirement has no session left to answer.
  assert.equal(client.core.needsMeReason({ ...base, state: 'closed' }, agents, now, pending), null)
  // No pending interaction: the old rules still hold.
  assert.equal(client.core.needsMeReason(base, agents, now), null, 'a running worker owns it')
})

test('the "Needs me" filter and its counter include the waiting session', () => {
  const issues = [
    { id: 'i-run', state: 'in_progress', leadSessionId: 's-run', updatedAt: now - 10 * 60e3 },
    { id: 'i-idle', state: 'in_progress', leadSessionId: 's-idle', updatedAt: now - 10 * 60e3 },
    { id: 'i-pool', state: 'pool', leadSessionId: null, updatedAt: now - 10 * 60e3 },
  ]
  const pending = { 's-run': { kind: 'question', question: 'continue?', count: 1 } }
  const state = { issues, agents, pending, filter: 'needs_me', query: '' }
  const { attentionById, visible } = client.core.visibleOf(state)
  assert.equal(attentionById.get('i-run'), 'decision')
  assert.deepEqual(visible.map(item => item.id), ['i-run', 'i-idle'])
  const counts = client.core.filterCounts(issues, attentionById)
  assert.equal(counts.needs_me, 2)
})

test('the waiting line names a question, an approval, and a batch', () => {
  assert.equal(
    client.core.pendingText({ kind: 'question', question: 'CI 红了怎么处理？', count: 1 }, t),
    'Question: CI 红了怎么处理？',
  )
  assert.equal(
    client.core.pendingText({ kind: 'question', question: '', count: 1 }, t),
    'a question is waiting for your answer',
  )
  assert.equal(
    client.core.pendingText({ kind: 'question', question: 'first?', count: 3 }, t),
    'Question: first? (+2 more questions)',
  )
  assert.equal(
    client.core.pendingText({ kind: 'approval', toolName: 'bash', count: 0 }, t),
    'approval needed: bash',
  )
  assert.equal(client.core.pendingText(undefined, t), '')
})

test('the pending feed works for both client builds', () => {
  const question = { kind: 'question', sessionId: 's1', questions: [{ id: 'q1', question: 'a?' }] }
  const rows = new Map([
    ['s1', { running: true, pendingInteraction: question }],
    ['s2', { running: false, pendingInteraction: undefined }],
  ])
  const listeners = new Set()
  const status = { getSnapshot: () => rows, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) } }
  const feed = client.core.pendingFeed({ sessionStatus: status })
  assert.deepEqual([...feed.getSnapshot().keys()], ['s1'], 'only rows with a pendingInteraction enter the feed')
  let calls = 0
  const stop = feed.subscribe(() => { calls += 1 })
  for (const listener of listeners) listener()
  assert.equal(calls, 1)
  stop()
  assert.equal(listeners.size, 0)

  // The source checkout shape: the pending map itself.
  const map = new Map([['s1', question]])
  const direct = { getSnapshot: () => map, subscribe: () => () => {} }
  assert.equal(client.core.pendingFeed({ pendingInteractions: direct }), direct)
  assert.equal(client.core.pendingFeed({}), undefined)
  assert.equal(client.core.pendingFeed(undefined), undefined)
})
