/**
 * Text and envelope of the inbox message one wake delivers.
 * Extracted from index.js; behaviour is unchanged.
 */
import { resolve } from 'node:path'
import { deriveWakeMessageId } from './bus.js'
import { PROGRESS_WAKE_TYPES, progressReminder, progressWakeSection } from './progress.js'

/**
 * The "上次进度" section a resuming wake carries, frozen when the wake intent is
 * written (wake.js stores it so a replay rebuilds byte-identical content).
 * Only wakes that resume earlier work carry it; an accepted verdict does not.
 */
export function progressNoteFor(event, issue) {
  if (!PROGRESS_WAKE_TYPES.includes(event.type)) return ''
  if (event.type === 'issue.reviewed' && event.payload?.verdict === 'accept') return ''
  return progressWakeSection(issue)
}

/**
 * Lines telling the agent where a per-requirement worktree is. Empty when the
 * requirement has none, so messages without a worktree are unchanged.
 */
export function worktreeLines(worktree, workspacePath) {
  if (worktree === null || typeof worktree !== 'object' || typeof worktree.path !== 'string' || typeof worktree.branch !== 'string') return []
  const path = typeof workspacePath === 'string' && workspacePath !== '' ? resolve(workspacePath, worktree.path) : worktree.path
  const base = typeof worktree.base === 'string' ? `，基于 ${worktree.base.slice(0, 12)}` : ''
  return [
    `本需求有独立的 git worktree：${path}（分支 ${worktree.branch}${base}）。所有改动都在这个目录里做（cd 进去或用 git -C），提交到分支 ${worktree.branch}；禁止直接修改主干/默认分支，也不要改会话启动目录里的文件。`,
    `该目录不存在时（例如验收后已清理），先运行 git worktree add ${path} ${worktree.branch} 再继续。`,
  ]
}

/** Payload text for the inbox message a wake delivers. */
export function wakeMessageText(event, decision, context = {}) {
  // A bare string is the progress note (older call shape).
  const opts = typeof context === 'string' ? { progressNote: context } : (context ?? {})
  const progressNote = typeof opts.progressNote === 'string' ? opts.progressNote : ''
  const lines = [
    `[wb:${event.id}] ${event.type} · ${event.source} · ${event.partition}`,
    `唤醒原因：${decision.reason}（${decision.level}）`,
  ]
  if (event.subject !== undefined) lines.push(`对象：${event.subject.kind}/${event.subject.id}`)
  const payload = event.payload ?? {}
  if (typeof payload.summary === 'string' && payload.summary !== '') lines.push(payload.summary)
  else if (Object.keys(payload).length > 0) lines.push(JSON.stringify(payload).slice(0, 1_500))
  lines.push(...worktreeLines(payload.worktree ?? opts.worktree, opts.workspacePath))
  if (progressNote !== '') lines.push(progressNote)
  // The closing line is the only place that tells a freshly woken agent what the
  // workbench expects of it. Without the submit instruction the requirement never
  // reaches "待人验收" — the journey dead-ends in "进行中".
  if (event.type === 'issue.started' || event.type === 'issue.recovery') {
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`你现在负责需求 ${issueId}：在本次会话里把它做完。`)
    // Staged requirements (stages.js) finish each stage with baton_stage_advance.
    if (typeof payload.stage === 'string') lines.push(`这条需求按阶段推进（当前阶段 ${payload.stage}）：非最后阶段做完调用 baton_stage_advance（issueId=${issueId}，output=阶段产出），最后阶段做完才调用 baton_issue_submit；中途被卡住就调用 baton_issue_block（issueId=${issueId}，reason=原因），别默默停下。`)
    else lines.push(`做完了调用 baton_issue_submit（issueId=${issueId}，summary 一句话说明改了什么）；中途被卡住就调用 baton_issue_block（issueId=${issueId}，reason=原因），别默默停下。`)
    lines.push('需求若有验收标准，提交时用 baton_issue_submit 的 evidence 逐条给证据（有 command 的写 command + exitCode=0，没有 command 的写 verdict）；缺证据会被拒绝。')
    lines.push('需要人决策时直接说出来，不要自己猜。')
    lines.push(progressReminder(issueId))
  } else if (event.type === 'issue.review_requested') {
    // The brief (criteria + evidence) is the summary above; this is the job.
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`逐条复核：有 command 的断言就自己重跑一遍，人工断言按需求正文核对；不要替提交者改代码。上面若给了 worktree，命令在那个目录里跑，只读、不提交。`)
    lines.push(`核完调用 baton_issue_review（issueId=${issueId}，verdict=accept 或 reject，body 写明每条断言的复核结论）。`)
  } else if (event.type === 'issue.mr_review_requested') {
    // The summary above names the MR, commit and branch; this is the job.
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`这是 MR 新提交触发的代码审查，不是验收提交：只读审查；把结论用 baton_issue_comment（issueId=${issueId}，body=审查结论）发到需求；不要改代码、不要改状态、不要调用 baton_issue_review；不要提交。`)
  } else if (event.type === 'issue.stage_advanced' || event.type === 'issue.stage_rejected') {
    // The stage brief above already says what to call next.
    lines.push(progressReminder(event.payload?.issueId ?? event.subject?.id))
  } else if (event.type === 'issue.ci') {
    // Only the first failure of a commit wakes (policy.js `ci_quiet`); the summary
    // above names the failing check and its link. The state does not change.
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`需求 ${issueId} 的 CI 失败了：打开上面的链接看失败原因，修好后推送到同一分支（状态不会自动改变，CI 转绿前验收会被门禁拦下）。`)
    lines.push(`需求若已在待验收，修完再调用 baton_issue_submit（issueId=${issueId}）更新说明；判断不是代码问题（例如 CI 环境故障）就用 baton_issue_comment 说明，需要人处理时用 baton_issue_block。`)
  } else if (event.type === 'issue.submitted') {
    lines.push('有人提交了这条需求等你验收；看完再决定接受或打回。')
  } else if (event.type === 'issue.reviewed') {
    // Acceptance no longer wakes anyone (policy returns mode none), so this is
    // the rejection branch in practice; keep both texts accurate in case an
    // older accepted event is ever redelivered.
    lines.push(event.payload?.verdict === 'accept'
      ? '这条需求已经通过验收，本轮工作到此结束。'
      : '验收结果是被打回：按批注继续改，改完再调用 baton_issue_submit。')
    if (event.payload?.verdict !== 'accept') lines.push(progressReminder(event.payload?.issueId ?? event.subject?.id))
  } else {
    lines.push('需要你处理时直接回复；处理完请用 baton_task_complete 或 baton_issue_comment 回报。')
  }
  return lines.join('\n')
}

/** The inbox message one wake appends. Deterministic id ⇒ the inbox itself dedupes. */
export function buildWakeMessage(event, decision, targetKey, context) {
  // Port-level message: `{ id, text }`. The host adapter turns this into its
  // own inbox message shape (`content` blocks, role, source).
  return { id: deriveWakeMessageId(event.seq, targetKey), text: wakeMessageText(event, decision, context) }
}

/** plugin entry */
