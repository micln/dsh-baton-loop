/**
 * The workbench's state and event model, as definitions rather than history.
 *
 * This module answers four questions for the panel: which states exist and what
 * they mean, which events exist, who produces them (`TRIGGERS`), and who consumes
 * them (`CONSUMERS`). `ISSUE_FLOW` / `TASK_FLOW` are the designed transitions —
 * the move the running code is expected to make, each one validated against
 * `issue.js` in `flows.test.js`. `ISSUE_TRANSITIONS` still tolerates more legal
 * moves for replay and legacy data; they are not part of the designed flow.
 *
 * The drop of the old per-project counters is deliberate: this view describes
 * the machine, not what one project happened to do. `workspace` stays on the
 * input because a future per-project override will merge its definitions here
 * and report `source: 'project'` instead of `'builtin'`.
 *
 * @module dsh-workbench/flows
 */
import { ISSUE_STATES, TASK_STATES } from './issue.js'

export const FLOW_VERSION = 2

/** States of a requirement, in journey order plus its side branches. */
export const ISSUE_FLOW_STATES = Object.freeze([
  Object.freeze({ id: 'pool', initial: true, terminal: false, aliases: Object.freeze(['open']) }),
  Object.freeze({ id: 'ready', terminal: false }),
  Object.freeze({ id: 'in_progress', terminal: false }),
  Object.freeze({ id: 'awaiting_acceptance', terminal: false }),
  Object.freeze({ id: 'accepted', terminal: false, reopenable: true }),
  Object.freeze({ id: 'blocked', terminal: false }),
  Object.freeze({ id: 'closed', terminal: true }),
])

/** States of a dispatched subtask. */
export const TASK_FLOW_STATES = Object.freeze([
  Object.freeze({ id: 'queued', initial: true, terminal: false }),
  Object.freeze({ id: 'running', terminal: false, reserved: true }),
  Object.freeze({ id: 'done', terminal: true }),
  Object.freeze({ id: 'failed', terminal: true }),
  Object.freeze({ id: 'cancelled', terminal: true, reserved: true }),
])

/** Who may write an event. */
export const TRIGGERS = Object.freeze([
  Object.freeze({ id: 'panel', kind: 'human' }),
  Object.freeze({ id: 'agent', kind: 'agent' }),
  Object.freeze({ id: 'queue', kind: 'pump' }),
  Object.freeze({ id: 'sweep', kind: 'pump' }),
  Object.freeze({ id: 'ingress', kind: 'external' }),
  // Auto-review (auto-review.js): reacts to a landed `issue.submitted` and
  // writes `issue.review_requested` / `issue.review_skipped`, like the queue.
  Object.freeze({ id: 'review', kind: 'pump' }),
  // CI linking (ci-link.js): reads a landed `external.received` and writes
  // `issue.linked` / `issue.ci` for the requirement it belongs to.
  Object.freeze({ id: 'ci', kind: 'pump' }),
  // MR linking (mr-link.js): reads a landed `external.received` (PR comments,
  // reviews and new commits) and writes `issue.commented` /
  // `issue.mr_review_requested` for the linked requirement.
  Object.freeze({ id: 'mr', kind: 'pump' }),
])

/** Who reads an event, beyond the generic dead-letter fallback. */
export const CONSUMERS = Object.freeze([
  Object.freeze({ id: 'state', kind: 'write' }),
  Object.freeze({ id: 'wake', kind: 'runtime' }),
  Object.freeze({ id: 'retire', kind: 'runtime' }),
  Object.freeze({ id: 'notify', kind: 'outbound' }),
  Object.freeze({ id: 'recovery', kind: 'runtime' }),
])

/** Bus failure path: three failed deliveries move an event to the dead letter. */
export const DEAD_LETTER = Object.freeze({ id: 'dead', kind: 'fallback' })

/** Types the bus registers but this plugin neither produces nor consumes. */
export const RESERVED_EVENTS = Object.freeze(['agent.idle', 'wake.decided', 'wake.suppressed'])

/** Old state names still folded into their canonical state. */
export const LEGACY_STATE_ALIASES = Object.freeze({ open: 'pool', done: 'accepted' })

/** Sub-states of `in_progress`; not separate workflow states. */
export const ISSUE_PHASES = Object.freeze(['dev', 'test'])

/**
 * The designed requirement lifecycle.
 *
 * `from: []` means the event creates the aggregate. `condition` names the
 * precise situation (why this move, not just which event) and is the key the
 * panel translates. Numbers are the diagram's edge labels.
 */
