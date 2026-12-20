/**
 * Multi-stage requirements at runtime: entering the first stage, advancing
 * (`baton_stage_advance`), the three gates, round limits and stage timeouts.
 * Definitions and the fold live in stage-model.js; docs/guides/STAGES.md has the
 * design. Every write goes through `emit` → `foldIssue` with `bySessionId`.
 *
 * - gate `none`: advance at once.
 * - gate `reviewer`: the requirement waits in `awaiting_acceptance` with a
 *   `stageGate`, and the auto-review path opens a fresh reviewer session
 *   (`issue.review_requested`, the same event, stale check and retirement).
 *   The gate commits first; the review request is a derived action that
 *   `advanceStage` tries once and `sweep()` retries idempotently (dedupe key
 *   `stage-review:<gate event id>`) until a reviewer is recorded.
 * - gate `human`: the same waiting state, no reviewer; the panel's accept /
 *   reject (`reviewIssue`) releases it.
 *
 * A next stage with a different `bot` is a handoff: the requirement goes back
 * to `ready` with the new assignee, and the ordinary queue opens that bot's
 * session (load limit, start retry, worktree reuse); the old session retires.
 *
 * @module dsh-baton-loop/stages
 */
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { acceptanceGaps, parseEvidence } from '../domain/issue.js'
import { inQuietHours } from '../domain/policy.js'
import { reviewerIdOf } from './auto-review.js'
import { clearStagesCache, clipText, readProjectStages, roundsOf, stageBrief, stageIndex, STAGE_OUTPUT_LIMIT, STAGES_RELATIVE } from '../domain/stage-model.js'
import { readStagesDetail, writeStagesFile } from '../storage/stage-store.js'

/** Whether a queued stage wake still describes the requirement as it is now. */
export function stageWakeStillWanted(issue, event) {
  const payload = event.payload ?? {}
  if (issue?.state !== 'in_progress') return false
  if (event.type === 'issue.stage_advanced') return issue.stage === payload.to && issue.leadSessionId === payload.wake?.sessionId
  if (event.type === 'issue.stage_rejected') return issue.stage === payload.stage
  return true
}

