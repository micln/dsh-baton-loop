/**
 * Per-project stage definitions and the stage fold: the pure half of
 * multi-stage requirements (docs/guides/STAGES.md).
 *
 * A project opts in with `<workspace>/.baton/stages.json`:
 *
 *     { "version": 1, "stages": [{ id, label, bot?, reviewer?, maxRounds?, timeoutMs?, gate?, criteria? }] }
 *
 * No file (or an empty list) means no stages, and every fold below returns its
 * input untouched: the requirement records keep exactly the keys they had.
 * An invalid file is reported and treated as "no stages"; it never makes the
 * project unavailable (a broken `settings.json` would).
 *
 * This module imports nothing from issue.js: `foldIssue` calls `foldStage`, so
 * the dependency must point one way only.
 *
 * @module dsh-baton-loop/stage-model
 */
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { rejectionProgress } from './progress.js'

/** Project file holding the stage definitions. */
export const STAGES_RELATIVE = join('.baton', 'stages.json')
/** At most this many stages per project. */
export const MAX_STAGES = 12
/** Longest stored stage output, in characters (the bus refuses payloads > 16 KiB). */
export const STAGE_OUTPUT_LIMIT = 3000
/** Longest stage brief a wake carries. */
export const STAGE_BRIEF_LIMIT = 8000
/** Gates a stage may declare. */
export const STAGE_GATES = Object.freeze(['none', 'reviewer', 'human'])

const STAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const STAGE_KEYS = new Set(['id', 'label', 'bot', 'reviewer', 'maxRounds', 'timeoutMs', 'gate', 'criteria'])
const MAX_TIMEOUT = 30 * 86_400_000

/** Cut text to `limit` characters, marking the cut. */
export function clipText(text, limit) {
  if (typeof text !== 'string') return ''
  const value = text.trim()
  if (value.length <= limit) return value
  const mark = '…[已截断]'
  return `${value.slice(0, limit - mark.length)}${mark}`
}

/**
 * Validate a stage list. Strict: an unknown key, a duplicate id or an out of
 * range number is an error, because a silently ignored typo (`maxRound`) would
 * quietly remove a limit the project relies on.
 * @param raw - parsed `stages` array.
 * @returns `{ stages }` (frozen, possibly empty) or `{ error }`.
 */
export function parseStages(raw) {
  if (!Array.isArray(raw)) return { error: 'stages must be an array' }
  if (raw.length > MAX_STAGES) return { error: `at most ${MAX_STAGES} stages` }
  const seen = new Set()
  const stages = []
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    const at = `stages[${index}]`
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return { error: `${at} must be an object` }
    const unknown = Object.keys(item).find(key => !STAGE_KEYS.has(key))
    if (unknown !== undefined) return { error: `${at}.${unknown} is not a stage field` }
    if (typeof item.id !== 'string' || !STAGE_ID.test(item.id)) return { error: `${at}.id must match ${STAGE_ID}` }
    if (seen.has(item.id)) return { error: `${at}.id "${item.id}" is duplicated` }
    seen.add(item.id)
    if (typeof item.label !== 'string' || item.label.trim() === '' || item.label.length > 80) return { error: `${at}.label must be 1-80 characters` }
    const stage = { id: item.id, label: item.label.trim(), gate: 'none' }
    for (const key of ['bot', 'reviewer']) {
      if (item[key] === undefined) continue
      if (typeof item[key] !== 'string' || item[key].trim() === '' || item[key].length > 64) return { error: `${at}.${key} must be a bot id` }
      stage[key] = item[key].trim()
    }
    if (item.maxRounds !== undefined) {
      if (!Number.isInteger(item.maxRounds) || item.maxRounds < 1 || item.maxRounds > 50) return { error: `${at}.maxRounds must be an integer 1-50` }
      stage.maxRounds = item.maxRounds
    }
    if (item.timeoutMs !== undefined) {
      if (!Number.isInteger(item.timeoutMs) || item.timeoutMs < 1000 || item.timeoutMs > MAX_TIMEOUT) return { error: `${at}.timeoutMs must be an integer 1000-${MAX_TIMEOUT}` }
      stage.timeoutMs = item.timeoutMs
    }
    if (item.gate !== undefined) {
      if (!STAGE_GATES.includes(item.gate)) return { error: `${at}.gate must be one of ${STAGE_GATES.join(' | ')}` }
      stage.gate = item.gate
    }
    if (item.criteria !== undefined) {
      if (!Array.isArray(item.criteria) || item.criteria.length > 20) return { error: `${at}.criteria must be an array of at most 20` }
      const criteria = []
      for (let n = 0; n < item.criteria.length; n += 1) {
        const criterion = item.criteria[n]
        const where = `${at}.criteria[${n}]`
        if (criterion === null || typeof criterion !== 'object' || Array.isArray(criterion)) return { error: `${where} must be an object` }
        if (Object.keys(criterion).some(key => key !== 'text' && key !== 'command')) return { error: `${where} only takes text and command` }
        if (typeof criterion.text !== 'string' || criterion.text.trim() === '' || criterion.text.length > 2000) return { error: `${where}.text must be 1-2000 characters` }
        if (criterion.command !== undefined && (typeof criterion.command !== 'string' || criterion.command.length > 2000)) return { error: `${where}.command must be a string of at most 2000 characters` }
        // Namespaced ids: the last stage's evidence rides `baton_issue_submit`
        // next to the requirement's own `crit-N` rows, so they must not collide.
        const entry = { id: `${item.id}.${n + 1}`, text: criterion.text.trim() }
        if (typeof criterion.command === 'string' && criterion.command.trim() !== '') entry.command = criterion.command.trim()
        criteria.push(Object.freeze(entry))
      }
      stage.criteria = Object.freeze(criteria)
    }
    stages.push(Object.freeze(stage))
  }
  return { stages: Object.freeze(stages) }
}

