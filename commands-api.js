/**
 * Write-side panel and tool commands: assign, create, close, unblock, review,
 * edit, comment, dispatch and complete. Each appends one event, then drains the
 * pump (a comment drains with `promote: false` so it never starts work).
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { commentEvent, completionEvent, dispatchEvent } from './commands.js'

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(type: string, subjectId: string) => string} deps.commandKey per-call dedupe key.
 * @param {(id: string) => (object|undefined)} deps.getRole one role.
 * @param {(key: string) => (object|undefined)} deps.resolveWorkspace a workspace choice from the panel.
 * @param {(cwd: string) => object} deps.describeWorkspace which project a directory belongs to.
 * @param {() => object} deps.internal the plugin's own api (resolved lazily: it is built after this).
 */
export function createCommands({ runtime, config, emit, commandKey, getRole, resolveWorkspace, describeWorkspace, internal }) {
  return {
    /** Assign a requirement to an agent: pool -> ready, then the queue decides when it starts. */
    async assignIssue({ issueId, assignee, by }) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (typeof assignee !== 'string' || assignee.trim() === '') throw new Error('assignee is required')
      await emit({
        source: 'workbench',
        type: 'issue.assigned',
        dedupeKey: commandKey('issue.assigned', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, assignee: assignee.trim(), by, bySessionId: by },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },
    /** Create a requirement from the panel (a human, not an agent, is the author). */
    async createIssue({ title, body, labels, workspace, assignee, autoAssign }) {
      if (typeof title !== 'string' || title.trim() === '') throw new Error('title is required')
      // An explicitly chosen agent skips the auto-assignment pass: validate it
      // before anything is written so a typo cannot leave a half-created issue.
      const wanted = typeof assignee === 'string' ? assignee.trim() : ''
      if (wanted !== '' && getRole(wanted) === undefined) throw new Error(`no such agent role: ${wanted}`)
      const issueId = `issue-${randomUUID()}`
      // The panel sends a workspace id (or, for a legacy bucket, its path). The
      // chosen workspace also becomes the requirement's cwd, so the session it
      // starts in lives in that project instead of the plugin's own directory.
      const selected = resolveWorkspace(workspace)
      const cwd = selected === undefined ? config.cwd : selected.path
      await emit({
        source: 'panel',
        type: 'issue.created',
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: {
          issueId,
          title: title.trim(),
          body: typeof body === 'string' ? body : '',
          labels: Array.isArray(labels) ? labels : [],
          by: 'human',
          bySessionId: 'human',
          // `false` parks the requirement in the pool: only an explicit
          // assignment moves it, which is what "no agent" in the panel means.
          autoAssign: autoAssign !== false,
          cwd,
          ...(selected === undefined
            ? describeWorkspace(cwd)
            : { workspaceId: selected.id, workspaceTitle: selected.title, workspacePath: selected.path }),
        },
      })
      if (wanted !== '') {
        // Assign in the same pump as the create: the queue then starts it as soon
        // as the chosen role has a slot, instead of waiting for auto-assignment.
        await emit({
          source: 'panel',
          type: 'issue.assigned',
          partition: `issue:${issueId}`,
          subject: { kind: 'issue', id: issueId },
          payload: {
            issueId,
            assignee: wanted,
            by: 'human',
            bySessionId: 'human',
            summary: `指定智能体：${wanted}`,
          },
        })
      }
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },
    /** Human verdict on a submitted requirement. */
    /** Close a requirement: the only way a stuck in-progress item frees its slot. */
    async closeIssue(issueId, note, by) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (issue.state === 'closed') return issue
      await emit({
        source: 'workbench',
        type: 'issue.closed',
        dedupeKey: commandKey('issue.closed', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, by: by ?? 'human', note, summary: '需求已结束' },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },
    /** Clear a block: the requirement returns to where it stopped. */
    async unblockIssue(issueId, note, by) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (issue.state !== 'blocked') return issue
      await emit({
        source: 'workbench',
        type: 'issue.unblocked',
        dedupeKey: commandKey('issue.unblocked', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, by: by ?? 'human', note, summary: '需求已解除阻塞' },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },

    async reviewIssue({ issueId, verdict, by }) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (verdict !== 'accept' && verdict !== 'reject') throw new Error('verdict must be accept or reject')
      await emit({
        source: 'workbench',
        type: 'issue.reviewed',
        dedupeKey: commandKey('issue.reviewed', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        // Acceptance wakes nobody: the work is over and its session is retired.
        // A rejection must reach the follower (or the creator) so work resumes.
        payload: {
          issueId,
          verdict,
          by,
          summary: verdict === 'accept' ? '需求已验收' : '需求被打回',
          ...(verdict === 'reject' ? { wake: { mode: 'reuse', sessionId: issue.leadSessionId ?? undefined } } : {}),
        },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },
    /**
     * Shared write path: rewrite a requirement's own text from the panel.
     * It emits a metadata event, so the state machine, the wake policy and the
     * activity stream all see the edit exactly like any other write.
     */
    async updateIssue({ issueId, title, body }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      if (issue.state === 'closed') throw new Error('cannot edit a closed requirement')
      const nextTitle = typeof title === 'string' ? title.trim() : ''
      const nextBody = typeof body === 'string' ? body : undefined
      if (nextTitle === '' && nextBody === undefined) throw new Error('nothing to update')
      await emit({
        source: 'comment',
        type: 'issue.updated',
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, title: nextTitle, body: nextBody, bySessionId: internal().humanActor },
      })
      await internal().pumpNow({ promote: false })
      return internal().getIssue(issueId)
    },
    /** Shared write path: a comment from a tool or from the panel. */
    async addComment({ issueId, body, actor, bySessionId, state, labels, assignee }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      // Guard before the event is appended: the pump scheduled by `emit` starts on
      // a microtask, so raising the flag afterwards would race it.
      runtime.suppressPromotions += 1
      try {
        const event = await internal().emit(commentEvent({ issueId, body, actor: actor ?? internal().humanActor, bySessionId, state, labels, assignee }))
        await internal().pumpNow({ promote: false })
        return { issueId, commentId: event.event.payload.comment.id, eventId: event.event.id, state: internal().getIssue(issueId)?.state }
      } finally {
        runtime.suppressPromotions -= 1
      }
    },
    /** Shared write path: dispatch from a tool or from the panel. */
    async dispatchTask({ issueId, prompt, mode = 'reuse', preset, sessionId, initiator, bySessionId }) {
      const issue = issueId === undefined ? undefined : internal().getIssue(issueId)
      const target = mode === 'fresh' ? `session-wb-${randomUUID()}` : sessionId ?? issue?.mainSessionId ?? undefined
      const built = dispatchEvent({
        issueId,
        prompt,
        mode,
        preset,
        sessionId: target,
        initiator: initiator ?? { sessionId: bySessionId ?? null, agentId: null },
        bySessionId,
      })
      const emitted = await internal().emit(built.event)
      if (!await runtime.store.flush()) throw new Error('cannot persist task session binding')
      await internal().pumpNow()
      return { taskId: built.taskId, eventId: emitted.event.id, mode, sessionId: target ?? null }
    },
    /** Shared write path: close a task. */
    async completeTask({ taskId, summary, result, bySessionId }) {
      const task = internal().getTask(taskId)
      if (task === undefined) throw new Error(`no such task: ${taskId}`)
      const event = await internal().emit(completionEvent({ taskId, summary, result, bySessionId }))
      await internal().pumpNow()
      return { taskId, eventId: event.event.id, state: internal().getTask(taskId)?.state }
    },
  }
}
