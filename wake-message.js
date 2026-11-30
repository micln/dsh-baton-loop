/**
 * Text and envelope of the inbox message one wake delivers.
 * Extracted from index.js; behaviour is unchanged.
 */
import { deriveWakeMessageId } from './bus.js'

/** Payload text for the inbox message a wake delivers. */
export function wakeMessageText(event, decision) {
  const lines = [
    `[wb:${event.id}] ${event.type} · ${event.source} · ${event.partition}`,
    `唤醒原因：${decision.reason}（${decision.level}）`,
  ]
  if (event.subject !== undefined) lines.push(`对象：${event.subject.kind}/${event.subject.id}`)
  const payload = event.payload ?? {}
  if (typeof payload.summary === 'string' && payload.summary !== '') lines.push(payload.summary)
  else if (Object.keys(payload).length > 0) lines.push(JSON.stringify(payload).slice(0, 1_500))
  // The closing line is the only place that tells a freshly woken agent what the
  // workbench expects of it. Without the submit instruction the requirement never
  // reaches "待人验收" — the journey dead-ends in "进行中".
  if (event.type === 'issue.started' || event.type === 'issue.recovery') {
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`你现在负责需求 ${issueId}：在本次会话里把它做完。`)
    lines.push(`做完了调用 wb_issue_submit（issueId=${issueId}，summary 一句话说明改了什么）；中途被卡住就调用 wb_issue_block（issueId=${issueId}，reason=原因），别默默停下。`)
    lines.push('需求若有验收标准，提交时用 wb_issue_submit 的 evidence 逐条给证据（有 command 的写 command + exitCode=0，没有 command 的写 verdict）；缺证据会被拒绝。')
    lines.push('需要人决策时直接说出来，不要自己猜。')
  } else if (event.type === 'issue.review_requested') {
    // The brief (criteria + evidence) is the summary above; this is the job.
    const issueId = event.payload?.issueId ?? event.subject?.id
    lines.push(`逐条复核：有 command 的断言就自己重跑一遍，人工断言按需求正文核对；不要替提交者改代码。`)
    lines.push(`核完调用 wb_issue_review（issueId=${issueId}，verdict=accept 或 reject，body 写明每条断言的复核结论）。`)
  } else if (event.type === 'issue.submitted') {
    lines.push('有人提交了这条需求等你验收；看完再决定接受或打回。')
  } else if (event.type === 'issue.reviewed') {
    // Acceptance no longer wakes anyone (policy returns mode none), so this is
    // the rejection branch in practice; keep both texts accurate in case an
    // older accepted event is ever redelivered.
    lines.push(event.payload?.verdict === 'accept'
      ? '这条需求已经通过验收，本轮工作到此结束。'
      : '验收结果是被打回：按批注继续改，改完再调用 wb_issue_submit。')
  } else {
    lines.push('需要你处理时直接回复；处理完请用 wb_task_complete 或 wb_issue_comment 回报。')
  }
  return lines.join('\n')
}

/** The inbox message one wake appends. Deterministic id ⇒ the inbox itself dedupes. */
export function buildWakeMessage(event, decision, targetKey) {
  return {
    id: deriveWakeMessageId(event.seq, targetKey),
    role: 'user',
    content: [{ type: 'text', text: wakeMessageText(event, decision) }],
    source: { kind: 'user' },
  }
}

/** plugin entry */