/** Parse the whole file body. */
export function parseStagesFile(text) {
  let parsed
  try { parsed = JSON.parse(text) } catch (error) { return { error: `invalid JSON: ${error.message}` } }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) return { error: 'expected { "version": 1, "stages": [...] }' }
  if (Object.keys(parsed).some(key => key !== 'version' && key !== 'stages')) return { error: 'only version and stages are allowed at the top level' }
  return parseStages(parsed.stages ?? [])
}

const cache = new Map()

/**
 * Stage definitions of one workspace, re-read when the file changes.
 * @returns `{ stages, error? }`; `stages` is null when the project has none
 *   (no file, empty list) or the file is invalid (then `error` says why).
 */
export function readProjectStages(workspacePath) {
  if (typeof workspacePath !== 'string' || workspacePath === '') return { stages: null }
  const path = join(workspacePath, STAGES_RELATIVE)
  let stat
  try { stat = lstatSync(path) } catch (error) {
    cache.delete(path)
    return error?.code === 'ENOENT' ? { stages: null } : { stages: null, error: `${STAGES_RELATIVE}: ${error.message}` }
  }
  if (!stat.isFile()) return { stages: null, error: `${STAGES_RELATIVE}: not a regular file` }
  const stamp = `${stat.mtimeMs}:${stat.size}`
  const hit = cache.get(path)
  if (hit?.stamp === stamp) return hit.result
  let result
  try {
    const parsed = parseStagesFile(readFileSync(path, 'utf8'))
    result = parsed.error !== undefined
      ? { stages: null, error: `${STAGES_RELATIVE}: ${parsed.error}` }
      : { stages: parsed.stages.length === 0 ? null : parsed.stages }
  } catch (error) {
    result = { stages: null, error: `${STAGES_RELATIVE}: ${error.message}` }
  }
  cache.set(path, { stamp, result })
  return result
}

/** Drop cached reads; used by the editor after it writes the file. */
export function clearStagesCache() {
  cache.clear()
}

/** Index of a stage id in a definition list, -1 when absent. */
export function stageIndex(stages, id) {
  return Array.isArray(stages) ? stages.findIndex(stage => stage.id === id) : -1
}

/** Rounds started in the current stage (1 on entry). */
export function roundsOf(issue, stageId = issue?.stage) {
  const value = issue?.stageRounds?.[stageId]
  return Number.isInteger(value) ? value : 0
}

