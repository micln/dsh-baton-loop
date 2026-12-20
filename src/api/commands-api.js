/**
 * Write-side panel and tool commands: assign, create, close, unblock, review,
 * edit, comment, dispatch and complete. Each appends one event, then drains the
 * pump (a comment drains with `promote: false` so it never starts work).
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { randomUUID } from 'node:crypto'
import { commentEvent, completionEvent, dispatchEvent } from '../domain/commands.js'
import { acceptanceGaps, parseCriteria } from '../domain/issue.js'
import { machineReviewRoute, reviewerSessionKey } from '../runtime/auto-review.js'
import { ciGaps, prOf } from '../integrations/ci-link.js'
import { clip, progressPatch, readProgress, PROGRESS_REJECTION_LIMIT } from '../domain/progress.js'

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config normalized plugin config.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(type: string, subjectId: string) => string} deps.commandKey per-call dedupe key.
 * @param {(id: string) => (object|undefined)} deps.getRole one role (bot).
 * @param {() => object[]} deps.listRoles every saved bot, for error messages.
 * @param {() => Promise<(string[]|null)>} deps.listPresets host agent preset ids, or null when the host does not report them.
 * @param {(sessionId: string, roleId: (string|null)) => void} deps.bindRole persist a bot binding on a session.
 * @param {(key: string) => (object|undefined)} deps.resolveWorkspace a workspace choice from the panel.
 * @param {(cwd: string) => object} deps.describeWorkspace which project a directory belongs to.
 * @param {() => object} deps.internal the plugin's own api (resolved lazily: it is built after this).
 * @param {(issue: object, key: string) => unknown} [deps.knob] one setting for one requirement (project layer first).
 * @param {{gated: Function, decide: Function}} [deps.stageGate] stage gates (stages.js): a verdict on a requirement waiting at one goes there.
 */
