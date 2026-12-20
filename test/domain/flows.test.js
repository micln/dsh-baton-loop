import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { EVENT_TYPES } from '../../src/domain/bus.js'
import {
  ISSUE_STATES,
  ISSUE_TRANSITIONS,
  TASK_STATES,
  TASK_TRANSITIONS,
  canTransition,
  emptyIssue,
  emptyTask,
  foldIssue,
  foldTask,
} from '../../src/domain/issue.js'
import {
  CONSUMERS,
  EVENT_DEFINITIONS,
  ISSUE_FLOW,
  LEGACY_STATE_ALIASES,
  RESERVED_EVENTS,
  TASK_FLOW,
  TRIGGERS,
  buildFlows,
} from '../../src/domain/flows.js'

/**
 * The relations tab is a design document, not an event-log summary. These tests
 * keep that document honest: every designed move must be a legal transition and
 * must actually be produced by folding the event; every event/trigger/consumer
 * named has a definition; and the catalog covers what the state machine and the
 * bus know.
 */

const probeIssue = (state, payload = {}, extra = {}) => {
  const base = emptyIssue('flow-issue', { title: 'probe', mainSessionId: 'flow-main', by: 'flow', ts: 0 })
  return { ...base, state, resumeState: null, ...extra, state, ...(extra.resumeState === undefined ? {} : { resumeState: extra.resumeState }) }
}

const ISSUE_CASES = {
  1: { from: [], payload: { issueId: 'flow-issue', title: 'probe', by: 'human' } },
  2: { from: ['pool'], payload: { issueId: 'flow-issue', assignee: 'bot' } },
  3: { from: ['ready'], payload: { issueId: 'flow-issue', sessionId: 'flow-session', phase: 'dev' } },
  4: { from: ['in_progress'], payload: { issueId: 'flow-issue' } },
  5: { from: ['awaiting_acceptance'], payload: { issueId: 'flow-issue', verdict: 'accept', by: 'human' } },
  6: { from: ['awaiting_acceptance'], payload: { issueId: 'flow-issue', verdict: 'reject', by: 'human' } },
  7: { from: ['accepted'], payload: { issueId: 'flow-issue', state: 'in_progress', comment: { id: 'c1', actor: 'human', body: 'again' } } },
  8: { from: ['accepted'], payload: { issueId: 'flow-issue', taskId: 'flow-task', state: 'in_progress' } },
  9: { from: ['pool', 'ready', 'in_progress'], payload: { issueId: 'flow-issue', reason: 'probe' } },
  10: { from: ['blocked'], resumeState: 'in_progress', payload: { issueId: 'flow-issue' } },
  11: { from: ['blocked'], payload: { issueId: 'flow-issue' } },
  12: { from: ['pool', 'ready', 'in_progress', 'blocked', 'awaiting_acceptance', 'accepted'], payload: { issueId: 'flow-issue', by: 'human' } },
  13: { from: ['pool', 'ready'], payload: { issueId: 'flow-issue', taskId: 'flow-task' } },
}

const TASK_CASES = {
  1: { from: [], payload: { taskId: 'flow-task', issueId: 'flow-issue', prompt: 'probe', mode: 'reuse' } },
  2: { from: ['queued'], payload: { taskId: 'flow-task', summary: '' } },
  3: { from: ['queued'], payload: { taskId: 'flow-task', summary: '' } },
}

function eventOf(edge, payload) {
  return {
    id: 'flow-event',
    seq: 0,
    ts: 1,
    type: edge.event,
    subject: { kind: edge.event.startsWith('task.') ? 'task' : 'issue', id: 'flow-issue' },
    payload,
  }
}

test('every designed issue move is legal and actually lands where the drawing says', () => {
  for (const edge of ISSUE_FLOW) {
    const probe = ISSUE_CASES[edge.id]
    assert.ok(probe !== undefined, `move #${edge.id} has a probe`)
    assert.deepEqual(probe.from, edge.from, `probe for #${edge.id} starts from the declared states`)
    for (const from of edge.from) {
      assert.equal(canTransition(ISSUE_TRANSITIONS, from, edge.to), true, `${from} -> ${edge.to} (${edge.event}) is legal`)
      const next = foldIssue(probeIssue(from, probe.payload, { resumeState: probe.resumeState }), eventOf(edge, probe.payload))
      assert.equal(next.state, edge.to, `${edge.event} moves ${from} to ${edge.to}`)
    }
    if (edge.from.length === 0) {
      const next = foldIssue(undefined, eventOf(edge, probe.payload))
      assert.equal(next.state, edge.to, `${edge.event} creates the state ${edge.to}`)
    }
  }
})