export const ISSUE_FLOW = Object.freeze([
  Object.freeze({ id: 1, event: 'issue.created', from: Object.freeze([]), to: 'pool', condition: 'create' }),
  Object.freeze({ id: 2, event: 'issue.assigned', from: Object.freeze(['pool']), to: 'ready', condition: 'assign' }),
  Object.freeze({ id: 3, event: 'issue.started', from: Object.freeze(['ready']), to: 'in_progress', condition: 'queue_start' }),
  Object.freeze({ id: 4, event: 'issue.submitted', from: Object.freeze(['in_progress']), to: 'awaiting_acceptance', condition: 'submit' }),
  Object.freeze({ id: 5, event: 'issue.reviewed', from: Object.freeze(['awaiting_acceptance']), to: 'accepted', condition: 'accept' }),
  Object.freeze({ id: 6, event: 'issue.reviewed', from: Object.freeze(['awaiting_acceptance']), to: 'in_progress', condition: 'reject' }),
  Object.freeze({ id: 7, event: 'issue.commented', from: Object.freeze(['accepted']), to: 'in_progress', condition: 'human_comment' }),
  Object.freeze({ id: 8, event: 'task.dispatched', from: Object.freeze(['accepted']), to: 'in_progress', condition: 'new_task' }),
  Object.freeze({ id: 9, event: 'issue.blocked', from: Object.freeze(['pool', 'ready', 'in_progress']), to: 'blocked', condition: 'block' }),
  Object.freeze({ id: 10, event: 'issue.unblocked', from: Object.freeze(['blocked']), to: 'in_progress', condition: 'unblock_resume' }),
  Object.freeze({ id: 11, event: 'issue.unblocked', from: Object.freeze(['blocked']), to: 'ready', condition: 'unblock_queue' }),
  Object.freeze({ id: 12, event: 'issue.closed', from: Object.freeze(['pool', 'ready', 'in_progress', 'blocked', 'awaiting_acceptance', 'accepted']), to: 'closed', condition: 'close' }),
  Object.freeze({ id: 13, event: 'task.dispatched', from: Object.freeze(['pool', 'ready']), to: 'in_progress', condition: 'dispatch' }),
])

/** The designed subtask lifecycle. */
export const TASK_FLOW = Object.freeze([
  Object.freeze({ id: 1, event: 'task.dispatched', from: Object.freeze([]), to: 'queued', condition: 'dispatch_task' }),
  Object.freeze({ id: 2, event: 'task.completed', from: Object.freeze(['queued']), to: 'done', condition: 'complete' }),
  Object.freeze({ id: 3, event: 'task.failed', from: Object.freeze(['queued']), to: 'failed', condition: 'fail' }),
])

/**
 * Every event type the workbench defines, with its producers, consumers and the
 * wake branch that normally handles it.
 *
 * `producers: []` marks a protocol/legacy type: nothing in the panel or tools
 * emits it, but the generic HTTP/bus entry may inject it. `wakeNote` narrows a
 * route where the plain branch would overstate what happens. `optionalPayload`
 * lists payload fields that only some configurations write (`worktree` on
 * `issue.started` exists only under `worktreeMode: 'per-issue'`; the `retire`
 * consumer of accept/close then also removes that worktree when it is clean).
 */
