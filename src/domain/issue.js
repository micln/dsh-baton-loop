/**
 * Issue and task aggregates: pure folds from bus events into snapshots.
 *
 * Apply new local events to the current snapshot. Project state files are the
 * source of truth; shared history must not be replayed over external edits.
 * `node --test` covers the fold alone.
 *
 * @module dsh-workbench/issue
 */
import { foldProgress, rejectionProgress } from './progress.js'
import { foldStage } from './stage-model.js'
import { foldCiLink } from '../integrations/ci-link.js'

/**
 * Requirement lifecycle.
 *
 * pool → ready → in_progress → awaiting_acceptance → accepted → closed
 *                ↓ blocked ↺            ↓ rejected ↺ in_progress
 *
 * `open` and `done` are the pre-journey names kept as aliases so snapshots
 * written by the earlier version still fold and render.
 */
export const ISSUE_STATES = Object.freeze([
  'pool',
  'ready',
  'in_progress',
  'blocked',
  'awaiting_acceptance',
  'accepted',
  'closed',
])

/** States the panel may still meet in older snapshots. */
export const LEGACY_ISSUE_STATES = Object.freeze({ open: 'pool', done: 'accepted' })

/** Task lifecycle. */
export const TASK_STATES = Object.freeze(['queued', 'running', 'done', 'failed', 'cancelled'])

/** Legal issue transitions; anything else is refused, not silently applied. */
export const ISSUE_TRANSITIONS = Object.freeze({
  pool: Object.freeze(['pool', 'ready', 'in_progress', 'blocked', 'closed']),
  ready: Object.freeze(['ready', 'in_progress', 'pool', 'blocked', 'closed']),
  in_progress: Object.freeze(['in_progress', 'ready', 'blocked', 'awaiting_acceptance', 'accepted', 'closed']),
  blocked: Object.freeze(['blocked', 'ready', 'in_progress', 'closed']),
  awaiting_acceptance: Object.freeze(['awaiting_acceptance', 'accepted', 'in_progress', 'closed']),
  accepted: Object.freeze(['accepted', 'in_progress', 'closed']),
  closed: Object.freeze(['closed', 'pool']),
  // legacy names, so an old snapshot can still move forward
  open: Object.freeze(['open', 'pool', 'ready', 'in_progress', 'blocked', 'accepted', 'closed']),
  done: Object.freeze(['done', 'accepted', 'in_progress', 'closed']),
})

/** Legal task transitions. */
export const TASK_TRANSITIONS = Object.freeze({
  queued: Object.freeze(['queued', 'running', 'done', 'failed', 'cancelled']),
  running: Object.freeze(['running', 'done', 'failed', 'cancelled']),
  done: Object.freeze([]),
  failed: Object.freeze([]),
  cancelled: Object.freeze([]),
})

/** Whether `from -> to` is allowed by the given transition table. */
export function canTransition(table, from, to) {
  if (!Array.isArray(table[from])) return false
  return table[from].includes(to)
}

/** Longest accepted criterion text / command, in characters. */
export const MAX_CRITERION_TEXT = 2000
export const MAX_CRITERION_COMMAND = 2000
/** A requirement may carry at most this many acceptance criteria. */
export const MAX_CRITERIA = 20

/** Copy criteria already folded into a snapshot, keeping their ids. */
function copyCriteria(previous) {
  if (!Array.isArray(previous)) return []
  const copied = []
  for (let index = 0; index < previous.length && copied.length < MAX_CRITERIA; index += 1) {
    const item = previous[index]
    if (item === null || typeof item !== 'object') continue
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (text === '') continue
    const entry = {
      id: typeof item.id === 'string' && item.id !== '' ? item.id : `crit-${index + 1}`,
      text: text.slice(0, MAX_CRITERION_TEXT),
    }
    const command = typeof item.command === 'string' ? item.command.trim() : ''
    if (command !== '') entry.command = command.slice(0, MAX_CRITERION_COMMAND)
    copied.push(entry)
  }
  return copied
}

/**
 * Parsed acceptance criteria, tolerant of anything an older caller sent.
 *
 * - `undefined` (or a non-array) keeps the previous list: models that omit the
 *   field must not wipe the criteria a human wrote.
 * - A plain string is one manual criterion.
 * - Ids are reused positionally from `previous`, so editing a list does not
 *   invalidate the evidence that already points at the untouched rows.
 *
 * @param input - raw `criteria` payload from an event or a tool argument.
 * @param previous - criteria already folded into the snapshot.
 * @returns new array; never shares objects with the input.
 */
