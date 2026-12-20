/**
 * MR webhook linkage: turn merge-request comments and new PR commits into
 * requirement events (docs/guides/CI-LINK.md, docs/guides/REVIEW-NOTIFY.md).
 *
 * Two halves, matching the two-stage bus:
 *
 * 1. Ingress (`mrGithubPayload`, called by ingress-http.js) only *normalizes*:
 *    GitHub `issue_comment` (PR comments only), `pull_request_review_comment`
 *    and `pull_request_review` bodies are slimmed to the flat `mr_comment`
 *    shape below and appended as `external.received`. Nothing here wakes or
 *    reads requirements.
 * 2. Dispatch (`createMrLink().onEvent`, a producer like auto-review.js /
 *    ci-link.js) reads an `external.received`:
 *    - a comment/review on a linked merge request becomes `issue.commented`
 *      (the existing L2 wake of the follower; an accepted requirement reopens);
 *    - a new commit (`opened` / `reopened` / `synchronize`) on a PR linked to
 *      an in-progress or awaiting-acceptance requirement becomes
 *      `issue.mr_review_requested`, which opens a fresh session for the
 *      configured `mrReviewer` bot to do a read-only review.
 *
 * Both paths are idempotent by the comment / PR commit, never throw out of
 * dispatch, and report their outcome in `runtime.status.lastMrLink` (errors in
 * `runtime.status.lastMrLinkError`).
 *
 * @module dsh-baton-loop/mr-link
 */
import { createHash, randomUUID } from 'node:crypto'
import { matchIssue, signalOf } from './ci-link.js'
import { sessionModelKey } from '../runtime/auto-review.js'

/** GitHub webhook events the ingress slims and the linker reads. */
export const MR_GITHUB_EVENTS = Object.freeze(['issue_comment', 'pull_request_review_comment', 'pull_request_review'])

/** Comment actions delivered to the linked requirement (missing = created). */
const COMMENT_ACTIONS = new Set(['created', 'submitted'])
/** PR actions that count as a new head to review. */
const PUSH_ACTIONS = new Set(['opened', 'reopened', 'synchronize'])
/** Requirement states whose new PR commits get a reviewer session. */
const REVIEW_STATES = new Set(['in_progress', 'awaiting_acceptance'])

/** Whether a queued MR review request still describes the current requirement. */
export function mrReviewStillWanted(issue, event) {
  if (issue === null || issue === undefined || !REVIEW_STATES.has(issue.state)) return false
  return issue.mrReview?.sessionId === event?.payload?.sessionId
    && issue.mrReview?.headSha === event?.payload?.headSha
}

/** Longest comment body kept in the bus payload. */
const MAX_BODY = 4_000
/** Longest comment body quoted in the wake summary. */
const MAX_EXCERPT = 1_000

const text = (value, limit = 500) => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, limit) : undefined)
const strings = values => (Array.isArray(values) ? values.map(value => text(value, 255)).filter(Boolean) : [])
const clip = (value, limit) => (value.length > limit ? `${value.slice(0, limit)}…` : value)

/** A comment (or review) as kept in the bus payload; the body is bounded. */
function commentOf(raw) {
  if (raw === null || typeof raw !== 'object') return {}
  const comment = {}
  if (typeof raw.id === 'number' || typeof raw.id === 'string') comment.id = typeof raw.id === 'string' ? raw.id.slice(0, 200) : raw.id
  if (typeof raw.body === 'string') comment.body = raw.body.trim().slice(0, MAX_BODY)
  const author = text(raw.user?.login, 200)
  if (author !== undefined) comment.author = author
  const authorType = text(raw.user?.type, 64)
  if (authorType !== undefined) comment.authorType = authorType
  const url = text(raw.html_url, 1000)
  if (url !== undefined) comment.url = url
  return comment
}

function slim(eventName, body, fields, comment) {
  return {
    kind: 'mr_comment',
    githubEvent: eventName,
    action: text(body.action, 64) ?? null,
    repository: text(body.repository?.full_name, 255) ?? null,
    ...fields,
    comment,
  }
}

/**
 * Slim one GitHub webhook body into the flat `mr_comment` payload the bus
 * stores, or undefined when this event is not a merge-request comment/review
 * (the body is then stored as before).
 *
 * - `issue_comment`: only comments on a PR (`issue.pull_request != null`);
 *   branch/sha are absent from this webhook and stay unset.
 * - `pull_request_review_comment`: PR fields come from `body.pull_request`,
 *   the comment from `body.comment`.
 * - `pull_request_review`: PR fields from `body.pull_request`, the comment
 *   from `body.review` (id/body/user/html_url).
 *
 * @param eventName - the `x-github-event` header.
 * @param body - parsed webhook body.
 */
