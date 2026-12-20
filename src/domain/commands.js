/**
 * Command builders: the one place that knows the payload shape of the two
 * writes a human and an agent share (a comment, a dispatch).
 *
 * Both the tool surface and the Remote surface go through these, so a comment
 * typed in the panel and a comment sent by an agent are byte-identical events.
 *
 * @module dsh-workbench/commands
 */

import { randomUUID } from 'node:crypto'

/** Shared aggregate identity must be unique across machines. */
export function newId(prefix) {
  return `${prefix}-${randomUUID()}`
}

/**
 * Event that appends a comment to an issue.
 * @param options - issue, body, author, and the optional state/label edit.
 * @returns bus event input.
 */
export function commentEvent({ issueId, body, actor, bySessionId, state, labels, assignee, phase, commentId }) {
  return {
    source: 'comment',
    type: 'issue.commented',
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: {
      issueId,
      comment: { id: commentId ?? newId('c'), actor, body },
      state,
      labels,
      assignee,
      phase,
      bySessionId,
    },
  }
}

/**
 * Event that dispatches a task.
 * @param options - prompt, target mode, who dispatched it, and the optional
 *   issue state the dispatch implies (a first task on an accepted requirement
 *   is new work, so the caller reopens it in the same event).
 * @returns bus event input, and the ids the caller has to report back.
 */
export function dispatchEvent({ issueId, prompt, mode, preset, sessionId, initiator, bySessionId, taskId, state }) {
  const id = taskId ?? newId('task')
  return {
    taskId: id,
    event: {
      source: 'dispatch',
      type: 'task.dispatched',
      partition: `task:${id}`,
      subject: { kind: 'task', id },
      payload: {
        taskId: id,
        issueId,
        prompt,
        preset,
        mode,
        sessionId,
        initiator,
        state,
        wake: mode === 'fresh' ? { mode: 'fresh', preset } : { mode: 'reuse', sessionId },
        bySessionId,
      },
    },
  }
}

/** Event that closes a dispatched task. */
export function completionEvent({ taskId, summary, result, bySessionId }) {
  return {
    source: 'dispatch',
    type: result === 'failed' ? 'task.failed' : 'task.completed',
    partition: `task:${taskId}`,
    subject: { kind: 'task', id: taskId },
    payload: { taskId, summary, notify: true, bySessionId },
  }
}