export function parseCriteria(input, previous = []) {
  if (input === undefined || !Array.isArray(input)) return copyCriteria(previous)
  const base = Array.isArray(previous) ? previous : []
  const parsed = []
  for (let index = 0; index < input.length && parsed.length < MAX_CRITERIA; index += 1) {
    const item = input[index]
    let text = ''
    let command = ''
    if (typeof item === 'string') {
      text = item
    } else if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      if (typeof item.text === 'string') text = item.text
      if (typeof item.command === 'string') command = item.command
    } else {
      continue
    }
    text = text.trim()
    if (text === '') continue
    const previousId = base[index]?.id
    const entry = {
      id: typeof previousId === 'string' && previousId !== '' ? previousId : `crit-${index + 1}`,
      text: text.slice(0, MAX_CRITERION_TEXT),
    }
    command = command.trim()
    if (command !== '') entry.command = command.slice(0, MAX_CRITERION_COMMAND)
    parsed.push(entry)
  }
  return parsed
}

/**
 * One evidence row per criterion. Tolerant like `parseCriteria`: an entry
 * without a usable `criterionId` is dropped, and a mistyped field is omitted
 * rather than silently counted (a string `"0"` exit code must not pass).
 *
 * @param input - raw `evidence` payload from an event or a tool argument.
 * @returns new array of evidence rows.
 */
export function parseEvidence(input) {
  if (!Array.isArray(input)) return []
  const parsed = []
  for (const item of input) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const criterionId = typeof item.criterionId === 'string' ? item.criterionId.trim() : ''
    if (criterionId === '') continue
    const entry = { criterionId }
    const command = typeof item.command === 'string' ? item.command.trim() : ''
    if (command !== '') entry.command = command.slice(0, 2000)
    if (Number.isInteger(item.exitCode)) entry.exitCode = item.exitCode
    if (item.verdict === 'pass' || item.verdict === 'fail') entry.verdict = item.verdict
    if (typeof item.digest === 'string' && item.digest !== '') entry.digest = item.digest.slice(0, 128)
    if (typeof item.excerpt === 'string' && item.excerpt !== '') entry.excerpt = item.excerpt.slice(0, 500)
    if (typeof item.note === 'string' && item.note !== '') entry.note = item.note.slice(0, 1000)
    parsed.push(entry)
  }
  return parsed
}

/**
 * What is still missing before a requirement may be accepted.
 *
 * A criterion with a `command` passes only on a matching evidence row whose
 * `command` (trimmed) equals the criterion's `command` (trimmed) and whose
 * exit code is 0; evidence for a different command neither passes nor fails the
 * criterion. A criterion without a command needs an explicit `verdict`. No
 * criteria at all means no gate: requirements written before this field existed
 * keep their old, evidence-free acceptance path.
 *
 * @param criteria - folded acceptance criteria.
 * @param evidence - folded evidence rows.
 * @returns human-readable gaps; an empty array means "acceptable".
 */
export function acceptanceGaps(criteria, evidence) {
  if (!Array.isArray(criteria) || criteria.length === 0) return []
  const rows = Array.isArray(evidence) ? evidence : []
  const gaps = []
  for (const criterion of criteria) {
    if (criterion === null || typeof criterion !== 'object') continue
    const id = typeof criterion.id === 'string' && criterion.id !== '' ? criterion.id : ''
    if (id === '') continue
    const mine = rows.filter(row => row !== null && typeof row === 'object' && row.criterionId === id)
    const command = typeof criterion.command === 'string' ? criterion.command.trim() : ''
    if (command !== '') {
      const runs = mine.filter(row => typeof row.command === 'string' && row.command.trim() === command)
      if (runs.length === 0) {
        gaps.push(`missing evidence for ${id}`)
        continue
      }
      if (runs.some(row => row.exitCode === 0)) continue
      const failed = runs.find(row => Number.isInteger(row.exitCode))
      if (failed === undefined) {
        // A command row with no usable exit code proves nothing.
        gaps.push(`missing evidence for ${id}`)
        continue
      }
      gaps.push(`criterion ${id} failed (exitCode=${failed.exitCode})`)
      continue
    }
    if (mine.some(row => row.verdict === 'fail')) {
      gaps.push(`criterion ${id} marked failed`)
      continue
    }
    if (!mine.some(row => row.verdict === 'pass')) gaps.push(`missing verdict for ${id}`)
  }
  return gaps
}

