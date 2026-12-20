/**
 * Requirement progress: the "state spine" a woken agent picks up from.
 *
 * Each requirement carries one `progress` record on its own state file
 * (`.baton/issues/<id>.json`): what was tried, where it is stuck, what comes
 * next, optional free notes, and the latest rejection note. It is written only
 * by the `issue.progress` event (and the rejection branch of `issue.reviewed`),
 * so it rides the normal write path: event file, folded state file, local bus,
 * with `bySessionId` on every write.
 *
 * Progress is bookkeeping, never a step: folding it does not change the
 * requirement's state or `updatedAt` (the liveness sweep reads `updatedAt` to
 * decide whether a stopped requirement was unblocked), and policy never wakes a
 * session for it. See docs/guides/PROGRESS.md.
 *
 * @module dsh-workbench/progress
 */

/** Longest stored `tried` / `blocker` / `next`, in characters. */
export const PROGRESS_FIELD_LIMIT = 2000
/** Longest stored free-form `notes` (Markdown). */
export const PROGRESS_NOTES_LIMIT = 4000
/** Longest stored rejection note. */
export const PROGRESS_REJECTION_LIMIT = 2000
/** Longest "上次进度" section one wake message may carry. */
export const PROGRESS_WAKE_LIMIT = 3000
/** Appended to any text cut to its limit, so a reader knows it is partial. */
export const TRUNCATION_MARK = '…[已截断]'

/** Fields an agent may write, with their limits. */
export const PROGRESS_FIELDS = Object.freeze({
  tried: PROGRESS_FIELD_LIMIT,
  blocker: PROGRESS_FIELD_LIMIT,
  next: PROGRESS_FIELD_LIMIT,
  notes: PROGRESS_NOTES_LIMIT,
})

/** Wakes that resume earlier work and therefore carry the last progress. */
export const PROGRESS_WAKE_TYPES = Object.freeze(['issue.started', 'issue.recovery', 'issue.reviewed', 'issue.unblocked', 'task.recovery'])

/** Cut `text` to `limit` characters, marking the cut. */
export function clip(text, limit) {
  if (typeof text !== 'string' || text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - TRUNCATION_MARK.length))}${TRUNCATION_MARK}`
}

/** Trimmed, clipped text; null for empty or non-string input. */
function cleanText(value, limit) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : clip(trimmed, limit)
}

/**
 * Validate a progress write from a tool or the panel.
 *
 * `undefined` keeps a field, a string sets it (an empty string clears it), and
 * anything else is refused. At least one field must be present.
 *
 * @param input - `{ tried?, blocker?, next?, notes? }`.
 * @returns the patch to emit, already trimmed and clipped (`null` = clear).
 */
export function progressPatch(input) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const patch = {}
  for (const [field, limit] of Object.entries(PROGRESS_FIELDS)) {
    const value = source[field]
    if (value === undefined) continue
    if (typeof value !== 'string') throw new Error(`${field} must be a string`)
    patch[field] = cleanText(value, limit)
  }
  if (Object.keys(patch).length === 0) throw new Error('nothing to record: pass at least one of tried, blocker, next, notes')
  return patch
}

/** The stored progress of an issue, normalized; null when there is none. */
export function readProgress(issue) {
  const raw = issue?.progress
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const progress = {}
  for (const [field, limit] of Object.entries(PROGRESS_FIELDS)) progress[field] = cleanText(raw[field], limit)
  progress.updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : null
  progress.bySessionId = typeof raw.bySessionId === 'string' ? raw.bySessionId : null
  const rejection = raw.rejection
  progress.rejection = rejection !== null && typeof rejection === 'object'
    ? {
        note: cleanText(rejection.note, PROGRESS_REJECTION_LIMIT),
        by: typeof rejection.by === 'string' ? rejection.by : null,
        at: typeof rejection.at === 'number' ? rejection.at : null,
      }
    : null
  return progress
}

/** Whether a normalized record holds anything worth showing. */
function hasContent(progress) {
  if (progress === null) return false
  return Object.keys(PROGRESS_FIELDS).some(field => progress[field] !== null) || Boolean(progress.rejection?.note)
}

/**
 * Fold one `issue.progress` event. Fields absent from the payload are kept;
 * state and `updatedAt` of the requirement are deliberately left alone.
 */
export function foldProgress(issue, event) {
  const payload = event.payload ?? {}
  const current = readProgress(issue) ?? { tried: null, blocker: null, next: null, notes: null, rejection: null }
  const next = { ...current }
  let touched = false
  for (const [field, limit] of Object.entries(PROGRESS_FIELDS)) {
    if (!Object.hasOwn(payload, field) || payload[field] === undefined) continue
    next[field] = cleanText(payload[field], limit)
    touched = true
  }
  if (!touched) return issue
  next.updatedAt = event.ts
  next.bySessionId = typeof payload.bySessionId === 'string' ? payload.bySessionId : null
  return { ...issue, progress: next }
}

/**
 * The progress a rejection leaves behind: the latest verdict note replaces the
 * previous one (the full history stays in the comment stream), and the agent's
 * own `blocker` is not touched, so nothing is duplicated or overwritten.
 */
export function rejectionProgress(issue, payload, ts) {
  const current = readProgress(issue) ?? { tried: null, blocker: null, next: null, notes: null, updatedAt: null, bySessionId: null }
  return {
    ...current,
    rejection: {
      note: cleanText(payload?.note, PROGRESS_REJECTION_LIMIT),
      by: typeof payload?.by === 'string' ? payload.by : null,
      at: ts,
    },
  }
}

/** One wake-message section with the last progress; '' when there is none. */
export function progressWakeSection(issue) {
  const progress = readProgress(issue)
  if (!hasContent(progress)) return ''
  const stamp = progress.updatedAt === null ? '' : `（${new Date(progress.updatedAt).toISOString()}${progress.bySessionId ? ` · ${progress.bySessionId}` : ''}）`
  const lines = [`上次进度${stamp}：`]
  if (progress.tried !== null) lines.push(`- 试过：${progress.tried}`)
  if (progress.blocker !== null) lines.push(`- 卡在：${progress.blocker}`)
  if (progress.next !== null) lines.push(`- 下一步：${progress.next}`)
  if (progress.rejection?.note) lines.push(`- 最近一次打回批注：${progress.rejection.note}`)
  if (progress.notes !== null) lines.push(`- 备注：${progress.notes}`)
  return clip(lines.join('\n'), PROGRESS_WAKE_LIMIT)
}

/** Reminder appended to the start and rejection wakes. */
export function progressReminder(issueId) {
  return `关键节点（换思路、被卡住、结束本轮前）调用 baton_progress_update（issueId=${issueId}，tried/blocker/next）记下试过什么、卡在哪、下一步；续跑或打回时会带给接手的人。`
}