export function mrGithubPayload(eventName, body) {
  if (!MR_GITHUB_EVENTS.includes(eventName) || body === null || typeof body !== 'object') return undefined
  if (eventName === 'issue_comment') {
    if (body.issue?.pull_request == null) return undefined
    const fields = {}
    const url = text(body.issue.html_url, 1000)
    if (url !== undefined) fields.url = url
    if (Number.isInteger(body.issue.number)) fields.number = body.issue.number
    return slim(eventName, body, fields, commentOf(body.comment))
  }
  const pr = body.pull_request ?? {}
  const fields = {}
  const url = text(pr.html_url, 1000)
  if (url !== undefined) fields.url = url
  if (Number.isInteger(pr.number)) fields.number = pr.number
  const branch = text(pr.head?.ref, 255)
  if (branch !== undefined) fields.branch = branch
  const sha = text(pr.head?.sha, 64)
  if (sha !== undefined) fields.sha = sha
  return slim(eventName, body, fields, commentOf(eventName === 'pull_request_review' ? body.review : body.comment))
}

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime (`store`, `status`).
 * @param {(message: string) => void} deps.trace debug sink.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(id: string) => (object|undefined)} deps.getRole one bot.
 * @param {(sessionId: string, roleId: (string|null)) => unknown} deps.bindRole bind a bot to a session.
 * @param {(role: object) => Promise<{selection: object|null, pinned: boolean, error?: string}>} deps.reviewerModel effective model for a reviewer bot.
 * @param {string[]} deps.ignoreAuthors comment authors to skip (case-insensitive).
 */