/**
 * `issue.started` worktree payload (`{ path, branch, base }`, path relative to
 * the workspace), or undefined when absent or malformed.
 */
export function parseWorktree(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { path, branch, base } = value
  if (![path, branch, base].every(item => typeof item === 'string' && item !== '')) return undefined
  return { path, branch, base }
}

/** An issue with no comments and no tasks. */
export function emptyIssue(id, { title, body, labels, assignee, mainSessionId, by, ts, workspaceId, workspaceTitle, workspacePath, leadSessionId, autoAssign }) {
  return {
    id,
    title,
    body: body ?? '',
    labels: [...(labels ?? [])],
    assignee: assignee ?? null,
    // Whether the automatic assigner may claim this issue. `false` parks it in
    // the pool until a human (or an agent) assigns it explicitly; older events
    // never carried the field, so anything but an explicit `false` means "yes".
    autoAssign: autoAssign !== false,
    mainSessionId: mainSessionId ?? null,
    // The project an issue belongs to. `workspaceId` is the DSH workspace id
    // when the directory is registered, otherwise the issue still carries the
    // path so nothing is lost for an unregistered directory.
    workspaceId: workspaceId ?? null,
    workspaceTitle: workspaceTitle ?? null,
    workspacePath: workspacePath ?? null,
    state: 'pool',
    phase: null,
    leadSessionId: leadSessionId ?? null,
    sessionOrigin: null,
    acceptedBy: null,
    acceptedAt: null,
    acceptedNote: null,
    blockedReason: null,
    blockedAt: null,
    resumeState: null,
    comments: [],
    tasks: [],
    // Acceptance: what must be proven, what was submitted as proof, and who
    // accepted it. Old snapshots fold with these defaults via the screen reads.
    criteria: [],
    evidence: [],
    submittedBy: null,
    acceptedIndependently: null,
    acceptanceOverride: false,
    // Automatic review (auto-review.js) and block triage: who the block waits
    // for (`human` | `agent`), the reviewer session asked for this submission,
    // and the reviewer's verdict when it is only a machine pre-review.
    blockedNeeds: null,
    reviewRequest: null,
    machineReview: null,
    wakeCount: 0,
    createdAt: ts,
    updatedAt: ts,
    createdBy: by ?? null,
  }
}

/** A task in its initial queued state. */
export function emptyTask(id, { issueId, preset, mode, sessionId, sessionOrigin, prompt, initiator, ts }) {
  return {
    id,
    issueId,
    preset: preset ?? null,
    mode,
    sessionId: sessionId ?? null,
    sessionOrigin: sessionOrigin ?? null,
    prompt,
    state: 'queued',
    result: null,
    summary: '',
    initiator: initiator ?? null,
    wakeSeq: 0,
    createdAt: ts,
    updatedAt: ts,
  }
}

/** The machine pre-review a reviewer bot's verdict records. */
function machineReviewOf(payload, ts) {
  return {
    verdict: payload.verdict === 'reject' ? 'reject' : 'accept',
    reviewerSessionId: typeof payload.reviewerSessionId === 'string' ? payload.reviewerSessionId : null,
    at: ts,
    note: typeof payload.note === 'string' && payload.note !== '' ? payload.note.slice(0, 2000) : null,
  }
}

/**
 * Fold one event into an issue snapshot.
 * Unknown events return the snapshot untouched, so a newer producer cannot
 * corrupt an older reader.
 * @param issue - current snapshot or undefined.
 * @param event - bus event.
 * @returns new snapshot (never mutates the input).
 */
export function foldIssue(issue, event) {
  // Stage bookkeeping (stage-model.js) is a no-op for requirements without a stage.
  return foldStage(issue, foldIssueBase(issue, event), event)
}