/** Stage review brief for the reviewer session (`payload.summary`). */
function reviewBriefOf(issue, stage, output, evidence) {
  const lines = [
    `请审查需求 ${issue.id}「${issue.title}」的阶段「${stage.label}」（${stage.id}）产出，决定能否进入下一阶段。`,
    '阶段产出：', output,
  ]
  const criteria = stage.criteria ?? []
  if (criteria.length > 0) {
    lines.push('本阶段验收标准与证据：')
    for (const criterion of criteria) {
      lines.push(`- [${criterion.id}] ${criterion.text}${criterion.command ? ` — 命令：\`${criterion.command}\`` : '（人工判定）'}`)
      for (const row of evidence.filter(item => item.criterionId === criterion.id)) {
        lines.push(`  证据：${[row.command && `command \`${row.command}\``, Number.isInteger(row.exitCode) && `exitCode=${row.exitCode}`, row.verdict && `verdict=${row.verdict}`, row.note].filter(Boolean).join('；')}`)
      }
    }
  }
  lines.push('「通过」= 进入下一阶段；「打回」= 留在本阶段继续改并计一轮，body 写明原因。')
  return lines.join('\n').slice(0, 8000)
}

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime.
 * @param {(message: string) => void} deps.trace debug sink.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(id: string) => (object|undefined)} deps.getRole one bot.
 * @param {(sessionId: string, roleId: (string|null)) => unknown} deps.bindRole bind a bot to a session.
 * @param {(issue: object) => boolean} deps.projectAvailable whether the issue's project is readable.
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {Array} deps.quietRanges parsed quiet hours.
 * @param {() => object} deps.internal the plugin api (pumpNow, getIssue), resolved lazily.
 * @param {(key: string) => object} [deps.settingsWorkspace] resolve a project key for the editor.
 * @param {(project: object) => object} [deps.prepareProjectWrite] own + verify the project before a write.
 * @param {() => void} [deps.schedulePump] re-read first-stage bots after the file changes.
 */
export function createStages({ runtime, trace, emit, knob, getRole, bindRole, projectAvailable, refreshProjects, quietRanges = [], internal, settingsWorkspace, prepareProjectWrite, schedulePump }) {
  /** Stage definitions for one requirement's project, or null. */
  function stagesFor(issue) {
    const { stages, error } = readProjectStages(issue?.workspacePath)
    if (error !== undefined) runtime.status.lastStagesError = `${issue.workspacePath}: ${error}`
    return stages
  }

  /** Stage definitions for one project key, keeping the reader's diagnostic. */
  function stagesInfoForWorkspace(key) {
    if (typeof key !== 'string' || key === '') return { stages: null, error: null }
    const project = [...runtime.projects.values()].find(item => item.workspace?.id === key || item.workspace?.path === key)
    if (project === undefined) return { stages: null, error: null }
    const { stages, error } = readProjectStages(project.workspace.path)
    if (error !== undefined) runtime.status.lastStagesError = `${project.workspace.path}: ${error}`
    return { stages, error: error ?? null }
  }

  /** Stage definitions for a panel workspace key (id or path); never reads the store. */
  function stagesForWorkspace(key) {
    return stagesInfoForWorkspace(key).stages
  }

  /**
   * Read one project's stage file for the panel editor, with the raw text and
   * a revision. An invalid definition is returned rather than thrown so the
   * panel can show the parser error and the text to repair.
   */
  function stagesFileView(workspace) {
    if (typeof workspace !== 'string' || workspace === '') throw new Error('workspace is required')
    refreshProjects()
    const selected = settingsWorkspace(workspace)
    const detail = readStagesDetail(selected.path)
    return {
      workspace: selected.id ?? selected.path,
      id: selected.id ?? null,
      title: selected.title ?? selected.path,
      path: selected.path,
      file: STAGES_RELATIVE,
      exists: detail.exists,
      text: detail.text,
      stages: detail.stages,
      error: detail.error,
      revision: detail.revision,
    }
  }

  /** `saveStages`: validate, write under a lock/revision, then re-read. */
  async function saveStagesFile({ workspace, text, revision } = {}) {
    if (typeof workspace !== 'string' || workspace === '') throw new Error('workspace is required')
    refreshProjects()
    const selected = settingsWorkspace(workspace)
    const root = realpathSync(selected.path)
    const project = prepareProjectWrite(runtime.projects.get(root))
    project.files.verifyProjectOwner()
    const written = writeStagesFile(root, text, revision)
    clearStagesCache()
    refreshProjects()
    schedulePump()
    return { ...stagesFileView(selected.id ?? selected.path), backup: written.backup ?? null }
  }

  /** Current stage definition, or throws an explanation the agent can act on. */
  function currentStage(issue) {
    if (issue === undefined) throw new Error('no such requirement')
    if (typeof issue.stage !== 'string') throw new Error(`requirement ${issue.id} has no stages; finish it with baton_issue_submit`)
    const stages = stagesFor(issue)
    const index = stageIndex(stages, issue.stage)
    if (index === -1) throw new Error(`stage "${issue.stage}" is no longer defined in .baton/stages.json; fix the file or finish with baton_issue_submit`)
    return { stages, index, stage: stages[index] }
  }

  async function block(issue, key, reason) {
    trace(`stage:block ${issue.id} ${reason}`)
    runtime.status.lastStageBlock = { issueId: issue.id, stage: issue.stage, reason, at: Date.now() }
    return emit({
      source: 'workbench',
      type: 'issue.blocked',
      partition: `issue:${issue.id}`,
      // Stable per stage epoch: a re-sent stop is swallowed, an unblock (new
      // `stageStartedAt`) opens a new epoch.
      dedupeKey: `${key}:${issue.id}:${issue.stage}:${issue.stageStartedAt}`,
      subject: { kind: 'issue', id: issue.id },
      payload: { issueId: issue.id, stage: issue.stage, reason, needs: 'human', automated: true, by: 'workbench', bySessionId: 'workbench' },
    })
  }

  function roundsReason(issue, stage, used, why) {
    return `阶段「${stage.label}」（${stage.id}）已用 ${used} 轮，上限 ${stage.maxRounds} 轮，${why}，需人工处理`
  }

  /**
   * Move past `from`: same session (gate none or a released gate), or a
   * handoff to the next stage's bot through the queue.
   */
  async function advance(issue, stages, index, { output, by, bySessionId, gated }) {
    const from = stages[index]
    const to = stages[index + 1]
    const handoff = typeof to.bot === 'string' && to.bot !== issue.assignee
    if (handoff) {
      const target = getRole(to.bot)
      if (target === undefined) throw new Error(`stage "${to.id}" names bot "${to.bot}", which does not exist`)
      if (target.disabled === true) throw new Error(`stage "${to.id}" names bot "${to.bot}", which is disabled`)
    }
    const outputs = gated ? (issue.stageOutputs ?? {}) : { ...(issue.stageOutputs ?? {}), [from.id]: { text: output } }
    const brief = stageBrief({ ...issue, stageOutputs: outputs }, stages, to.id)
    // Who must hear about it: the lead when someone else released the gate;
    // nobody when the lead advanced itself (it reads the tool result) or when
    // the queue will open the next bot's session.
    const wakeLead = !handoff && typeof issue.leadSessionId === 'string' && issue.leadSessionId !== bySessionId
    await emit({
      source: 'workbench',
      type: 'issue.stage_advanced',
      partition: `issue:${issue.id}`,
      dedupeKey: `stage-advance:${issue.id}:${from.id}:${issue.stageStartedAt}`,
      subject: { kind: 'issue', id: issue.id },
      payload: {
        issueId: issue.id, from: from.id, to: to.id,
        ...(gated ? {} : { output }),
        ...(handoff ? { handoff: true, assignee: to.bot, previousSessionId: issue.leadSessionId ?? null } : {}),
        summary: brief,
        by, bySessionId,
        ...(wakeLead ? { wake: { mode: 'reuse', sessionId: issue.leadSessionId } } : {}),
      },
    })
    return { stage: to.id, handoff, brief }
  }

  /**
   * Ask for the reviewer: a fresh session bound to the reviewer bot. Returns
   * `{ status: 'requested' | 'duplicate' | 'skipped', sessionId? }`; a failed
   * emit rejects after unbinding the planned session, so the caller records it
   * and a later sweep can retry the derived action.
   */
  async function requestReviewer(issue, stage, roleId, gateEvent, output, evidence) {
    const sessionId = `session-wb-${randomUUID()}`
    bindRole(sessionId, roleId)
    let result
    try {
      result = await emit({
        source: 'workbench',
        type: 'issue.review_requested',
        dedupeKey: `stage-review:${gateEvent.id}`,
        partition: `issue:${issue.id}`,
        subject: { kind: 'issue', id: issue.id },
        causationId: gateEvent.id,
        payload: {
          issueId: issue.id, roleId, sessionId, submittedEventId: gateEvent.id, stage: stage.id,
          summary: reviewBriefOf(issue, stage, output, evidence),
          wake: { mode: 'fresh' },
          automated: true, by: 'workbench', bySessionId: 'workbench',
        },
      })
    } catch (error) { result = { failed: error } }
    if (result?.duplicate === true || result?.skipped === true || result?.failed !== undefined) {
      try { bindRole(sessionId, null) } catch { /* report the original outcome */ }
      if (result?.failed !== undefined) throw result.failed
      return { status: result?.duplicate === true ? 'duplicate' : 'skipped' }
    }
    return { status: 'requested', sessionId }
  }

  function noteReviewError(issue, error) {
    const message = `${issue.id}: ${error?.message ?? error}`
    runtime.status.lastStageReviewError = message
    trace(`stage:review-error ${message}`)
  }

  function clearReviewError(issue) {
    if (typeof runtime.status.lastStageReviewError === 'string' && runtime.status.lastStageReviewError.startsWith(`${issue.id}:`)) {
      delete runtime.status.lastStageReviewError
    }
  }

  /**
   * Retry a reviewer gate whose `issue.review_requested` never landed (emit
   * failure, crash between the two writes). The gate event is the source of
   * the brief and evidence; the fixed dedupe key makes a redelivery harmless
   * (no second session, no second wake). Failures stay visible on
   * `runtime.status.lastStageReviewError` and never stop the rest of the sweep.
   */
  async function recoverStageReview(issue) {
    const gate = issue.stageGate
    if (issue.state !== 'awaiting_acceptance' || gate?.gate !== 'reviewer' || gate.stage !== issue.stage) return
    if (issue.reviewRequest?.status === 'requested' && issue.reviewRequest?.submittedEventId === gate.eventId) return
    if (!projectAvailable(issue)) return
    try {
      const gateEvent = runtime.store.get('log', gate.eventId)?.event
      if (gateEvent === undefined) throw new Error(`stage gate event ${gate.eventId} is not in the local log`)
      const stage = stagesFor(issue)?.find(item => item.id === issue.stage)
      if (stage === undefined) throw new Error(`stage "${issue.stage}" is no longer defined in .baton/stages.json`)
      const reviewer = stage.reviewer ?? reviewerIdOf(knob(issue, 'autoReviewer'))
      if (reviewer === null) throw new Error(`stage "${stage.id}" has gate "reviewer" but neither stage.reviewer nor autoReviewer names a bot`)
      if (getRole(reviewer) === undefined) throw new Error(`reviewer bot "${reviewer}" does not exist`)
      if (getRole(reviewer).disabled === true) throw new Error(`reviewer bot "${reviewer}" is disabled`)
      const payload = gateEvent.payload ?? {}
      const output = typeof payload.output === 'string' ? payload.output : ''
      const outcome = await requestReviewer(issue, stage, reviewer, gateEvent, output, parseEvidence(payload.evidence))
      trace(`stage:review-recover ${issue.id} ${outcome.status}`)
      clearReviewError(issue)
    } catch (error) {
      noteReviewError(issue, error)
    }
  }

  /** `baton_stage_advance`. */
  async function advanceStage({ issueId, output, summary, evidence, bySessionId }) {
    refreshProjects()
    const issue = runtime.store.get('issues', issueId)?.issue
    const { stages, index, stage } = currentStage(issue)
    if (issue.state !== 'in_progress') throw new Error(`requirement ${issueId} is ${issue.state}; only an in-progress stage can advance`)
    if (index === stages.length - 1) throw new Error(`"${stage.id}" is the last stage: finish it with baton_issue_submit (evidence covers the requirement criteria and ${stage.id}.N)`)
    const text = clipText(output, STAGE_OUTPUT_LIMIT)
    if (text === '') throw new Error('output is required: it is what the next stage reads')
    // Stage criteria are checked here, for this stage only, before any write.
    const rows = parseEvidence(evidence)
    const gaps = acceptanceGaps(stage.criteria ?? [], rows)
    if (gaps.length > 0) throw new Error(`cannot advance ${stage.id}: ${gaps.join('; ')}`)
    const by = bySessionId ?? 'human'
    let reviewer = null
    if (stage.gate === 'reviewer') {
      reviewer = stage.reviewer ?? reviewerIdOf(knob(issue, 'autoReviewer'))
      if (reviewer === null) throw new Error(`stage "${stage.id}" has gate "reviewer" but neither stage.reviewer nor autoReviewer names a bot`)
      if (getRole(reviewer) === undefined) throw new Error(`reviewer bot "${reviewer}" does not exist`)
      if (getRole(reviewer).disabled === true) throw new Error(`reviewer bot "${reviewer}" is disabled`)
    }
    if (stage.gate === 'none') {
      const moved = await advance(issue, stages, index, { output: text, by, bySessionId })
      await internal().pumpNow()
      return { issueId, gate: 'none', ...moved, state: internal().getIssue(issueId)?.state }
    }
    const gated = await emit({
      source: 'tool',
      type: 'issue.stage_gate',
      partition: `issue:${issueId}`,
      dedupeKey: `stage-gate:${issueId}:${stage.id}:${issue.stageStartedAt}:${roundsOf(issue)}`,
      subject: { kind: 'issue', id: issueId },
      payload: {
        issueId, stage: stage.id, gate: stage.gate, next: stages[index + 1].id, output: text,
        ...(typeof summary === 'string' && summary.trim() !== '' ? { summary: clipText(summary, 500) } : {}),
        ...(rows.length > 0 ? { evidence: rows } : {}),
        by, bySessionId,
      },
    })
    if (stage.gate === 'reviewer') {
      try {
        await requestReviewer(internal().getIssue(issueId), stage, reviewer, gated.event, text, rows)
        clearReviewError(issue)
      } catch (error) {
        // The gate is already committed: record the failure and let the pump's
        // stage sweep retry the derived review request.
        noteReviewError(issue, error)
      }
    }
    await internal().pumpNow()
    return { issueId, gate: stage.gate, stage: stage.id, state: internal().getIssue(issueId)?.state, waiting: stage.gate === 'human' ? 'a human releases the gate (accept / reject)' : `reviewer ${reviewer}` }
  }

  /**
   * A verdict on a requirement waiting at a stage gate (routed here from
   * `reviewIssue`). Accept advances; reject keeps the stage and costs a round.
   */
  async function decide({ issue, verdict, by, bySessionId, note }) {
    const { stages, index, stage } = currentStage(issue)
    const gate = issue.stageGate
    const human = bySessionId === undefined || bySessionId === null || bySessionId === '' || bySessionId === 'human'
    const reviewer = gate.gate === 'reviewer' && issue.reviewRequest?.status === 'requested' && issue.reviewRequest.sessionId === bySessionId
    if (bySessionId != null && (bySessionId === issue.leadSessionId || bySessionId === gate.requestedBy)) throw new Error('the session that did the stage cannot release its own gate')
    if (!human && !reviewer) throw new Error(gate.gate === 'human' ? `stage "${stage.id}" waits for a human: release it from the panel` : `only the requested reviewer session or a human can decide stage "${stage.id}"`)
    if (verdict === 'accept') {
      await advance(issue, stages, index, { by, bySessionId, gated: true })
      await internal().pumpNow()
      return internal().getIssue(issue.id)
    }
    const used = roundsOf(issue) + 1
    const exhausted = Number.isInteger(stage.maxRounds) && used > stage.maxRounds
    const text = typeof note === 'string' && note.trim() !== '' ? clipText(note, 2000) : undefined
    const brief = stageBrief(issue, stages, stage.id, { note: text })
    await emit({
      source: 'workbench',
      type: 'issue.stage_rejected',
      partition: `issue:${issue.id}`,
      dedupeKey: `stage-reject:${gate.eventId}`,
      subject: { kind: 'issue', id: issue.id },
      payload: {
        issueId: issue.id, stage: stage.id, round: used, note: text, summary: brief, by, bySessionId,
        ...(exhausted ? { exhausted: true } : { wake: { mode: 'reuse', sessionId: issue.leadSessionId ?? undefined } }),
      },
    })
    if (exhausted) await block(internal().getIssue(issue.id), 'stage-rounds', roundsReason(issue, stage, used, '本阶段再次被打回'))
    await internal().pumpNow()
    return internal().getIssue(issue.id)
  }

  /**
   * Liveness hook, called right before an automatic continuation: that would
   * start one more round, so past `maxRounds` the requirement is blocked
   * instead. Returns whether the continuation may go ahead.
   */
  async function beforeRecovery(issue) {
    if (typeof issue?.stage !== 'string') return true
    const stage = stagesFor(issue)?.find(item => item.id === issue.stage)
    if (!Number.isInteger(stage?.maxRounds) || roundsOf(issue) + 1 <= stage.maxRounds) return true
    await block(issue, 'stage-rounds', roundsReason(issue, stage, roundsOf(issue), '自动续跑被拦下'))
    return false
  }

  /**
   * Heartbeat check (runs with the liveness sweep): rounds over the limit and
   * stage timeouts escalate to a human. Quiet hours skip the whole check, like
   * the relive sweep: nothing counts and nothing escalates in the window.
   */
  async function sweep() {
    if (runtime.store === undefined || inQuietHours(Date.now(), quietRanges)) return
    try {
      for (const [, row] of runtime.store.entries('issues')) {
        const issue = row.issue
        if (typeof issue?.stage !== 'string') continue
        if (issue.state !== 'awaiting_acceptance' && issue.state !== 'in_progress') continue
        if (!projectAvailable(issue)) continue
        if (issue.state === 'awaiting_acceptance') {
          await recoverStageReview(issue)
          continue
        }
        const stage = stagesFor(issue)?.find(item => item.id === issue.stage)
        if (stage === undefined) continue
        if (Number.isInteger(stage.maxRounds) && roundsOf(issue) > stage.maxRounds) {
          await block(issue, 'stage-rounds', roundsReason(issue, stage, roundsOf(issue), '超出轮次上限'))
          continue
        }
        if (Number.isInteger(stage.timeoutMs) && Number.isFinite(issue.stageStartedAt) && Date.now() - issue.stageStartedAt >= stage.timeoutMs) {
          const minutes = Math.round(stage.timeoutMs / 60000)
          await block(issue, 'stage-timeout', `阶段「${stage.label}」（${stage.id}）停留超过 ${minutes} 分钟（timeoutMs=${stage.timeoutMs}），需人工处理`)
        }
      }
    } catch (error) {
      runtime.status.lastStagesError = `sweep: ${error?.message ?? error}`
      trace(`stage:sweep ${runtime.status.lastStagesError}`)
    }
  }

  /**
   * The first stage's `bot` decides who runs the requirement before it has
   * entered any stage. `null` when nothing has to change: no stages, no first
   * bot, a requirement that already has a stage (a handoff set its assignee),
   * or the assignee is already that bot and it exists.
   *
   * A first-stage bot that does not exist is returned with `missing: true`, so
   * the queue can stop the requirement instead of opening a session that
   * cannot run the stage.
   */
  function startStage(issue) {
    if (typeof issue?.stage === 'string') return null
    const stages = stagesFor(issue)
    if (stages === null) return null
    const first = stages[0]
    if (typeof first.bot !== 'string' || first.bot === '') return null
    const firstRole = getRole(first.bot)
    const missing = firstRole === undefined
    const disabled = firstRole?.disabled === true
    if (!missing && !disabled && first.bot === issue.assignee) return null
    return { stage: first.id, label: first.label, bot: first.bot, missing, disabled }
  }

  /** Extra `issue.started` payload: the first stage (or the handed-off one) and its brief. */
  function startPayload(issue) {
    const stages = stagesFor(issue)
    if (stages === null) return {}
    const stageId = stageIndex(stages, issue.stage) === -1 ? stages[0].id : issue.stage
    return { stage: stageId, summary: stageBrief(issue, stages, stageId) }
  }

  /** Dispatch stale check for queued stage wakes. */
  function stale(event, issue) {
    return (event.type === 'issue.stage_advanced' || event.type === 'issue.stage_rejected')
      && event.payload?.wake !== undefined && !stageWakeStillWanted(issue, event)
  }

  return {
    stagesFor, stagesForWorkspace, stagesInfoForWorkspace, beforeRecovery, sweep, startPayload, startStage, stale, decide,
    /** Waiting at a stage gate: `reviewIssue` routes the verdict here. */
    gated: issue => issue?.state === 'awaiting_acceptance' && issue.stageGate != null && issue.stageGate.stage === issue.stage,
    api: { advanceStage, stagesFor, stagesFile: stagesFileView, saveStages: saveStagesFile },
  }
}
