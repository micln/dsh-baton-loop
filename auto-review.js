/**
 * Automatic review: when a requirement reaches `awaiting_acceptance`, open a
 * fresh session for the configured reviewer bot and ask it to re-check the
 * criteria against the submitted evidence.
 *
 * This is a dispatch-side producer, like the queue pump: it reacts to an
 * `issue.submitted` that already landed and writes one of two events —
 *
 * - `issue.review_requested` carries `wake: { mode: 'fresh' }` and the planned
 *   session id, so the ordinary dispatch path opens the session, injects the
 *   bot prompt once, applies its tool policy and spends the wake gates
 *   (`maxConcurrentWakes`, `perIssueWakeBudget`, quiet hours, depth);
 * - `issue.review_skipped` records why no reviewer was sent (same model, model
 *   unknown, bot missing). It wakes nobody; the notify consumer tells a human.
 *
 * Both are idempotent per submission: the dedupe key is the submitted event id,
 * and the fold records that id on `issue.reviewRequest` so a redelivered
 * submission returns early before any session id is planned.
 *
 * @module dsh-baton-loop/auto-review
 */
import { randomUUID } from 'node:crypto'

/** Longest review brief carried in the event (the bus refuses > 16 KiB payloads). */
const MAX_BRIEF = 8_000

/** Meta key holding a model pinned for one session this plugin opens. */
export function sessionModelKey(sessionId) {
  return `sessionModel_${sessionId}`
}

/**
 * Meta key for a reviewer session this plugin opened. The record is kept after
 * the review ends as a tombstone: a late verdict from that session must be
 * rejected rather than treated as an independent acceptance of newer work.
 */
export function reviewerSessionKey(sessionId) {
  return `reviewerSession:${sessionId}`
}

/** The configured reviewer bot id, or null when the feature is off. */
export function reviewerIdOf(value) {
  if (typeof value !== 'string') return null
  const id = value.trim()
  return id === '' || id === 'none' ? null : id
}

/** Whether a queued review request still describes the requirement as it is now. */
export function reviewStillWanted(issue, event) {
  return issue?.state === 'awaiting_acceptance'
    && issue.reviewRequest?.status === 'requested'
    && issue.reviewRequest.sessionId === event.payload?.sessionId
}

/** Same provider and model; reasoning effort does not make a different reviewer. */
export function sameModel(left, right) {
  return left != null && right != null && left.provider === right.provider && left.model === right.model
}

/**
 * Resolve a bot's configured model string (a bare model id or provider/model)
 * against the host's model catalog. Shared by reviewer sessions and worker
 * sessions so both honour the same bot.model setting and error wording.
 * @returns `{ selection, pinned, error? }`; an empty bot model falls back to
 * the session's default without pinning.
 */
export async function resolveBotModel(role, models, base, trace = () => {}) {
  const fallback = base?.provider && base?.model ? { provider: base.provider, model: base.model } : null
  if (typeof role?.model !== 'string' || role.model === '') return { selection: fallback, pinned: false }
  if (!models.available()) {
    return { selection: null, pinned: false, error: `bot model ${role.model}: llm service unavailable` }
  }
  const providers = models.providers().sort((a, b) => (a.id === fallback?.provider ? -1 : 0) - (b.id === fallback?.provider ? -1 : 0))
  const slash = role.model.indexOf('/')
  for (const provider of providers) {
    try {
      const offered = await models.list(provider.id)
      if (offered.some(model => model.id === role.model)) return { selection: { provider: provider.id, model: role.model }, pinned: true }
      if (slash > 0 && provider.id === role.model.slice(0, slash) && offered.some(model => model.id === role.model.slice(slash + 1))) {
        return { selection: { provider: provider.id, model: role.model.slice(slash + 1) }, pinned: true }
      }
    } catch (error) { trace(`bot-model:models ${provider.id}: ${error?.message ?? error}`) }
  }
  return { selection: null, pinned: false, error: `bot model ${role.model} is not offered by any provider` }
}

/**
 * How a verdict from `bySessionId` lands.
 *
 * - `'machine'`: the configured reviewer accepted while a human keeps the final
 *   verdict — record a machine pre-review, the state stays `awaiting_acceptance`;
 * - `'review'`: an ordinary `issue.reviewed` (any human, any other session, a
 *   rejection, or the reviewer when the human final verdict is off).
 * @returns route plus whether the verdict comes from the requested reviewer.
 */
export function machineReviewRoute({ issue, bySessionId, verdict, humanFinal }) {
  const machine = typeof bySessionId === 'string' && bySessionId !== ''
    && issue?.reviewRequest?.status === 'requested' && issue.reviewRequest.sessionId === bySessionId
  if (machine && verdict === 'accept' && humanFinal !== false) return { route: 'machine', machine }
  return { route: 'review', machine }
}