function foldIssueBase(issue, event) {
  const { type, payload } = event
  const ts = event.ts
  if (type === 'issue.created') {
    const created = {
      ...emptyIssue(payload.issueId, {
        title: payload.title,
        body: payload.body,
        labels: payload.labels,
        assignee: payload.assignee,
        mainSessionId: payload.mainSessionId,
        autoAssign: payload.autoAssign,
        workspaceId: payload.workspaceId,
        workspaceTitle: payload.workspaceTitle,
        workspacePath: payload.workspacePath,
        by: payload.by,
        ts,
      }),
      criteria: parseCriteria(payload.criteria),
      createdAt: ts,
      updatedAt: ts,
    }
    // Explicit per-requirement choice recorded at creation: true creates a
    // worktree at start, false works on the current branch. Absent keeps the
    // historical behaviour (the project worktreeMode setting decides).
    return typeof payload.useWorktree === 'boolean'
      ? { ...created, useWorktree: payload.useWorktree }
      : created
  }
  if (issue === undefined) return issue

  if (type === 'issue.commented') {
    const comments = payload.comment === undefined ? issue.comments : [
      ...issue.comments,
      {
        id: payload.comment.id,
        actor: payload.comment.actor,
        body: payload.comment.body,
        ts,
        seq: event.seq,
      },
    ]
    const requested = LEGACY_ISSUE_STATES[payload.state] ?? payload.state
    const state = requested !== undefined && canTransition(ISSUE_TRANSITIONS, issue.state, requested)
      ? requested
      : issue.state
    // Moving out of `accepted` invalidates the verdict (a human comment reopens
    // the requirement); the event log still records when it happened.
    const settled = state === 'accepted' || state === 'done'
    return {
      ...issue,
      comments,
      state,
      acceptedBy: settled ? issue.acceptedBy : null,
      acceptedAt: settled ? issue.acceptedAt : null,
      acceptedNote: settled ? issue.acceptedNote ?? null : null,
      phase: issue.state === 'in_progress' && (payload.phase === 'dev' || payload.phase === 'test') ? payload.phase : issue.phase,
      assignee: payload.assignee === undefined ? issue.assignee : payload.assignee,
      labels: payload.labels === undefined ? issue.labels : [...payload.labels],
      wakeCount: issue.wakeCount + (payload.wake === true ? 1 : 0),
      updatedAt: ts,
    }
  }
  if (type === 'issue.assigned') {
    const assignee = typeof payload.assignee === 'string' && payload.assignee !== '' ? payload.assignee : issue.assignee
    const state = issue.state === 'pool' || issue.state === 'open' ? 'ready' : issue.state
    return { ...issue, assignee, state, updatedAt: ts }
  }
  if (type === 'issue.started') {
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, 'in_progress')) return issue
    return {
      ...issue,
      state: 'in_progress',
      phase: payload.phase ?? 'dev',
      leadSessionId: payload.sessionId ?? issue.leadSessionId,
      sessionOrigin: payload.sessionOrigin ?? (payload.sessionId && payload.sessionId !== issue.leadSessionId ? null : issue.sessionOrigin ?? null),
      assignee: payload.assignee ?? issue.assignee,
      // Only present when the project runs `worktreeMode: 'per-issue'`; the key
      // stays absent otherwise so existing records are unchanged.
      ...(parseWorktree(payload.worktree) === undefined ? {} : { worktree: parseWorktree(payload.worktree) }),
      updatedAt: ts,
    }
  }
  if (type === 'issue.phase') {
    if (issue.state !== 'in_progress') return issue
    return { ...issue, phase: payload.phase === 'test' ? 'test' : 'dev', updatedAt: ts }
  }
  if (type === 'issue.blocked') {
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, 'blocked')) return issue
    return {
      ...issue,
      state: 'blocked',
      blockedReason: typeof payload.reason === 'string' ? payload.reason : '',
      blockedNeeds: payload.needs === 'agent' ? 'agent' : 'human',
      blockedAt: ts,
      // Remember where to resume: a blocked requirement goes back to the step it
      // was interrupted at, which is `in_progress` when it already had a session.
      // A second block on an already-blocked requirement must keep the first
      // answer: overwriting it with 'blocked' lost the real resume point and the
      // requirement came back to the queue instead of its session.
      resumeState: issue.state === 'blocked' ? issue.resumeState ?? 'ready' : issue.state,
      updatedAt: ts,
    }
  }
  // Bookkeeping only: the progress record never moves state or `updatedAt`.
  if (type === 'issue.progress') return foldProgress(issue, event)
  if (type === 'issue.relocated') {
    // A requirement's project is metadata, not a state step: relocating must not
    // change its state, and it must never wake anyone.
    const workspaceId = typeof payload.workspaceId === 'string' && payload.workspaceId !== ''
      ? payload.workspaceId
      : issue.workspaceId
    const workspaceTitle = typeof payload.workspaceTitle === 'string' && payload.workspaceTitle !== ''
      ? payload.workspaceTitle
      : issue.workspaceTitle
    const workspacePath = typeof payload.workspacePath === 'string' && payload.workspacePath !== ''
      ? payload.workspacePath
      : issue.workspacePath
    return { ...issue, workspaceId, workspaceTitle, workspacePath, updatedAt: ts }
  }
  if (type === 'issue.updated') {
    // Editing the card is metadata: state, assignee and the comment stream stay
    // as they are, and nobody is woken for a typo fix. An empty title keeps the
    // current one, so a caller that only rewrites the body cannot wipe the title.
    const title = typeof payload.title === 'string' ? payload.title.trim() : ''
    const body = typeof payload.body === 'string' ? payload.body : undefined
    const rewritten = payload.criteria !== undefined
    if (title === '' && body === undefined && !rewritten) return issue
    // Evidence points at the *old* wording: once the criteria change, no
    // submitted proof can be trusted against the new list.
    const criteria = rewritten ? parseCriteria(payload.criteria, issue.criteria) : issue.criteria
    return {
      ...issue,
      title: title === '' ? issue.title : title,
      body: body === undefined ? issue.body : body,
      ...(rewritten ? { criteria, evidence: [] } : {}),
      updatedAt: ts,
    }
  }
  if (type === 'issue.unblocked') {
    if (issue.state !== 'blocked') return issue
    // `resumeState` is where the block interrupted it. A requirement that never
    // started goes back to the queue instead of jumping into work: the queue is
    // the thing that decides when it starts.
    const target = issue.resumeState === 'in_progress' ? 'in_progress' : 'ready'
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, target)) return issue
    return {
      ...issue,
      state: target,
      blockedReason: null,
      blockedNeeds: null,
      blockedAt: null,
      resumeState: null,
      updatedAt: ts,
    }
  }
  if (type === 'issue.submitted') {
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, 'awaiting_acceptance')) return issue
    return {
      ...issue,
      state: 'awaiting_acceptance',
      phase: null,
      evidence: parseEvidence(payload.evidence),
      submittedBy: payload.by ?? null,
      // A new submission is a new thing to review.
      machineReview: null,
      // A reviewer opened for an earlier submission is stale. Its session is
      // retired from the event payload; the tombstone check refuses late input.
      reviewRequest: null,
      updatedAt: ts,
    }
  }
  if (type === 'issue.reviewed') {
    const accept = payload.verdict === 'accept'
    const next = accept ? 'accepted' : 'in_progress'
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, next)) return issue
    return {
      ...issue,
      state: next,
      acceptedBy: accept ? (payload.by ?? 'human') : null,
      acceptedAt: accept ? ts : null,
      // The reviewer's note stays readable after acceptance; a rejection keeps
      // its note on the progress record below.
      acceptedNote: accept
        ? (typeof payload.note === 'string' && payload.note.trim() !== '' ? payload.note.trim().slice(0, 2000) : null)
        : null,
      // Who judged it and how: a verdict from neither the owner nor the
      // submitter is the independent review the contract asks for. A rejection
      // clears the flag; `submittedBy` stays as history.
      acceptedIndependently: accept ? payload.independent === true : null,
      acceptanceOverride: accept ? payload.override === true : false,
      // A rejection keeps its note on the progress record (latest one only).
      ...(accept ? {} : { progress: rejectionProgress(issue, payload, ts) }),
      ...(payload.machine === true ? { machineReview: machineReviewOf(payload, ts) } : {}),
      reviewRequest: null,
      updatedAt: ts,
    }
  }
  if (type === 'issue.review_requested' || type === 'issue.review_skipped') {
    if (issue.state !== 'awaiting_acceptance') return issue
    const requested = type === 'issue.review_requested'
    return {
      ...issue,
      reviewRequest: {
        status: requested ? 'requested' : 'skipped',
        roleId: typeof payload.roleId === 'string' ? payload.roleId : null,
        sessionId: requested && typeof payload.sessionId === 'string' ? payload.sessionId : null,
        submittedEventId: typeof payload.submittedEventId === 'string' ? payload.submittedEventId : null,
        ...(requested ? {} : { reason: typeof payload.reason === 'string' ? payload.reason : null }),
        at: ts,
      },
      updatedAt: ts,
    }
  }
  // A new MR head asked for a read-only review (mr-link.js). Bookkeeping like
  // issue.linked: it does not move the state or updatedAt; the record lets the
  // dispatcher drop a request superseded by a newer commit or a settled issue.
  if (type === 'issue.mr_review_requested') {
    if (issue.state !== 'in_progress' && issue.state !== 'awaiting_acceptance') return issue
    return {
      ...issue,
      mrReview: {
        status: 'requested',
        roleId: typeof payload.roleId === 'string' ? payload.roleId : null,
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
        headSha: typeof payload.headSha === 'string' ? payload.headSha : null,
        at: ts,
      },
    }
  }
  // A reviewer bot's accept while a human keeps the final verdict: recorded,
  // the state stays `awaiting_acceptance`.
  if (type === 'issue.machine_reviewed') {
    if (issue.state !== 'awaiting_acceptance') return issue
    return { ...issue, machineReview: machineReviewOf(payload, ts), reviewRequest: null, updatedAt: ts }
  }
  // Closing is how a stuck requirement releases its agent's slot: without it an
  // in-progress requirement that never gets submitted blocks the queue forever.
  if (type === 'issue.closed') {
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, 'closed')) return issue
    return {
      ...issue,
      reviewRequest: null,
      state: 'closed',
      closedBy: payload.by ?? 'human',
      closedAt: ts,
      closedNote: typeof payload.note === 'string' && payload.note !== '' ? payload.note : null,
      updatedAt: ts,
    }
  }
  if (type === 'issue.state_changed') {
    if (!canTransition(ISSUE_TRANSITIONS, issue.state, payload.state)) return issue
    return { ...issue, state: payload.state, updatedAt: ts }
  }
  if (type === 'issue.linked' || type === 'issue.ci') return foldCiLink(issue, event) // bookkeeping: ci-link.js
  if (type === 'task.dispatched') {
    // A dispatch may name the issue state it implies: handing work out after
    // acceptance reopens the requirement. The caller supplies that state because
    // only it knows this is new work rather than a late receipt; the event log
    // records it, so a replay reproduces the same state.
    const implied = payload.state !== undefined && canTransition(ISSUE_TRANSITIONS, issue.state, payload.state)
      ? payload.state
      : issue.state === 'open' || issue.state === 'pool' || issue.state === 'ready' ? 'in_progress' : issue.state
    // Leaving `accepted` invalidates the old verdict; the event log keeps it.
    const accepted = implied === 'accepted' || implied === 'done'
    return {
      ...issue,
      tasks: [...issue.tasks, payload.taskId],
      state: implied,
      acceptedBy: accepted ? issue.acceptedBy : null,
      acceptedAt: accepted ? issue.acceptedAt : null,
      acceptedNote: accepted ? issue.acceptedNote ?? null : null,
      updatedAt: ts,
    }
  }
  return issue
}