export function createMrLink({ runtime, trace = () => {}, emit, knob, getRole, bindRole, reviewerModel, ignoreAuthors = [] }) {
  const ignored = new Set((Array.isArray(ignoreAuthors) ? ignoreAuthors : [])
    .filter(value => typeof value === 'string')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean))

  function diagnose(event, outcome) {
    runtime.status.lastMrLink = { eventId: event?.id, at: Date.now(), ...outcome }
    if (outcome.ok === false) trace(`mr-link:${outcome.reason ?? 'skip'} ${event?.id ?? ''}${outcome.detail === undefined ? '' : ` ${outcome.detail}`}`)
  }

  const issues = () => (runtime.store?.entries('issues') ?? []).map(([, row]) => row.issue).filter(Boolean)
  const readIssue = id => runtime.store?.get('issues', id)?.issue
  const sourceOf = event => `external:${event.source ?? 'external'}`

  function commentSignal(payload) {
    return {
      kind: 'mr_comment',
      issueId: text(payload.issueId, 200),
      branches: [...new Set([text(payload.branch, 255), ...strings(payload.branches)].filter(Boolean))],
      sha: text(payload.sha, 64),
      url: text(payload.url, 1000),
    }
  }

  /** A comment / review event → `issue.commented` on the linked requirement. */
  async function comment(event, payload) {
    const raw = payload.comment !== null && typeof payload.comment === 'object' ? payload.comment : {}
    const action = payload.action === undefined || payload.action === null || payload.action === '' ? 'created' : payload.action
    if (!COMMENT_ACTIONS.has(action)) return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'unsupported-action', detail: String(action) })
    const author = typeof raw.author === 'string' ? raw.author.trim().slice(0, 200) : ''
    const authorType = typeof raw.authorType === 'string' ? raw.authorType.trim() : ''
    if (authorType === 'Bot') return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'bot-author', detail: author || undefined })
    if (author !== '' && ignored.has(author.toLowerCase())) return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'ignored-author', detail: author })
    const body = typeof raw.body === 'string' ? raw.body.trim().slice(0, MAX_BODY) : ''
    if (body === '') return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'empty-body', detail: author || undefined })
    const signal = commentSignal(payload)
    const match = matchIssue(signal, issues())
    if (match.issueId === undefined) return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'no-match', detail: match.reason })
    const issue = readIssue(match.issueId)
    if (issue === undefined) return diagnose(event, { ok: false, kind: 'mr_comment', reason: 'no-match', issueId: match.issueId })
    if (issue.state === 'closed') return diagnose(event, { ok: false, kind: 'mr_comment', issueId: match.issueId, reason: 'closed' })
    // Requirement comments are stored as strings (project-files.js validates
    // `comment.id` and `comment.actor` as strings); GitHub sends numeric ids.
    const commentId = raw.id === undefined || raw.id === null
      ? `h-${createHash('sha256').update(`${signal.url ?? match.issueId}|${author}|${body}`).digest('hex').slice(0, 24)}`
      : String(raw.id).slice(0, 200)
    const dedupeKey = `mr-comment:${signal.url ?? match.issueId}:${commentId}`
    if (runtime.store?.get('dedupe', dedupeKey) !== undefined) {
      return diagnose(event, { ok: false, kind: 'mr_comment', issueId: match.issueId, reason: 'duplicate', dedupeKey })
    }
    const actor = author === '' ? 'unknown' : author
    const summary = `MR 评论（评论人：${actor}，MR 链接：${signal.url ?? '（无）'}）：${clip(body, MAX_EXCERPT)}`
    let result
    try {
      result = await emit({
        source: 'workbench',
        type: 'issue.commented',
        partition: `issue:${match.issueId}`,
        subject: { kind: 'issue', id: match.issueId },
        causationId: event.id,
        dedupeKey,
        payload: {
          issueId: match.issueId,
          comment: { id: commentId, actor, body },
          summary,
          via: 'mr',
          externalEventId: event.id,
          automated: true,
          by: 'mr',
          bySessionId: sourceOf(event),
          // A human comment reopens accepted work; external MR comments reuse
          // that same transition (foldIssue applies it only from `accepted`).
          ...(issue.state === 'accepted' ? { state: 'in_progress' } : {}),
        },
      })
    } catch (error) {
      result = { failed: error }
    }
    if (result?.duplicate === true || result?.skipped === true || result?.failed !== undefined) {
      if (result?.failed !== undefined) runtime.status.lastMrLinkError = `${event.id}: ${result.failed?.message ?? result.failed}`
      return diagnose(event, {
        ok: false,
        kind: 'mr_comment',
        issueId: match.issueId,
        reason: result?.duplicate === true ? 'duplicate' : result?.skipped === true ? 'skipped' : 'emit-failed',
        dedupeKey,
      })
    }
    diagnose(event, { ok: true, kind: 'mr_comment', outcome: 'commented', issueId: match.issueId, via: match.via, commentId, dedupeKey })
  }

  /** Undo the role binding and model pin of a session whose emit did not land. */
  function rollback(sessionId) {
    try { bindRole(sessionId, null) } catch (error) { trace(`mr-link:unbind ${sessionId}: ${error?.message ?? error}`) }
    try { runtime.store?.del('meta', sessionModelKey(sessionId)) } catch (error) { trace(`mr-link:unpin ${sessionId}: ${error?.message ?? error}`) }
  }

  /** A new commit on a linked PR → fresh read-only reviewer session. */
  async function review(event, payload) {
    const action = typeof payload.action === 'string' ? payload.action.trim() : ''
    if (!PUSH_ACTIONS.has(action)) return diagnose(event, { ok: false, kind: 'pr', reason: 'unsupported-action', detail: action || undefined })
    const parsed = signalOf(event)
    if (parsed === null) return diagnose(event, { ok: false, kind: 'pr', reason: 'not-a-pr-signal' })
    if (parsed.error) return diagnose(event, { ok: false, kind: 'pr', reason: 'invalid-pr', detail: parsed.error })
    const { signal } = parsed
    if (signal.state !== 'open') {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: signal.issueId, reason: 'pr-state', detail: signal.state })
    }
    if (signal.sha === undefined) return diagnose(event, { ok: false, kind: 'pr', reason: 'missing-sha' })
    const match = matchIssue(signal, issues())
    if (match.issueId === undefined) return diagnose(event, { ok: false, kind: 'mr_review', reason: 'no-match', detail: match.reason, headSha: signal.sha, prUrl: signal.url })
    const issue = readIssue(match.issueId)
    if (issue === undefined) return diagnose(event, { ok: false, kind: 'mr_review', reason: 'no-match', issueId: match.issueId })
    if (issue.state === 'closed') return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'closed' })
    if (!REVIEW_STATES.has(issue.state)) {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'state', detail: String(issue.state) })
    }
    const roleId = String(knob(issue, 'mrReviewer') ?? '').trim()
    if (roleId === '' || roleId.toLowerCase() === 'none') {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'disabled' })
    }
    const role = getRole(roleId)
    if (role === undefined) {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'reviewer-missing', roleId, detail: roleId })
    }
    if (role.disabled === true) {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'reviewer-disabled', roleId, detail: roleId })
    }
    const sha = signal.sha
    const prUrl = signal.url
    const dedupeKey = `mr-review:${match.issueId}:${prUrl}:${sha}`
    if (runtime.store?.get('dedupe', dedupeKey) !== undefined) {
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'duplicate', dedupeKey })
    }
    const sessionId = `session-wb-${randomUUID()}`
    // Bind before the event: the wake reads the binding when it builds the
    // first message and applies the bot's tool policy.
    bindRole(sessionId, roleId)
    let reviewer
    try {
      reviewer = await reviewerModel(role)
    } catch (error) {
      rollback(sessionId)
      const detail = String(error?.message ?? error)
      runtime.status.lastMrLinkError = `${event.id}: ${detail}`
      return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'reviewer-model', detail, dedupeKey })
    }
    const selection = reviewer?.selection ?? null
    if (reviewer?.error) runtime.status.lastMrLinkError = `${event.id}: ${reviewer.error}`
    if (reviewer?.pinned === true && selection !== null) runtime.store.put('meta', sessionModelKey(sessionId), { value: selection })
    const branch = signal.branches[0]
    const issueTitle = typeof issue.title === 'string' && issue.title !== '' ? issue.title : '（无标题）'
    const summary = [
      `MR 有新提交，请只读审查需求 ${issue.id}「${issueTitle}」。`,
      `MR 链接：${prUrl}${Number.isInteger(signal.number) ? `（#${signal.number}）` : ''}`,
      `标题：${signal.title ?? issueTitle}`,
      `提交：${sha}`,
      `分支：${branch ?? '（未提供）'}`,
      '这是 MR 新提交触发的代码审查，不是验收提交：只读审查；把结论用 baton_issue_comment 发到需求；不要改代码、不要改状态、不要调用 baton_issue_review；不要提交。',
    ].join('\n')
    let result
    try {
      result = await emit({
        source: 'workbench',
        type: 'issue.mr_review_requested',
        partition: `issue:${match.issueId}`,
        subject: { kind: 'issue', id: match.issueId },
        causationId: event.id,
        dedupeKey,
        payload: {
          issueId: match.issueId,
          roleId,
          sessionId,
          headSha: sha,
          prUrl,
          summary,
          wake: { mode: 'fresh' },
          automated: true,
          by: 'mr',
          bySessionId: sourceOf(event),
          via: 'mr',
          externalEventId: event.id,
          previousSessionId: typeof issue.mrReview?.sessionId === 'string' ? issue.mrReview.sessionId : undefined,
          ...(selection === null ? {} : { model: selection }),
        },
      })
    } catch (error) {
      result = { failed: error }
    }
    if (result?.duplicate === true || result?.skipped === true || result?.failed !== undefined) {
      rollback(sessionId)
      if (result?.failed !== undefined) {
        const detail = String(result.failed?.message ?? result.failed)
        runtime.status.lastMrLinkError = `${event.id}: ${detail}`
        return diagnose(event, { ok: false, kind: 'mr_review', issueId: match.issueId, reason: 'emit-failed', detail, dedupeKey })
      }
      return diagnose(event, {
        ok: false,
        kind: 'mr_review',
        issueId: match.issueId,
        reason: result?.duplicate === true ? 'duplicate' : 'skipped',
        dedupeKey,
      })
    }
    diagnose(event, {
      ok: true,
      kind: 'mr_review',
      outcome: 'review-requested',
      issueId: match.issueId,
      via: match.via,
      roleId,
      sessionId,
      headSha: sha,
      prUrl,
      dedupeKey,
    })
  }

  return {
    /**
     * Dispatch hook. Reads only `external.received` and never throws: a
     * rejected comment or review is a diagnostic, not a reason to hold the bus.
     */
    async onEvent(event) {
      if (event?.type !== 'external.received') return
      try {
        const payload = event.payload ?? {}
        if (payload.kind === 'mr_comment') await comment(event, payload)
        else if (payload.kind === 'pr') await review(event, payload)
      } catch (error) {
        const detail = String(error?.message ?? error)
        runtime.status.lastMrLink = { eventId: event?.id, at: Date.now(), ok: false, reason: 'error', detail }
        runtime.status.lastMrLinkError = `${event.id}: ${detail}`
        trace(`mr-link:error ${runtime.status.lastMrLinkError}`)
      }
    },
  }
}