/** One criterion and its evidence rows, as lines of the review brief. */
function criterionLines(issue) {
  const criteria = Array.isArray(issue.criteria) ? issue.criteria : []
  const evidence = Array.isArray(issue.evidence) ? issue.evidence : []
  if (criteria.length === 0) return ['验收标准：无（这条需求没有登记验收标准，按需求正文与提交说明核对）。']
  const lines = ['验收标准与提交的证据：']
  criteria.forEach((criterion, index) => {
    lines.push(`${index + 1}. [${criterion.id}] ${criterion.text}${criterion.command ? ` — 命令：\`${criterion.command}\`` : '（人工判定）'}`)
    const rows = evidence.filter(row => row.criterionId === criterion.id)
    if (rows.length === 0) lines.push('   证据：无')
    for (const row of rows) {
      const parts = []
      if (row.command) parts.push(`command \`${row.command}\``)
      if (Number.isInteger(row.exitCode)) parts.push(`exitCode=${row.exitCode}`)
      if (row.verdict) parts.push(`verdict=${row.verdict}`)
      if (row.digest) parts.push(`digest=${row.digest}`)
      if (row.excerpt) parts.push(`摘录：${row.excerpt}`)
      if (row.note) parts.push(`备注：${row.note}`)
      lines.push(`   证据：${parts.join('；')}`)
    }
  })
  return lines
}

/**
 * The review brief the reviewer session receives (`payload.summary`; the wake
 * message appends the closing instruction).
 */
export function reviewBrief(issue, submitted, { humanFinal }) {
  const project = issue.workspaceTitle ?? issue.workspaceId ?? '未知项目'
  const lines = [
    `请独立审查需求 ${issue.id}「${issue.title}」（项目：${project}）。`,
    `提交说明：${typeof submitted.payload?.summary === 'string' && submitted.payload.summary !== '' ? submitted.payload.summary : '（未填写）'}`,
    ...criterionLines(issue),
    humanFinal
      ? '你的「通过」只记为机器初审，需求仍停在待验收，由人做终审；「打回」会把需求送回跟进会话继续改。'
      : '你的「通过」直接让需求进入已验收；「打回」会把需求送回跟进会话继续改。',
  ]
  const text = lines.join('\n')
  return text.length > MAX_BRIEF ? `${text.slice(0, MAX_BRIEF)}\n…（已截断，完整内容用 baton_issue_get 查看）` : text
}

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (get, sessionModel).
 * @param {object} deps.models host model catalog port (available/providers/list).
 * @param {object} deps.runtime plugin runtime (`store`, `ownedAgents`, `status`).
 * @param {(message: string) => void} deps.trace debug sink.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(id: string) => (object|undefined)} deps.getRole one bot.
 * @param {(sessionId: string, roleId: (string|null)) => unknown} deps.bindRole bind a bot to a session.
 * @param {() => (object|undefined)} deps.agentOptionsFor the model a new session gets without a pin.
 */