test('every designed subtask move is legal and reproducible', () => {
  for (const edge of TASK_FLOW) {
    const probe = TASK_CASES[edge.id]
    assert.deepEqual(probe.from, edge.from, `probe for task #${edge.id}`)
    for (const from of edge.from) {
      assert.equal(canTransition(TASK_TRANSITIONS, from, edge.to), true)
      const base = { ...emptyTask('flow-task', { issueId: 'flow-issue', mode: 'reuse', prompt: 'probe', ts: 0 }), state: from }
      assert.equal(foldTask(base, eventOf(edge, probe.payload)).state, edge.to)
    }
    if (edge.from.length === 0) {
      assert.equal(foldTask(undefined, eventOf(edge, probe.payload)).state, edge.to)
    }
  }
})

test('states, triggers and consumers are all defined consistently', () => {
  const model = buildFlows()
  assert.equal(model.counts.issueStates, model.states.issue.length)
  assert.equal(model.counts.taskStates, model.states.task.length)
  assert.equal(model.counts.events, model.events.length)
  assert.equal(model.counts.triggers, TRIGGERS.length)
  assert.equal(model.counts.consumers, CONSUMERS.length)
  assert.equal(model.version, 2)
  assert.equal(model.source, 'builtin')

  for (const state of model.states.issue) {
    assert.ok(ISSUE_STATES.includes(state.id), `${state.id} is a real issue state`)
    assert.equal(state.defined, true)
  }
  for (const state of model.states.task) {
    assert.ok(TASK_STATES.includes(state.id), `${state.id} is a real task state`)
    assert.equal(state.defined, true)
  }
  const reservedTasks = model.states.task.filter(state => state.reserved === true).map(state => state.id)
  assert.deepEqual(reservedTasks.sort(), ['cancelled', 'running'])
  assert.deepEqual(model.aliases, LEGACY_STATE_ALIASES)
  assert.ok(model.states.issue.find(state => state.id === 'pool').aliases.includes('open'))
})

test('every event names real triggers and consumers, and every effect has a move', () => {
  const triggerIds = new Set(TRIGGERS.map(item => item.id))
  const consumerIds = new Set(CONSUMERS.map(item => item.id))
  const moves = new Set([...ISSUE_FLOW, ...TASK_FLOW].map(edge => edge.id))
  const effects = new Map(buildFlows().events.map(item => [item.type, item.effects]))
  const wakeTokens = new Set(['producer', 'initiator', 'task', 'issue', 'rule', 'none'])
  for (const item of EVENT_DEFINITIONS) {
    for (const id of item.producers) assert.ok(triggerIds.has(id), `${item.type} producer ${id}`)
    for (const id of item.consumers) assert.ok(consumerIds.has(id), `${item.type} consumer ${id}`)
    assert.ok(wakeTokens.has(item.wake), `${item.type} wake token ${item.wake}`)
    for (const effect of effects.get(item.type)) assert.ok(moves.has(effect.id), `${item.type} effect #${effect.id}`)
  }
  // A transition must only name events the catalog defines.
  const types = new Set(EVENT_DEFINITIONS.map(item => item.type))
  for (const edge of [...ISSUE_FLOW, ...TASK_FLOW]) assert.ok(types.has(edge.event), `${edge.event} is defined`)
})

test('the catalog covers the state machine, policy and bus types', () => {
  const typed = new Set(EVENT_DEFINITIONS.map(item => item.type))
  const sources = ['issue.js', 'policy.js']
    .map(file => readFileSync(new URL(`../../src/domain/${file}`, import.meta.url), 'utf8'))
    .join('\n')
  const seen = new Set([...sources.matchAll(/'(?:issue|task)\.[a-z_]+'/g)].map(match => match[0].slice(1, -1)))
  for (const type of seen) assert.ok(typed.has(type), `catalog is missing ${type}`)
  const reserved = new Set(RESERVED_EVENTS)
  for (const type of EVENT_TYPES) {
    assert.ok(typed.has(type) || reserved.has(type), `bus type ${type} is either defined or explicitly reserved`)
  }
  // Protocol-only types: the generic entry may inject them, nothing emits them.
  const protocolOnly = EVENT_DEFINITIONS.filter(item => item.producers.length === 0).map(item => item.type).sort()
  assert.deepEqual(protocolOnly, ['issue.phase', 'issue.relocated', 'issue.state_changed'])
  // The generic entry can inject anything; the catalog must not claim a producer
  // for a type no code path writes.
  assert.deepEqual(RESERVED_EVENTS, ['agent.idle', 'wake.decided', 'wake.suppressed'])
})