export const EVENT_DEFINITIONS = Object.freeze([
  Object.freeze({ type: 'issue.created', subject: 'issue', producers: Object.freeze(['panel', 'agent', 'ingress']), consumers: Object.freeze(['state', 'wake']), wake: 'issue', wakeNote: 'creator_excluded' }),
  Object.freeze({ type: 'issue.assigned', subject: 'issue', producers: Object.freeze(['panel', 'agent', 'queue']), consumers: Object.freeze(['state', 'wake']), wake: 'issue' }),
  Object.freeze({ type: 'issue.started', subject: 'issue', producers: Object.freeze(['queue']), consumers: Object.freeze(['state', 'wake']), wake: 'producer', optionalPayload: Object.freeze(['worktree', 'stage']) }),
  Object.freeze({ type: 'issue.submitted', subject: 'issue', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake', 'retire', 'notify']), wake: 'issue', wakeNote: 'submitter_not_woken' }),
  Object.freeze({ type: 'issue.reviewed', subject: 'issue', producers: Object.freeze(['panel', 'agent']), consumers: Object.freeze(['state', 'wake', 'retire', 'notify']), wake: 'producer', wakeNote: 'accept_silent' }),
  Object.freeze({ type: 'issue.blocked', subject: 'issue', producers: Object.freeze(['agent', 'queue', 'sweep']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'issue', wakeNote: 'auto_silent' }),
  Object.freeze({ type: 'issue.review_requested', subject: 'issue', producers: Object.freeze(['review']), consumers: Object.freeze(['state', 'wake']), wake: 'producer', wakeNote: 'fresh_reviewer' }),
  Object.freeze({ type: 'issue.review_skipped', subject: 'issue', producers: Object.freeze(['review']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'none' }),
  Object.freeze({ type: 'issue.mr_review_requested', subject: 'issue', producers: Object.freeze(['mr']), consumers: Object.freeze(['wake']), wake: 'producer', wakeNote: 'fresh_reviewer' }),
  Object.freeze({ type: 'issue.machine_reviewed', subject: 'issue', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake', 'retire', 'notify']), wake: 'none', wakeNote: 'machine_silent' }),
  Object.freeze({ type: 'issue.unblocked', subject: 'issue', producers: Object.freeze(['panel', 'agent']), consumers: Object.freeze(['state', 'wake']), wake: 'issue' }),
  // With stages, a continuation also counts one stage round (folded into the state file).
  Object.freeze({ type: 'issue.recovery', subject: 'issue', producers: Object.freeze(['sweep']), consumers: Object.freeze(['state', 'wake', 'recovery']), wake: 'producer', optionalPayload: Object.freeze(['stage']) }),
  // Stages (stages.js, docs/guides/STAGES.md): per-project, no designed move in the
  // built-in lifecycle; their moves are listed under `stageFlow`.
  Object.freeze({ type: 'issue.stage_gate', subject: 'issue', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake']), wake: 'none', wakeNote: 'stage_gate_waits' }),
  Object.freeze({ type: 'issue.stage_advanced', subject: 'issue', producers: Object.freeze(['agent', 'panel']), consumers: Object.freeze(['state', 'wake', 'retire']), wake: 'producer', wakeNote: 'stage_handoff_queue' }),
  Object.freeze({ type: 'issue.stage_rejected', subject: 'issue', producers: Object.freeze(['agent', 'panel']), consumers: Object.freeze(['state', 'wake', 'retire']), wake: 'producer', wakeNote: 'stage_exhausted_blocks' }),
  Object.freeze({ type: 'issue.updated', subject: 'issue', producers: Object.freeze(['panel']), consumers: Object.freeze(['state', 'wake']), wake: 'none' }),
  Object.freeze({ type: 'issue.progress', subject: 'issue', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake']), wake: 'none' }),
  Object.freeze({ type: 'issue.relocated', subject: 'issue', producers: Object.freeze([]), consumers: Object.freeze(['state', 'wake']), wake: 'none' }),
  Object.freeze({ type: 'issue.phase', subject: 'issue', producers: Object.freeze([]), consumers: Object.freeze(['state', 'wake']), wake: 'issue' }),
  Object.freeze({ type: 'issue.state_changed', subject: 'issue', producers: Object.freeze([]), consumers: Object.freeze(['state', 'wake']), wake: 'issue' }),
  Object.freeze({ type: 'issue.closed', subject: 'issue', producers: Object.freeze(['panel']), consumers: Object.freeze(['state', 'wake', 'retire']), wake: 'none', wakeNote: 'closed_silent' }),
  Object.freeze({ type: 'issue.commented', subject: 'issue', producers: Object.freeze(['panel', 'agent', 'mr']), consumers: Object.freeze(['state', 'wake']), wake: 'issue' }),
  Object.freeze({ type: 'task.dispatched', subject: 'task', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake']), wake: 'producer' }),
  Object.freeze({ type: 'task.completed', subject: 'task', producers: Object.freeze(['agent']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'initiator' }),
  Object.freeze({ type: 'task.failed', subject: 'task', producers: Object.freeze(['agent', 'sweep']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'initiator' }),
  Object.freeze({ type: 'task.recovery', subject: 'task', producers: Object.freeze(['sweep']), consumers: Object.freeze(['wake', 'recovery']), wake: 'producer' }),
  Object.freeze({ type: 'issue.linked', subject: 'issue', producers: Object.freeze(['ci', 'agent']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'none', wakeNote: 'link_silent' }),
  Object.freeze({ type: 'issue.ci', subject: 'issue', producers: Object.freeze(['ci']), consumers: Object.freeze(['state', 'wake', 'notify']), wake: 'issue', wakeNote: 'ci_failure_once' }),
  Object.freeze({ type: 'external.received', subject: 'external', producers: Object.freeze(['ingress']), consumers: Object.freeze(['wake']), wake: 'rule' }),
])

/** Every event that a declared transition names, with the moves it causes. */
function effectsFor(definitions, issueFlow, taskFlow) {
  return definitions.map(item => Object.freeze({
    ...item,
    effects: Object.freeze([
      ...issueFlow.filter(edge => edge.event === item.type).map(edge => Object.freeze({ aggregate: 'issue', id: edge.id, from: edge.from, to: edge.to, condition: edge.condition })),
      ...taskFlow.filter(edge => edge.event === item.type).map(edge => Object.freeze({ aggregate: 'task', id: edge.id, from: edge.from, to: edge.to, condition: edge.condition })),
    ]),
  }))
}

const EVENTS = effectsFor(EVENT_DEFINITIONS, ISSUE_FLOW, TASK_FLOW)

/**
 * How a staged requirement moves (only reported when a project defines
 * stages). Each entry names the event, the state before and after, and the
 * stage effect; the folds are in stage-model.js.
 */
export const STAGE_FLOW = Object.freeze([
  Object.freeze({ event: 'issue.started', from: 'ready', to: 'in_progress', stage: 'enter_first' }),
  Object.freeze({ event: 'issue.stage_advanced', from: 'in_progress', to: 'in_progress', stage: 'next_same_session', condition: 'gate_none' }),
  Object.freeze({ event: 'issue.stage_advanced', from: 'in_progress', to: 'ready', stage: 'next_other_bot', condition: 'gate_none_handoff' }),
  Object.freeze({ event: 'issue.stage_gate', from: 'in_progress', to: 'awaiting_acceptance', stage: 'wait_gate', condition: 'gate_reviewer_or_human' }),
  Object.freeze({ event: 'issue.stage_advanced', from: 'awaiting_acceptance', to: 'in_progress', stage: 'next_same_session', condition: 'gate_accept' }),
  Object.freeze({ event: 'issue.stage_advanced', from: 'awaiting_acceptance', to: 'ready', stage: 'next_other_bot', condition: 'gate_accept_handoff' }),
  Object.freeze({ event: 'issue.stage_rejected', from: 'awaiting_acceptance', to: 'in_progress', stage: 'round_plus_one', condition: 'gate_reject' }),
  Object.freeze({ event: 'issue.blocked', from: 'in_progress', to: 'blocked', stage: 'escalate', condition: 'rounds_or_timeout' }),
  Object.freeze({ event: 'issue.submitted', from: 'in_progress', to: 'awaiting_acceptance', stage: 'last_stage_submit' }),
])

/**
 * One project's model definition: the built-in machine, plus the project's
 * stages when `.baton/stages.json` defines some (then `source: 'project'`).
 *
 * @param options - `workspace` key, `now`, and the project's validated `stages`.
 * @returns the payload the `flows` Remote method returns.
 */
export function buildFlows({ workspace = '', now = Date.now(), stages } = {}) {
  const staged = Array.isArray(stages) && stages.length > 0
  return {
    version: FLOW_VERSION,
    source: staged ? 'project' : 'builtin',
    ...(staged ? { stages: stages.map(stage => ({ ...stage, criteria: [...(stage.criteria ?? [])] })), stageFlow: STAGE_FLOW } : {}),
    workspace,
    at: now,
    counts: {
      issueStates: ISSUE_FLOW_STATES.length,
      taskStates: TASK_FLOW_STATES.length,
      events: EVENTS.length,
      triggers: TRIGGERS.length,
      consumers: CONSUMERS.length,
    },
    states: {
      issue: ISSUE_FLOW_STATES.map(state => ({
        ...state,
        // Every defined state must be a state `issue.js` can store.
        defined: ISSUE_STATES.includes(state.id),
      })),
      task: TASK_FLOW_STATES.map(state => ({
        ...state,
        defined: TASK_STATES.includes(state.id),
      })),
    },
    transitions: { issue: ISSUE_FLOW, task: TASK_FLOW },
    triggers: TRIGGERS,
    consumers: CONSUMERS,
    deadLetter: DEAD_LETTER,
    events: EVENTS,
    phases: ISSUE_PHASES,
    aliases: LEGACY_STATE_ALIASES,
    reserved: {
      events: RESERVED_EVENTS,
      states: { issue: [], task: ['running', 'cancelled'] },
    },
  }
}