/** One stage's criteria as brief lines. */
function criteriaLines(stage) {
  const criteria = stage.criteria ?? []
  if (criteria.length === 0) return ['本阶段验收标准：无。']
  return ['本阶段验收标准（推进时用 evidence 逐条给证据：有 command 的写 command + exitCode=0，没有 command 的写 verdict）：',
    ...criteria.map((criterion, n) => `${n + 1}. [${criterion.id}] ${criterion.text}${criterion.command ? ` — 命令：\`${criterion.command}\`` : '（人工判定）'}`)]
}

/** 更早上游阶段摘要的单行上限（字符）。 */
const OLDER_OUTPUT_SUMMARY_LIMIT = 200
/** 截断标记与查看完整产出的指引。 */
const TRUNCATED_MARK = '…[已截断]'
const TRUNCATED_NOTE = '…（已截断，完整上游产出用 baton_issue_get 的 stageOutputs 查看）'
const MULTI_UPSTREAM_HEADER = '上游阶段产出（最近一个有产出的阶段给全文，更早阶段仅摘要或省略；完整内容用 baton_issue_get 的 stageOutputs 查看）：'
const OLDER_UPSTREAM_HEADER = '更早的上游阶段（仅摘要）：'

/** 当前阶段之前、stageOutputs 中有文本的 upstream 阶段，按阶段顺序排列；最后一个就是最近的上游。 */
export function upstreamOutputs(issue, stages, stageId) {
  const index = stageIndex(stages, stageId)
  if (index <= 0) return []
  return stages.slice(0, index)
    .filter(stage => issue?.stageOutputs?.[stage.id] !== undefined)
    .map(stage => {
      const value = issue.stageOutputs[stage.id]
      return { stage, text: typeof value?.text === 'string' ? value.text : '' }
    })
}

/** 更早上游阶段的一行摘要：`- 标题（id）：前 N 字`，多行压成单行。 */
export function olderOutputsSummary(outputs, limit = OLDER_OUTPUT_SUMMARY_LIMIT) {
  return outputs.map(({ stage, text }) => {
    const summary = clipText(String(text ?? '').replace(/\s+/g, ' ').trim(), limit)
    return `- ${stage.label}（${stage.id}）：${summary === '' ? '（无文本）' : summary}`
  })
}

/** 把单行截到预算内；预算放不下截断标记时只取前缀（仅在极端超长时发生）。 */
function clipToBudget(text, budget) {
  if (budget <= 0) return ''
  if (text.length <= budget) return text
  if (budget <= TRUNCATED_MARK.length) return text.slice(0, budget)
  return `${text.slice(0, budget - TRUNCATED_MARK.length)}${TRUNCATED_MARK}`
}

/**
 * 头部（当前阶段行 / criteria / 批注）的极端超长兜底：按行均分预算截断，
 * 保证头部不超过 maxChars，也绝不切到后面的收尾指令。
 */
function fitHeadLines(lines, maxChars) {
  const joined = lines.join('\n')
  if (joined.length <= maxChars) return joined
  let remaining = maxChars - Math.max(0, lines.length - 1)
  const out = []
  for (let i = 0; i < lines.length; i += 1) {
    const left = lines.length - i
    const share = Math.max(0, Math.floor(remaining / left))
    const line = clipToBudget(lines[i], share)
    out.push(line)
    remaining -= line.length
  }
  return out.join('\n')
}

/** 只有一个上游阶段：沿用原格式（标题下直接给全文），超长时截断并带标记。 */
function singleUpstreamSection(item, sectionBudget) {
  const prefix = `上游阶段产出：\n### ${item.stage.label}（${item.stage.id}）\n`
  const raw = item.text
  if (prefix.length + raw.length <= sectionBudget) return { section: prefix + raw, truncated: false }
  const allowed = sectionBudget - 1 - TRUNCATED_NOTE.length - prefix.length
  if (allowed < 8) return null
  return { section: prefix + clipText(raw, allowed), truncated: true }
}

/**
 * 多个上游阶段：最近一个有产出的阶段给全文（单条仍受 STAGE_OUTPUT_LIMIT 限制），
 * 更早阶段只给一行摘要；预算不够时先省略/缩短更早摘要，保住最近全文与收尾指令。
 */
function multipleUpstreamSection(outputs, sectionBudget) {
  const latest = outputs[outputs.length - 1]
  const older = outputs.slice(0, -1)
  const latestHeading = `### ${latest.stage.label}（${latest.stage.id}）`
  const prefix = `${MULTI_UPSTREAM_HEADER}\n${latestHeading}\n`
  const raw = latest.text
  const capped = raw.length > STAGE_OUTPUT_LIMIT
  const latestText = capped ? clipText(raw, STAGE_OUTPUT_LIMIT) : raw
  let truncated = capped
  let budget = sectionBudget - (truncated ? 1 + TRUNCATED_NOTE.length : 0)
  let allowed = budget - prefix.length
  if (allowed < 8) return null
  let section
  if (latestText.length <= allowed) {
    section = prefix + latestText
  } else {
    // 最近全文放不下：进一步按总预算截断，并预留末尾的截断指引。
    budget = sectionBudget - 1 - TRUNCATED_NOTE.length
    allowed = budget - prefix.length
    if (allowed < 8) return null
    section = prefix + clipText(latestText, allowed)
    truncated = true
  }
  if (older.length > 0) {
    const olderLines = olderOutputsSummary(older)
    const room = budget - section.length
    const full = `\n${OLDER_UPSTREAM_HEADER}\n${olderLines.join('\n')}`
    if (full.length <= room) {
      section += full
    } else {
      const omission = n => `- …（另有 ${n} 个更早阶段省略，完整内容用 baton_issue_get 的 stageOutputs 查看）`
      let tail = null
      for (let kept = olderLines.length - 1; kept >= 0; kept -= 1) {
        const lines = [...olderLines.slice(0, kept), omission(older.length - kept)]
        const candidate = `\n${OLDER_UPSTREAM_HEADER}\n${lines.join('\n')}`
        if (section.length + candidate.length <= budget) { tail = candidate; break }
      }
      if (tail === null) {
        const candidate = `\n${OLDER_UPSTREAM_HEADER}\n${omission(older.length)}`
        if (section.length + candidate.length <= budget) tail = candidate
      }
      if (tail !== null) section += tail
    }
  }
  return { section, truncated }
}

/**
 * The text a session receives when the requirement enters `stage`: which
 * stage, its criteria, the nearest upstream output in full with older ones
 * summarised, and what to call when done. The closing instructions are always
 * kept whole; truncation only ever eats upstream/summary text.
 */
export function stageBrief(issue, stages, stageId, { note } = {}) {
  const index = stageIndex(stages, stageId)
  const stage = stages[index]
  const last = index === stages.length - 1
  const headLines = [
    `需求 ${issue.id}「${issue.title}」当前阶段 ${index + 1}/${stages.length}：${stage.label}（${stage.id}）。需求正文与验收标准用 baton_issue_get 查看。`,
    ...criteriaLines(stage),
  ]
  if (typeof note === 'string' && note.trim() !== '') headLines.push(`本阶段被打回，批注：${note.trim()}`)
  const tailLines = [
    last
      ? `这是最后一个阶段：做完调用 baton_issue_submit（issueId=${issue.id}），evidence 同时覆盖需求验收标准与本阶段标准。`
      : `做完本阶段调用 baton_stage_advance（issueId=${issue.id}，output=本阶段的结构化产出，下游阶段会读到它）。`,
    `卡住就调用 baton_issue_block（issueId=${issue.id}，reason=原因），别默默停下。`,
  ]
  const tailText = tailLines.join('\n')
  // 收尾指令永远完整保留；只有头部本身（超长 criteria/批注）极端超预算时才按行截断头部。
  const headMax = Math.max(0, STAGE_BRIEF_LIMIT - tailText.length - 1)
  const head = fitHeadLines(headLines, headMax)
  const parts = []
  if (head !== '') parts.push(head)
  const outputs = upstreamOutputs(issue, stages, stageId)
  if (outputs.length > 0) {
    const sectionBudget = STAGE_BRIEF_LIMIT - tailText.length - head.length - 2
    const built = outputs.length === 1
      ? singleUpstreamSection(outputs[0], sectionBudget)
      : multipleUpstreamSection(outputs, sectionBudget)
    if (built !== null) {
      parts.push(built.section)
      // 截断提示放在收尾指令之前，收尾指令始终是最后两行且完整。
      if (built.truncated) parts.push(TRUNCATED_NOTE)
      parts.push(tailText)
      return parts.join('\n')
    }
  }
  parts.push(tailText)
  return parts.join('\n')
}

/** Stage counters on entering `stageId` at `ts`. */
function entered(issue, stageId, ts) {
  return { stage: stageId, stageRounds: { ...(issue.stageRounds ?? {}), [stageId]: 1 }, stageStartedAt: ts, stageGate: null }
}

/** One recorded stage output. */
function outputOf(text, ts, bySessionId) {
  return { text: clipText(text, STAGE_OUTPUT_LIMIT), at: ts, bySessionId: typeof bySessionId === 'string' ? bySessionId : null }
}

/**
 * Fold the stage half of one event. `foldIssue` computes `next` as before and
 * passes it here; for a requirement without `stage` every branch returns `next`
 * itself, so a project without `stages.json` writes byte-identical records.
 * @param prev - snapshot before the event.
 * @param next - snapshot after the ordinary fold.
 * @param event - bus event.
 */
export function foldStage(prev, next, event) {
  if (next === undefined || prev === undefined) return next
  const { type, ts } = event
  const payload = event.payload ?? {}
  if (type === 'issue.started') {
    if (typeof payload.stage !== 'string' || next === prev) return next
    // A handoff start re-enters the stage it was handed to: counters stay.
    if (prev.stage === payload.stage) return next.phase === null ? next : { ...next, phase: null }
    // Stages replace the dev/test phase: one axis, never two.
    return { ...next, ...entered(prev, payload.stage, ts), stageOutputs: { ...(prev.stageOutputs ?? {}) }, phase: null }
  }
  if (typeof prev.stage !== 'string') return next
  const bump = stageId => ({ ...(next.stageRounds ?? {}), [stageId]: roundsOf(next, stageId) + 1 })
  switch (type) {
    case 'issue.stage_gate':
      // The stage is done and waits for its gate: `awaiting_acceptance` is the
      // waiting state (the panel's accept / reject buttons release it).
      if (prev.state !== 'in_progress' || payload.stage !== prev.stage) return next
      return {
        ...next,
        state: 'awaiting_acceptance',
        stageOutputs: { ...(next.stageOutputs ?? {}), [prev.stage]: outputOf(payload.output, ts, payload.bySessionId) },
        stageGate: { stage: prev.stage, gate: payload.gate === 'human' ? 'human' : 'reviewer', next: typeof payload.next === 'string' ? payload.next : null, eventId: event.id, requestedBy: typeof payload.bySessionId === 'string' ? payload.bySessionId : null, at: ts },
        reviewRequest: null,
        machineReview: null,
        updatedAt: ts,
      }
    case 'issue.stage_advanced': {
      const gated = prev.state === 'awaiting_acceptance' && prev.stageGate?.stage === prev.stage
      if ((prev.state !== 'in_progress' && !gated) || payload.from !== prev.stage || typeof payload.to !== 'string') return next
      const outputs = gated ? (next.stageOutputs ?? {}) : { ...(next.stageOutputs ?? {}), [prev.stage]: outputOf(payload.output, ts, payload.bySessionId) }
      const handoff = payload.handoff === true && typeof payload.assignee === 'string' && payload.assignee !== ''
      return {
        ...next,
        ...entered(next, payload.to, ts),
        state: handoff ? 'ready' : 'in_progress',
        stageOutputs: outputs,
        // A different bot runs the next stage: the queue opens its session.
        ...(handoff ? { assignee: payload.assignee, leadSessionId: null } : {}),
        ...(gated && next.reviewRequest ? { reviewRequest: { ...next.reviewRequest, status: 'done' } } : {}),
        updatedAt: ts,
      }
    }
    case 'issue.stage_rejected':
      if (prev.state !== 'awaiting_acceptance' || prev.stageGate?.stage !== prev.stage || payload.stage !== prev.stage) return next
      return {
        ...next,
        state: 'in_progress',
        stageRounds: bump(prev.stage),
        stageGate: null,
        progress: rejectionProgress(next, payload, ts),
        ...(next.reviewRequest ? { reviewRequest: { ...next.reviewRequest, status: 'done' } } : {}),
        updatedAt: ts,
      }
    case 'issue.recovery':
      // An automatic continuation is a round; bookkeeping only (no updatedAt).
      if (prev.state !== 'in_progress') return next
      return { ...next, stageRounds: bump(prev.stage) }
    case 'issue.reviewed':
      // A rejected final submission is a round of the last stage.
      if (next.state !== 'in_progress' || prev.state === 'in_progress') return next
      return { ...next, stageRounds: bump(prev.stage) }
    case 'issue.submitted':
      if (next === prev || typeof payload.summary !== 'string' || payload.summary.trim() === '') return next
      return { ...next, stageOutputs: { ...(next.stageOutputs ?? {}), [prev.stage]: outputOf(payload.summary, ts, payload.bySessionId) } }
    case 'issue.unblocked':
      // A human unblocking gives the stage a fresh round budget and timer.
      if (next === prev || next.state !== 'in_progress') return next
      return { ...next, stageRounds: { ...(next.stageRounds ?? {}), [prev.stage]: 1 }, stageStartedAt: ts }
    case 'issue.commented':
    case 'issue.phase':
      // `phase` stays null while stages drive the requirement.
      return next.phase === prev.phase ? next : { ...next, phase: prev.phase }
    default:
      return next
  }
}

/**
 * Read-only stage fields for a view (`baton_issue_get`, panel `issueView`).
 * Empty for a requirement without a stage, so unstaged views keep their keys.
 */
export function stageView(issue) {
  if (typeof issue?.stage !== 'string') return {}
  return {
    stage: issue.stage,
    stageRounds: { ...(issue.stageRounds ?? {}) },
    stageStartedAt: issue.stageStartedAt ?? null,
    stageOutputs: Object.fromEntries(Object.entries(issue.stageOutputs ?? {}).map(([id, value]) => [id, { ...value }])),
    stageGate: issue.stageGate == null ? null : { ...issue.stageGate },
  }
}