test('the model carries effects and reserved types for the panel', () => {
  const model = buildFlows({ workspace: 'ws-a' })
  assert.equal(model.workspace, 'ws-a')
  const reviewed = model.events.find(item => item.type === 'issue.reviewed')
  assert.deepEqual(reviewed.effects.map(effect => `${effect.aggregate}:${effect.condition}:${effect.to}`).sort(), [
    'issue:accept:accepted',
    'issue:reject:in_progress',
  ])
  const dispatched = model.events.find(item => item.type === 'task.dispatched')
  assert.equal(dispatched.effects.filter(effect => effect.aggregate === 'issue').length, 2)
  assert.equal(dispatched.effects.filter(effect => effect.aggregate === 'task').length, 1)
  assert.deepEqual(model.reserved.events, RESERVED_EVENTS)
  assert.deepEqual(model.deadLetter, { id: 'dead', kind: 'fallback' })
  assert.deepEqual(model.phases, ['dev', 'test'])
})

test('auto-review events record review state without moving the requirement', () => {
  const model = buildFlows()
  for (const type of ['issue.review_requested', 'issue.review_skipped', 'issue.machine_reviewed']) {
    const definition = model.events.find(item => item.type === type)
    assert.ok(definition, `${type} is defined`)
    assert.equal(definition.effects.length, 0, `${type} has no designed state move`)
  }
  assert.ok(model.triggers.some(trigger => trigger.id === 'review'))
  const waiting = probeIssue('awaiting_acceptance')
  const requested = foldIssue(waiting, { id: 'e1', seq: 1, ts: 5, type: 'issue.review_requested', payload: { issueId: 'flow-issue', roleId: 'verifier', sessionId: 's-r', submittedEventId: 'e0' } })
  assert.equal(requested.state, 'awaiting_acceptance')
  assert.deepEqual(requested.reviewRequest, { status: 'requested', roleId: 'verifier', sessionId: 's-r', submittedEventId: 'e0', at: 5 })
  const reviewed = foldIssue(requested, { id: 'e2', seq: 2, ts: 6, type: 'issue.machine_reviewed', payload: { issueId: 'flow-issue', verdict: 'accept', reviewerSessionId: 's-r', note: 'ok' } })
  assert.equal(reviewed.state, 'awaiting_acceptance')
  assert.deepEqual(reviewed.machineReview, { verdict: 'accept', reviewerSessionId: 's-r', at: 6, note: 'ok' })
  const blocked = foldIssue(probeIssue('in_progress'), { id: 'e3', seq: 3, ts: 7, type: 'issue.blocked', payload: { issueId: 'flow-issue', reason: 'subtask', needs: 'agent' } })
  assert.equal(blocked.blockedNeeds, 'agent')
})

test('optional payload fields are declared and fold into the requirement', () => {
  const declared = EVENT_DEFINITIONS.filter(item => item.optionalPayload !== undefined)
    .map(item => `${item.type}:${item.optionalPayload.join(',')}`)
  assert.deepEqual(declared, ['issue.started:worktree,stage', 'issue.recovery:stage'])
  const worktree = { path: '.baton/worktrees/flow-issue', branch: 'baton/flow-issue', base: 'abc123' }
  const edge = ISSUE_FLOW.find(item => item.event === 'issue.started')
  const started = foldIssue(probeIssue('ready'), eventOf(edge, { ...ISSUE_CASES[3].payload, worktree }))
  assert.deepEqual(started.worktree, worktree)
  const plain = foldIssue(probeIssue('ready'), eventOf(edge, ISSUE_CASES[3].payload))
  assert.equal(Object.hasOwn(plain, 'worktree'), false, 'without the field the record keeps its old keys')
  // Removal rides the existing retire consumer of accept/close.
  for (const type of ['issue.reviewed', 'issue.closed']) {
    assert.ok(EVENT_DEFINITIONS.find(item => item.type === type).consumers.includes('retire'))
  }
})

test('CI linking: issue.linked / issue.ci are bookkeeping written by the ci trigger', () => {
  const model = buildFlows()
  assert.ok(model.triggers.some(trigger => trigger.id === 'ci'))
  for (const type of ['issue.linked', 'issue.ci']) {
    const definition = model.events.find(item => item.type === type)
    assert.ok(definition.producers.includes('ci'), `${type} comes from the ci trigger`)
    assert.ok(definition.consumers.includes('notify'))
    assert.equal(definition.effects.length, 0, `${type} has no designed state move`)
    const folded = foldIssue(probeIssue('in_progress'), { id: 'e1', seq: 1, ts: 9, type, payload: { issueId: 'flow-issue', pr: { url: 'https://pr/1', state: 'merged' }, run: { name: 't', conclusion: 'failure' } } })
    assert.equal(folded.state, 'in_progress')
  }
  assert.equal(model.events.find(item => item.type === 'issue.ci').wakeNote, 'ci_failure_once')
})