/**
 * Fold one event into a task snapshot.
 * @param task - current snapshot or undefined.
 * @param event - bus event.
 * @returns new snapshot, or undefined when the event does not concern it.
 */
export function foldTask(task, event) {
  const { type, payload } = event
  if (type === 'task.dispatched') {
    if (task !== undefined) return task
    return emptyTask(payload.taskId, {
      issueId: payload.issueId,
      preset: payload.preset,
      mode: payload.mode,
      sessionId: payload.sessionId,
      sessionOrigin: payload.sessionOrigin,
      prompt: payload.prompt,
      initiator: payload.initiator,
      ts: event.ts,
    })
  }
  if (task === undefined) return task
  if (type === 'task.completed' || type === 'task.failed') {
    const next = type === 'task.completed' ? 'done' : 'failed'
    if (!canTransition(TASK_TRANSITIONS, task.state, next)) return task
    return {
      ...task,
      state: next,
      result: type === 'task.completed' ? 'done' : 'failed',
      summary: payload.summary ?? '',
      updatedAt: event.ts,
    }
  }
  if (payload?.taskId !== undefined && payload.taskId !== task.id) return task
  return task
}

/**
 * Rebuild an issue snapshot from scratch by replaying its events.
 * Used by tests and by the audit view to prove the projection and the log agree.
 * @param events - events of one issue, oldest first.
 * @returns final snapshot.
 */
export function replayIssue(events) {
  let issue
  for (const event of events) issue = foldIssue(issue, event)
  return issue
}

/** Rebuild a task snapshot from scratch by replaying its events. */
export function replayTask(events) {
  let task
  for (const event of events) task = foldTask(task, event)
  return task
}

/** Comment tail of an issue, newest last. */
export function commentTail(issue, limit = 20) {
  if (issue === undefined) return []
  return issue.comments.slice(Math.max(0, issue.comments.length - limit))
}