export function createCommands({ runtime, config, emit, commandKey, getRole, listRoles, listPresets, bindRole, resolveWorkspace, describeWorkspace, internal, knob = (_issue, key) => config[key], stageGate }) {
  /**
   * A human restarting work (assign / unblock) hands out a fresh autonomous wake
   * budget. Without this a requirement that once spent `perIssueWakeBudget` can
   * never be woken again: every later event is dropped as `budget`, which looks
   * exactly like a stuck "in progress" requirement with an idle session.
   */
  async function resetWakeBudget(issueId) {
    runtime.store.put('meta', `budget:${issueId}`, { value: 0 })
    if (!await runtime.store.flush()) throw new Error('cannot reset the wake budget')
  }

  return {
    /** Give a requirement a fresh autonomous wake budget (shared by panel/tool paths). */
    resetWakeBudget,
    /** Assign a requirement to an agent: pool -> ready, then the queue decides when it starts. */
    async assignIssue({ issueId, assignee, by }) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (typeof assignee !== 'string' || assignee.trim() === '') throw new Error('assignee is required')
      if (getRole(assignee.trim())?.disabled === true) throw new Error(`bot is disabled: ${assignee.trim()}`)
      await resetWakeBudget(issueId)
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
    async createIssue({ title, body, labels, workspace, assignee, autoAssign, criteria, useWorktree }) {
      if (typeof title !== 'string' || title.trim() === '') throw new Error('title is required')
      // An explicitly chosen agent skips the auto-assignment pass: validate it
      // before anything is written so a typo cannot leave a half-created issue.
      const wanted = typeof assignee === 'string' ? assignee.trim() : ''
      if (wanted !== '' && getRole(wanted) === undefined) throw new Error(`no such agent role: ${wanted}`)
      if (wanted !== '' && getRole(wanted)?.disabled === true) throw new Error(`bot is disabled: ${wanted}`)
      const parsedCriteria = parseCriteria(criteria)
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
          // An empty list is not written: old readers and old snapshots then
          // behave exactly as before (no criteria, no acceptance gate).
          ...(parsedCriteria.length > 0 ? { criteria: parsedCriteria } : {}),
          // Per-requirement worktree choice; omitted means "follow the project
          // worktreeMode setting", so records without it keep their old meaning.
          ...(typeof useWorktree === 'boolean' ? { useWorktree } : {}),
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
      const who = by ?? internal().humanActor
      const previousReviewerSessionId = issue.reviewRequest?.sessionId
      await emit({
        source: 'workbench',
        type: 'issue.closed',
        dedupeKey: commandKey('issue.closed', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: {
          issueId,
          by: who,
          bySessionId: who === internal().humanActor ? internal().humanActor : undefined,
          note,
          ...(typeof previousReviewerSessionId === 'string' && previousReviewerSessionId !== ''
            ? { previousReviewerSessionId }
            : {}),
          summary: '需求已结束',
        },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },
    /** Clear a block: the requirement returns to where it stopped. */
    async unblockIssue(issueId, note, by, bySessionId) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (issue.state !== 'blocked') return issue
      const who = by ?? internal().humanActor
      const actorSession = bySessionId ?? (who === internal().humanActor ? internal().humanActor : undefined)
      await resetWakeBudget(issueId)
      await emit({
        source: 'workbench',
        type: 'issue.unblocked',
        dedupeKey: commandKey('issue.unblocked', issueId),
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: { issueId, by: who, bySessionId: actorSession, note, summary: '需求已解除阻塞' },
      })
      await internal().pumpNow()
      return runtime.store.get('issues', issueId)?.issue
    },

    /**
     * Shared write path: accept or reject a submitted requirement.
     *
     * `bySessionId` names the session that issued the verdict. The reject event
     * carries an explicit wake target, so without it the bus cannot recognise a
     * session reviewing its own requirement and wakes that caller for its own
     * write. Panel reviews pass no session and keep waking the lead.
     */
    async reviewIssue({ issueId, verdict, by, bySessionId, override, note }) {
      const issue = runtime.store.get('issues', issueId)?.issue
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      if (verdict !== 'accept' && verdict !== 'reject') throw new Error('verdict must be accept or reject')
      // A session cannot sign off its own work. Both identities matter: the
      // session the requirement ran in, and the session that submitted it
      // (older snapshots may record a different submitter). Both checks run
      // before the emit so a refused verdict leaves no event and no state change behind.
      const actorSession = bySessionId ?? (by === internal().humanActor ? internal().humanActor : undefined)
      const selfReview = typeof actorSession === 'string' && actorSession !== ''
        && actorSession !== internal().humanActor
        && (actorSession === issue.leadSessionId || actorSession === issue.submittedBy)
      // A reviewer session opened for an older submission (or for a review that
      // already ended) is a tombstone. Its late verdict must not become an
      // independent acceptance of newer work or reopen an accepted requirement.
      if (!selfReview && typeof bySessionId === 'string' && bySessionId !== '' && bySessionId !== internal().humanActor) {
        const opened = runtime.store.get('meta', reviewerSessionKey(bySessionId))?.value
        const current = issue.reviewRequest
        if (opened !== undefined && (opened.issueId !== issueId || current?.sessionId !== bySessionId
          || current?.submittedEventId !== opened.submittedEventId)) {
          throw new Error('stale reviewer: this review session belongs to an older submission; no verdict was recorded')
        }
        // A reviewer opened for an earlier submission may have no tombstone in
        // data written before tombstones existed (or after a legacy upgrade).
        if (typeof current?.sessionId === 'string' && current.sessionId !== '' && current.sessionId !== bySessionId) {
          throw new Error('stale reviewer: this review session belongs to an older submission; no verdict was recorded')
        }
      }
      // Waiting at a stage gate, not for final acceptance: accept advances the stage.
      if (stageGate?.gated(issue)) return stageGate.decide({ issue, verdict, by, bySessionId, note })
      if (issue.state === 'accepted' || issue.state === 'closed') {
        throw new Error(`no final review is pending for this requirement (state: ${issue.state}); no verdict was recorded`)
      }
      if (verdict === 'accept' && selfReview) {
        throw new Error('owning session cannot accept its own requirement; ask another agent or accept it from the panel')
      }
      if (verdict === 'accept') {
        // `requireCiPass` (off by default) adds the CI gate; a panel override passes both.
        const gaps = [...acceptanceGaps(issue.criteria ?? [], issue.evidence ?? []), ...ciGaps(issue, knob(issue, 'requireCiPass'))]
        if (gaps.length > 0 && override !== true) throw new Error(`cannot accept: ${gaps.join('; ')}`)
      }
      // The reviewer bot opened for this submission (auto-review.js): with a
      // human keeping the final verdict, its accept is only a pre-review.
      const { route, machine } = machineReviewRoute({ issue, bySessionId: actorSession, verdict, humanFinal: knob(issue, 'humanFinalAcceptance') })
      // One note, two homes: a rejection's note lands on the progress record
      // (progress.js), an acceptance keeps it on `acceptedNote`, and a reviewer
      // bot's verdict also keeps it on `machineReview`.
      const reviewNote = typeof note === 'string' && note.trim() !== '' ? clip(note.trim(), PROGRESS_REJECTION_LIMIT) : undefined
      if (route === 'machine') {
        runtime.suppressPromotions += 1
        try {
          await emit({
            source: 'workbench',
            type: 'issue.machine_reviewed',
            dedupeKey: commandKey('issue.machine_reviewed', issueId),
            partition: `issue:${issueId}`,
            subject: { kind: 'issue', id: issueId },
            payload: {
              issueId, verdict, by, bySessionId, reviewerSessionId: bySessionId,
              ...(typeof issue.reviewRequest?.sessionId === 'string' && issue.reviewRequest.sessionId !== ''
                ? { previousReviewerSessionId: issue.reviewRequest.sessionId }
                : {}),
              note: reviewNote, summary: '机器初审通过，等人终审',
            },
          })
          await internal().pumpNow({ promote: false })
        } finally {
          runtime.suppressPromotions -= 1
        }
        return runtime.store.get('issues', issueId)?.issue
      }
      // A verdict is not a promotion trigger: accepting must not revive work,
      // and rejecting only wakes the follower the event already names.
      runtime.suppressPromotions += 1
      try {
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
            bySessionId: actorSession,
            reviewerSessionId: bySessionId ?? null,
            ...(typeof issue.reviewRequest?.sessionId === 'string' && issue.reviewRequest.sessionId !== ''
              ? { previousReviewerSessionId: issue.reviewRequest.sessionId }
              : {}),
            // Recorded so the fold can tell an independent verdict from the
            // owner accepting itself, and a human override from a clean accept.
            independent: !selfReview,
            override: override === true,
            ...(machine ? { machine: true } : {}),
            summary: verdict === 'accept' ? '需求已验收' : '需求被打回',
            ...(reviewNote === undefined ? {} : { note: reviewNote }),
            ...(verdict === 'reject' ? { wake: { mode: 'reuse', sessionId: issue.leadSessionId ?? undefined } } : {}),
          },
        })
        await internal().pumpNow({ promote: false })
      } finally {
        runtime.suppressPromotions -= 1
      }
      return runtime.store.get('issues', issueId)?.issue
    },
    /**
     * Shared write path: rewrite a requirement's own text from the panel.
     * It emits a metadata event, so the state machine, the wake policy and the
     * activity stream all see the edit exactly like any other write.
     */
    async updateIssue({ issueId, title, body, criteria }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      if (issue.state === 'closed') throw new Error('cannot edit a closed requirement')
      const nextTitle = typeof title === 'string' ? title.trim() : ''
      const nextBody = typeof body === 'string' ? body : undefined
      const nextCriteria = criteria === undefined ? undefined : parseCriteria(criteria, issue.criteria)
      if (nextTitle === '' && nextBody === undefined && nextCriteria === undefined) throw new Error('nothing to update')
      // Rewording the criteria while a reviewer is looking at the submitted
      // evidence would silently invalidate what they are judging. Reject first.
      if (nextCriteria !== undefined && issue.state === 'awaiting_acceptance') {
        throw new Error('criteria are frozen while the requirement waits for acceptance; reject it first')
      }
      await emit({
        source: 'comment',
        type: 'issue.updated',
        partition: `issue:${issueId}`,
        subject: { kind: 'issue', id: issueId },
        payload: {
          issueId,
          title: nextTitle,
          body: nextBody,
          ...(nextCriteria === undefined ? {} : { criteria: nextCriteria }),
          bySessionId: internal().humanActor,
        },
      })
      await internal().pumpNow({ promote: false })
      return internal().getIssue(issueId)
    },
    /**
     * Record what was tried, where it is stuck and what comes next. Bookkeeping
     * only: like a comment it drains with `promote: false`, and policy wakes
     * nobody for `issue.progress`, so it never starts, advances or revives work.
     */
    async updateProgress({ issueId, fields, bySessionId }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      const patch = progressPatch(fields)
      const who = typeof bySessionId === 'string' && bySessionId !== '' ? bySessionId : internal().humanActor
      runtime.suppressPromotions += 1
      try {
        const event = await internal().emit({
          source: 'tool',
          type: 'issue.progress',
          dedupeKey: commandKey('issue.progress', issueId),
          partition: `issue:${issueId}`,
          subject: { kind: 'issue', id: issueId },
          payload: { issueId, ...patch, by: who, bySessionId: who, summary: '进度已更新' },
        })
        await internal().pumpNow({ promote: false })
        return { issueId, eventId: event.event.id, progress: readProgress(internal().getIssue(issueId)) }
      } finally {
        runtime.suppressPromotions -= 1
      }
    },
    /** CI gate gaps of one requirement (`[]` when `requireCiPass` is off), for `baton_issue_submit`. */
    ciGapsFor(issueId) {
      const issue = internal().getIssue(issueId)
      return issue === undefined ? [] : ciGaps(issue, knob(issue, 'requireCiPass'))
    },
    /**
     * Record a pull request on a requirement (`baton_issue_link`). Bookkeeping like
     * progress: `issue.linked` wakes nobody and the drain never promotes work.
     * Later CI events for the PR's branch or head commit link through it.
     */
    async linkIssue({ issueId, kind, url, branch, number, state, sha, bySessionId }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      if (kind !== 'pr') throw new Error('kind must be "pr"')
      let parsed
      try { parsed = new URL(url) } catch { throw new Error('url must be an http(s) URL') }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('url must be an http(s) URL')
      if (state !== undefined && !['open', 'merged', 'closed'].includes(state)) throw new Error('state must be open, merged or closed')
      const pr = prOf({ url, branch, number, state, sha })
      const who = typeof bySessionId === 'string' && bySessionId !== '' ? bySessionId : internal().humanActor
      runtime.suppressPromotions += 1
      try {
        const event = await emit({
          source: 'tool',
          type: 'issue.linked',
          dedupeKey: commandKey('issue.linked', issueId),
          partition: `issue:${issueId}`,
          subject: { kind: 'issue', id: issueId },
          payload: { issueId, kind: 'pr', pr, via: 'tool', by: who, bySessionId: who, summary: `关联 PR（${pr.state}）：${pr.url}` },
        })
        await internal().pumpNow({ promote: false })
        return { issueId, eventId: event.event.id, links: internal().getIssue(issueId)?.links ?? null }
      } finally {
        runtime.suppressPromotions -= 1
      }
    },
    /** Shared write path: a comment from a tool or from the panel. */
    async addComment({ issueId, body, actor, bySessionId, state, labels, assignee, phase }) {
      const issue = internal().getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      const who = actor ?? internal().humanActor
      const actorSession = bySessionId ?? (who === internal().humanActor ? internal().humanActor : undefined)
      // A human speaking again after acceptance is new work, not a note on a
      // finished requirement (issue-2c4f93b9: the board still said "accepted"
      // while the follower session was working and then waiting for an answer).
      // Only the person who owns the verdict reopens it; an agent's own status
      // note must not flip an accepted requirement back on. A caller that passes
      // an explicit state keeps it — this is a default, not an override.
      const reopen = state === undefined && who === internal().humanActor
        && (issue.state === 'accepted' || issue.state === 'done')
      // Guard before the event is appended: the pump scheduled by `emit` starts on
      // a microtask, so raising the flag afterwards would race it.
      runtime.suppressPromotions += 1
      try {
        const event = await internal().emit(commentEvent({
          issueId,
          body,
          actor: who,
          bySessionId: actorSession,
          state: reopen ? 'in_progress' : state,
          labels,
          assignee,
          phase,
        }))
        await internal().pumpNow({ promote: false })
        return { issueId, commentId: event.event.payload.comment.id, eventId: event.event.id, state: internal().getIssue(issueId)?.state }
      } finally {
        runtime.suppressPromotions -= 1
      }
    },
    /**
     * Shared write path: dispatch from a tool or from the panel.
     *
     * `preset` names a host agent preset (`standard`, `mini`) OR a bot id. A bot
     * supplies the prompt and the tool policy, but not the tool surface: that
     * still comes from an agent preset, so a fresh dispatch by bot id opens the
     * session on the default preset and binds the bot to it — the same split
     * `startIssue` uses for issue sessions. A name that is neither is rejected
     * before anything is written. A wrong preset used to open a session with no
     * tools and no project attribution, and the dead letter it left behind kept
     * waking that crippled session.
     */
    async dispatchTask({ issueId, prompt, mode = 'reuse', preset, sessionId, initiator, bySessionId }) {
      const issue = issueId === undefined ? undefined : internal().getIssue(issueId)
      // A task handed out after acceptance is new work (a follow-up MR, a merge
      // step), not a note on finished work: the issue travels back to in_progress
      // in the same event, so the board cannot keep showing "accepted" while a
      // session is working on it again.
      const reopen = issue !== undefined && (issue.state === 'accepted' || issue.state === 'done')
      const target = mode === 'fresh' ? `session-wb-${randomUUID()}` : sessionId ?? issue?.mainSessionId ?? undefined
      const wanted = typeof preset === 'string' ? preset.trim() : ''
      // A bot wins a name collision with a preset, like `startIssue`.
      const bot = wanted === '' ? undefined : getRole(wanted)
      if (bot?.disabled === true) throw new Error(`bot is disabled: ${wanted}`)
      let resolvedPreset = wanted === '' ? undefined : wanted
      if (bot !== undefined) {
        resolvedPreset = undefined
      } else if (wanted !== '' && mode === 'fresh') {
        const available = await listPresets()
        // `null` means the host did not report its roster (headless, cropped).
        // Skip the check: a failed capability probe must not become the failure.
        if (available !== null && !available.includes(wanted)) {
          const bots = listRoles().map(role => role.id)
          throw new Error(
            `preset "${wanted}" is neither a host agent preset nor a bot id: `
            + `preset takes a host agent preset (e.g. ${available[0] ?? 'standard'}) for the session's tools, and a bot is named by its exact bot id. `
            + `Available presets: ${available.join(', ') || '(none)'}; bots: ${bots.join(', ') || '(none)'}`,
          )
        }
      }
      const built = dispatchEvent({
        issueId,
        prompt,
        mode,
        preset: resolvedPreset,
        sessionId: target,
        initiator: initiator ?? { sessionId: bySessionId ?? null, agentId: null },
        bySessionId,
        state: reopen ? 'in_progress' : undefined,
      })
      // Bind before the event: the wake resolves the bot when it opens the
      // session, and a rejected write must not leave a task queued for a session
      // that is not allowed to run it.
      const boundId = mode === 'fresh' && bot !== undefined ? target : undefined
      if (boundId !== undefined) bindRole(boundId, bot.id)
      let emitted
      try {
        emitted = await internal().emit(built.event)
      } catch (error) {
        if (boundId !== undefined) {
          try { bindRole(boundId, null) } catch { /* report the original failure */ }
        }
        throw error
      }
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
    /** Requeue one dead-lettered event (rewinds that subscription; see Bus.retryDeadLetter). */
    async retryDeadLetter(key) {
      if (typeof key !== 'string' || key === '') throw new Error('dead letter key is required')
      const result = runtime.bus.retryDeadLetter(key)
      if (!result.retried) return result
      if (!await runtime.store.flush()) throw new Error(`cannot persist dead-letter retry: ${runtime.store.lastWriteError}`)
      await internal().pumpNow()
      return result
    },
  }
}