export function createAutoReview({ agentRuntime, models, runtime, trace, emit, knob, getRole, bindRole, agentOptionsFor }) {
  /**
   * Effective model of an existing session: the live agent's next-step choice,
   * else the last selection recorded in its log, else its creation options.
   * `null` when none of these is readable.
   */
  async function sessionModel(sessionId) {
    const agent = agentRuntime.get(sessionId) ?? runtime.ownedAgents.get(sessionId)
    try {
      const live = agent?.model?.()
      if (live !== null && live !== undefined) return live
    } catch (error) { trace(`review:model live ${sessionId}: ${error?.message ?? error}`) }
    try {
      const recorded = await agentRuntime.sessionModel(sessionId)
      if (recorded !== null) return recorded
    } catch (error) { trace(`review:model log ${sessionId}: ${error?.message ?? error}`) }
    return agent?.creationModel?.() ?? null
  }

  /**
   * Model the reviewer session will run on. A bot model is a bare model id (the
   * panel stores `model.id`), so its provider is looked up in `llm`: the default
   * provider first, then any provider that lists it. No bot model → the default
   * selection every new session gets.
   * @returns `{ selection, pinned, error? }`; `selection` null = unknown.
   */
  async function reviewerModel(role) {
    return resolveBotModel(role, models, agentOptionsFor(), trace)
  }

  /** Follower sessions whose model the reviewer must differ from. */
  function followerSessions(issue) {
    return [...new Set([issue.leadSessionId, issue.submittedBy])]
      .filter(id => typeof id === 'string' && id !== '' && id !== 'human')
  }

  async function skip(issue, submitted, roleId, reason, detail) {
    runtime.status.lastAutoReview = { issueId: issue.id, action: 'skipped', reason, detail, at: Date.now() }
    trace(`review:skip ${issue.id} ${reason} ${detail ?? ''}`)
    await emit({
      source: 'workbench',
      type: 'issue.review_skipped',
      dedupeKey: `review-skip:${submitted.id}`,
      partition: `issue:${issue.id}`,
      subject: { kind: 'issue', id: issue.id },
      causationId: submitted.id,
      payload: {
        issueId: issue.id, roleId, submittedEventId: submitted.id, reason,
        summary: `审查员未派出：${detail ?? reason}`,
        automated: true, by: 'workbench', bySessionId: 'workbench',
      },
    })
  }

  async function request(issue, submitted) {
    const roleId = reviewerIdOf(knob(issue, 'autoReviewer'))
    if (roleId === null) return
    if (issue?.state !== 'awaiting_acceptance') return
    if (issue.reviewRequest?.submittedEventId === submitted.id) return
    const role = getRole(roleId)
    if (role === undefined) return skip(issue, submitted, roleId, 'reviewer-missing', `机器人 ${roleId} 不存在`)
    if (role.disabled === true) return skip(issue, submitted, roleId, 'reviewer-disabled', `机器人 ${roleId} 已被禁用`)
    const reviewer = await reviewerModel(role)
    if (reviewer.error) runtime.status.lastAutoReviewError = `${issue.id}: ${reviewer.error}`
    if (knob(issue, 'reviewerDifferentModel') === true) {
      if (reviewer.selection === null) return skip(issue, submitted, roleId, 'reviewer-model-unknown', `取不到审查员 ${roleId} 的有效模型（${reviewer.error ?? '没有默认模型'}），无法确认与跟进会话不同`)
      const sessions = followerSessions(issue)
      if (sessions.length === 0) return skip(issue, submitted, roleId, 'follower-model-unknown', '需求没有可识别的跟进会话，无法确认模型不同')
      for (const sessionId of sessions) {
        const follower = await sessionModel(sessionId)
        if (follower === null) return skip(issue, submitted, roleId, 'follower-model-unknown', `取不到跟进会话 ${sessionId} 的有效模型，无法确认模型不同`)
        if (sameModel(follower, reviewer.selection)) {
          return skip(issue, submitted, roleId, 'same-model', `审查员与跟进会话 ${sessionId} 使用同一模型 ${follower.provider}/${follower.model}`)
        }
      }
    }
    const humanFinal = knob(issue, 'humanFinalAcceptance') !== false
    const sessionId = `session-wb-${randomUUID()}`
    // Bind before the event (as a dispatch by bot id does): the wake reads the
    // binding when it builds the first message and applies the tool policy.
    bindRole(sessionId, roleId)
    if (reviewer.pinned) runtime.store.put('meta', sessionModelKey(sessionId), { value: reviewer.selection })
    runtime.store.put('meta', reviewerSessionKey(sessionId), {
      value: { issueId: issue.id, submittedEventId: submitted.id, at: Date.now() },
    })
    let result
    try {
      result = await emit({
        source: 'workbench',
        type: 'issue.review_requested',
        dedupeKey: `review-request:${submitted.id}`,
        partition: `issue:${issue.id}`,
        subject: { kind: 'issue', id: issue.id },
        causationId: submitted.id,
        payload: {
          issueId: issue.id, roleId, sessionId, submittedEventId: submitted.id,
          model: reviewer.selection, humanFinal,
          summary: reviewBrief(issue, submitted, { humanFinal }),
          wake: { mode: 'fresh' },
          automated: true, by: 'workbench', bySessionId: 'workbench',
        },
      })
    } catch (error) {
      result = { failed: error }
    }
    if (result?.duplicate === true || result?.skipped === true || result?.failed !== undefined) {
      try { bindRole(sessionId, null) } catch { /* the original outcome is what matters */ }
      runtime.store.del('meta', sessionModelKey(sessionId))
      runtime.store.del('meta', reviewerSessionKey(sessionId))
      if (result?.failed !== undefined) throw result.failed
      return
    }
    runtime.status.lastAutoReview = { issueId: issue.id, action: 'requested', roleId, sessionId, at: Date.now() }
  }

  return {
    sessionModel,
    reviewerModel,
    /**
     * Dispatch hook. Never throws: a failed review request is a diagnostic, not
     * a reason to hold the bus (the requirement still waits for a human).
     */
    async onEvent(event, issue) {
      if (event.type !== 'issue.submitted' || issue === undefined) return
      try {
        await request(issue, event)
      } catch (error) {
        runtime.status.lastAutoReviewError = `${issue.id}: ${error?.message ?? error}`
        trace(`review:error ${runtime.status.lastAutoReviewError}`)
      }
    },
  }
}
