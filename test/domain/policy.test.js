import assert from 'node:assert/strict'
import test from 'node:test'
import { decide, gate, ruleMatches, parseQuietHours, inQuietHours } from '../../src/domain/policy.js'

function event(overrides) {
  return {
    id: 'e000000000001',
    seq: 1,
    ts: Date.parse('2026-01-01T10:00:00Z'),
    source: 'github',
    type: 'external.received',
    partition: 'repo:a',
    payload: {},
    depth: 0,
    ...overrides,
  }
}

const issue = (overrides = {}) => ({ id: 'issue-1', state: 'open', mainSessionId: 's-main', ...overrides })
const task = (overrides = {}) => ({ id: 'task-1', sessionId: 's-worker', initiator: { sessionId: 's-boss' }, ...overrides })

test('relocating a requirement wakes nobody', () => {
  const event = {
    seq: 1,
    type: 'issue.relocated',
    source: 'panel',
    partition: 'issue:i1',
    subject: { kind: 'issue', id: 'i1' },
    payload: { issueId: 'i1', workspacePath: '/x' },
  }
  const issue = { id: 'i1', state: 'in_progress', leadSessionId: 'session-lead' }
  const decision = decide(event, { issues: () => issue, rules: [] })
  assert.equal(decision.mode, 'none')
})

test('editing the requirement text wakes nobody', () => {
  const decision = decide(event({ type: 'issue.updated', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', body: 'x' } }), {
    issues: () => issue({ leadSessionId: 's-lead' }),
  })
  assert.equal(decision.mode, 'none')
  assert.equal(decision.reason, 'requirement text edit')
})

test('accepting a requirement wakes nobody', () => {
  // The follower session is retired on acceptance; waking it only resumes a
  // conversation that has nothing left to do.
  const decision = decide(event({ type: 'issue.reviewed', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', verdict: 'accept' } }), {
    issues: () => issue({ state: 'accepted', leadSessionId: 's-lead' }),
  })
  assert.equal(decision.mode, 'none')
  assert.equal(decision.reason, 'acceptance ends the work')
})

test('rejecting a requirement still wakes the follower', () => {
  const decision = decide(event({ type: 'issue.reviewed', subject: { kind: 'issue', id: 'issue-1' }, payload: { issueId: 'issue-1', verdict: 'reject' } }), {
    issues: () => issue({ state: 'in_progress', leadSessionId: 's-lead' }),
  })
  assert.equal(decision.mode, 'reuse')
  assert.equal(decision.sessionId, 's-lead')
})

test('a producer-named target wins over every rule', () => {
  const decision = decide(event({ payload: { wake: { mode: 'reuse', sessionId: 's-x' } } }), {
    rules: [{ id: 'r', when: {}, then: { mode: 'reuse', sessionId: 's-y' } }],
  })
  assert.equal(decision.level, 'L-target')
  assert.equal(decision.sessionId, 's-x')
})

test('a producer cannot name the session that produced the event', () => {
  const decision = decide(event({ payload: { wake: { mode: 'reuse', sessionId: 's-me' }, bySessionId: 's-me' } }), {})
  assert.equal(decision.mode, 'none')
  assert.match(decision.reason, /producing session/)
})

test('task completion returns to the initiator', () => {
  const decision = decide(event({ type: 'task.completed', payload: { taskId: 'task-1' } }), {
    tasks: id => (id === 'task-1' ? task() : undefined),
  })
  assert.equal(decision.level, 'L0')
  assert.equal(decision.sessionId, 's-boss')
})

test('completion with notify:false wakes nobody', () => {
  const decision = decide(event({ type: 'task.completed', payload: { taskId: 'task-1', notify: false } }), {
    tasks: id => (id === 'task-1' ? task() : undefined),
  })
  assert.equal(decision.mode, 'none')
})

test('an event on a task thread goes straight to that task session', () => {
  const decision = decide(event({ subject: { kind: 'task', id: 'task-1' } }), {
    tasks: id => (id === 'task-1' ? task() : undefined),
  })
  assert.equal(decision.level, 'L1')
  assert.equal(decision.sessionId, 's-worker')
})

test('a worker cannot wake itself on its own thread', () => {
  const decision = decide(event({ subject: { kind: 'task', id: 'task-1' }, sourceSessionId: 's-worker' }), {
    tasks: id => (id === 'task-1' ? task() : undefined),
  })
  assert.equal(decision.mode, 'none')
  assert.match(decision.reason, /self trigger/)
})

test('an issue event wakes the issue primary session and skips closed issues', () => {
  const open = decide(event({ subject: { kind: 'issue', id: 'issue-1' } }), { issues: () => issue() })
  assert.equal(open.level, 'L2')
  assert.equal(open.sessionId, 's-main')
  const closed = decide(event({ subject: { kind: 'issue', id: 'issue-1' } }), { issues: () => issue({ state: 'closed' }) })
  assert.equal(closed.mode, 'none')
  assert.match(closed.reason, /closed/)
})

test('rules match on the fields they declare and ignore the rest', () => {
  const rule = { id: 'r1', when: { typePrefix: 'external.', source: 'github', partitionPrefix: 'repo:' }, then: { mode: 'reuse', sessionId: 's-r' } }
  assert.equal(ruleMatches(rule, event()), true)
  assert.equal(ruleMatches(rule, event({ source: 'cron' })), false)
  assert.equal(ruleMatches(rule, event({ type: 'issue.created' })), false)
  assert.equal(ruleMatches({ when: { label: 'urgent' } }, event({ payload: { labels: ['urgent'] } })), true)
  const decision = decide(event(), { rules: [rule] })
  assert.equal(decision.level, 'L3')
  assert.equal(decision.ruleId, 'r1')
})

test('the documented rule spelling matches a partition pattern and uses wake', () => {
  const rule = {
    id: 'docs',
    when: { source: 'github', type: 'external.received', partition: 'issue:*' },
    wake: { mode: 'reuse', sessionId: 's-r' },
  }
  assert.equal(ruleMatches(rule, event({ partition: 'issue:abc' })), true)
  assert.equal(ruleMatches(rule, event({ partition: 'repo:a' })), false)
  const decision = decide(event({ partition: 'issue:abc' }), { rules: [rule] })
  assert.equal(decision.level, 'L3')
  assert.equal(decision.sessionId, 's-r')
})

test('disabled rules are skipped', () => {
  const decision = decide(event(), {
    rules: [{ id: 'off', disabled: true, when: {}, then: { mode: 'reuse', sessionId: 's' } }],
  })
  assert.equal(decision.level, 'L4')
})

test('fresh rules carry their preset', () => {
  const decision = decide(event(), { rules: [{ id: 'f', when: {}, then: { mode: 'fresh', preset: 'reviewer' } }] })
  assert.equal(decision.mode, 'fresh')
  assert.equal(decision.preset, 'reviewer')
})

test('an event nobody claims stays unrouted', () => {
  const decision = decide(event(), {})
  assert.equal(decision.level, 'L4')
  assert.equal(decision.mode, 'none')
  assert.equal(gate(decision, {}).suppressed, 'unrouted')
})

test('quiet hours wrap midnight and ignore malformed ranges', () => {
  const ranges = parseQuietHours(['23:00-07:00', 'nonsense', '12:00-13:00'])
  assert.equal(ranges.length, 2)
  const at = hour => new Date(2026, 0, 1, hour, 30).getTime()
  assert.equal(inQuietHours(at(23), ranges), true)
  assert.equal(inQuietHours(at(3), ranges), true)
  assert.equal(inQuietHours(at(12), ranges), true)
  assert.equal(inQuietHours(at(9), ranges), false)
})

test('gate applies depth, quiet, budget, and concurrency in a stable order', () => {
  const target = { level: 'L2', mode: 'reuse', sessionId: 's' }
  assert.equal(gate(target, { depth: 4, maxDepth: 3, activeWakes: 99 }).suppressed, 'depth')
  assert.equal(gate(target, { now: Date.parse('2026-01-01T23:00:00'), quietRanges: parseQuietHours(['23:00-07:00']) }).suppressed, 'quiet_hours')
  assert.equal(gate(target, { issueWakeCount: 5, perIssueWakeBudget: 5 }).suppressed, 'budget')
  assert.equal(gate(target, { activeWakes: 3, maxConcurrentWakes: 3 }).suppressed, 'concurrency')
  assert.equal(gate(target, {}).suppressed, undefined)
})

test('gate distinguishes a self trigger from an unrouted event', () => {
  assert.equal(gate({ mode: 'none', reason: 'unrouted' }, {}).suppressed, 'unrouted')
  assert.equal(gate({ mode: 'none', reason: 'self trigger on issue session' }, {}).suppressed, 'self_trigger')
})

test('gate skips only the wake budget for a human wake', () => {
  const target = { level: 'L2', mode: 'reuse', sessionId: 's' }
  const spent = { issueWakeCount: 20, perIssueWakeBudget: 20 }
  assert.equal(gate(target, spent).suppressed, 'budget')
  assert.equal(gate(target, { ...spent, skipBudget: true }).suppressed, undefined, 'a human wake is not silenced by the budget')
  assert.equal(gate(target, { ...spent, skipBudget: true, depth: 4, maxDepth: 3 }).suppressed, 'depth')
  assert.equal(gate(target, { ...spent, skipBudget: true, now: Date.parse('2026-01-01T23:00:00'), quietRanges: parseQuietHours(['23:00-07:00']) }).suppressed, 'quiet_hours')
  assert.equal(gate(target, { ...spent, skipBudget: true, activeWakes: 3, maxConcurrentWakes: 3 }).suppressed, 'concurrency')
  assert.equal(gate({ mode: 'none', reason: 'self trigger' }, { ...spent, skipBudget: true }).suppressed, 'self_trigger')
})
