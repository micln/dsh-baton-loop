import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PAYLOAD_BRIEF_LIMIT, compactPayload, payloadBrief, wakeMessageText,
} from '../../src/runtime/wake-message.js'

const decision = { level: 'L-target', mode: 'reuse', sessionId: 's', reason: 'issue owner session' }
const event = (type, payload = {}, extra = {}) => ({
  id: 'e000000000001',
  type,
  source: 'workbench',
  partition: 'issue:issue-1',
  subject: { kind: 'issue', id: 'issue-1' },
  payload: { issueId: 'issue-1', ...payload },
  ...extra,
})

test('a non-stage start/recovery wake points at baton_issue_get and keeps the submit/block wording', () => {
  const started = wakeMessageText(event('issue.started', { summary: '需求已分配给你：修好测试', sessionId: 'session-1', sessionOrigin: 'local' }), decision)
  assert.ok(started.includes('需求已分配给你：修好测试'))
  assert.ok(started.includes('先调用 baton_issue_get（issueId=issue-1）查看需求正文、验收标准、进度与评论，再动手。'))
  assert.ok(started.includes('做完了调用 baton_issue_submit（issueId=issue-1，summary 一句话说明改了什么）；中途被卡住就调用 baton_issue_block（issueId=issue-1，reason=原因），别默默停下。'))
  assert.ok(started.includes('需求若有验收标准，提交时用 baton_issue_submit 的 evidence 逐条给证据'), 'criteria evidence instruction stays')
  assert.match(started, /baton_progress_update（issueId=issue-1/)

  const recovered = wakeMessageText(event('issue.recovery', { summary: '在原跟进会话继续这条需求' }), decision)
  assert.ok(recovered.includes('先调用 baton_issue_get（issueId=issue-1）查看需求正文、验收标准、进度与评论，再动手。'))
  assert.match(recovered, /baton_issue_submit/)
  assert.match(recovered, /baton_issue_block/)
})

test('a staged brief keeps baton_stage_advance verbatim and does not repeat the baton_issue_get hint', () => {
  const summary = '需求 issue-1「t」当前阶段 1/2：开发（dev）。需求正文与验收标准用 baton_issue_get 查看。\n本阶段验收标准：无。'
  const text = wakeMessageText(event('issue.started', { stage: 'dev', summary, sessionId: 'session-1' }), decision)
  assert.ok(text.includes(summary), 'the stage brief is the summary, unchanged')
  assert.equal(text.split('baton_issue_get').length - 1, 1, 'the hint appears only once')
  assert.ok(text.includes('这条需求按阶段推进（当前阶段 dev）：非最后阶段做完调用 baton_stage_advance（issueId=issue-1，output=阶段产出），最后阶段做完才调用 baton_issue_submit；中途被卡住就调用 baton_issue_block（issueId=issue-1，reason=原因），别默默停下。'))
  assert.match(text, /baton_progress_update（issueId=issue-1/)

  // A stage recovery has no stage brief, so it still gets the reading hint.
  const stageRecovery = wakeMessageText(event('issue.recovery', { stage: 'dev', summary: '在原跟进会话继续这条需求' }), decision)
  assert.equal(stageRecovery.split('baton_issue_get').length - 1, 1)
})

test('a long issue.commented brief is clipped without breaking JSON and points at the issue', () => {
  const body = '这是一条很长的评论。'.repeat(400)
  const longEvent = event('issue.commented', { comment: { id: 'c1', actor: 'alice', body }, bySessionId: 'human', state: 'in_progress', labels: ['bug'] })
  const text = wakeMessageText(longEvent, decision)
  assert.ok(text.includes('评论（alice）：这是一条很长的评论。'))
  assert.ok(!text.includes('{"'), 'no half-serialized JSON')
  assert.ok(!text.includes('"comment"'))
  assert.ok(text.includes('…[已截断]'))
  assert.ok(text.includes('完整内容用 baton_issue_get(issueId=issue-1) 查看'))
  assert.ok(!text.includes('bySessionId'))
  assert.ok(!text.includes('bug'))

  const brief = payloadBrief(longEvent)
  assert.ok(brief.length <= PAYLOAD_BRIEF_LIMIT, 'the whole brief fits the payload budget')
  assert.equal(brief.length, PAYLOAD_BRIEF_LIMIT)
  assert.ok(brief.startsWith('评论（alice）：这是一条很长的评论。'))
  assert.ok(brief.endsWith('…[已截断] 完整内容用 baton_issue_get(issueId=issue-1) 查看'))

  const shortBody = '第一行\n第二行：保留完整评论。'
  const shortEvent = event('issue.commented', { comment: { actor: 'bob', body: shortBody } })
  assert.equal(payloadBrief(shortEvent), `评论（bob）：${shortBody}`)
  const shortText = wakeMessageText(shortEvent, decision)
  assert.ok(shortText.includes(shortBody))
  assert.ok(!shortText.includes('[已截断]'))
})

test('a payload without summary becomes compact key: value and drops noise fields', () => {
  const payload = {
    issueId: 'issue-1',
    taskId: 'task-9',
    reason: 'CI 环境故障',
    bySessionId: 'session-secret',
    labels: ['noise-label'],
    state: 'in_progress-noise',
    phase: 'dev-noise',
    assignee: 'bot-noise',
  }
  const blocked = event('issue.blocked', payload)
  const brief = payloadBrief(blocked)
  assert.match(brief, /^issueId: issue-1$/m)
  assert.match(brief, /^taskId: task-9$/m)
  assert.match(brief, /^reason: CI 环境故障$/m)
  for (const noise of ['bySessionId', 'session-secret', 'labels', 'noise-label', 'state', 'in_progress-noise', 'phase', 'dev-noise', 'assignee', 'bot-noise', '{"']) {
    assert.ok(!brief.includes(noise), `noise removed: ${noise}`)
  }
  assert.ok(!brief.includes('by:'), 'absent fields are not invented')
  assert.equal(payloadBrief(blocked), brief, 'deterministic for the same event')
  assert.equal(compactPayload({ b: 2, a: 'x', bySessionId: 's' }), 'a: x\nb: 2')
  assert.equal(payloadBrief({ type: 'issue.updated', payload: { bySessionId: 's', labels: [], state: 'x', phase: 'y', assignee: 'z' } }), '', 'noise-only payload adds no brief')

  const text = wakeMessageText(blocked, decision)
  assert.ok(text.includes(brief))
  assert.ok(!text.includes('session-secret'))
  assert.equal(text.split('baton_issue_get').length - 1, 0, 'other events do not get the start hint')
})

test('clipping other payload events keeps the 1500 cap, marks the cut and hints only with an issueId', () => {
  const longIssue = event('issue.blocked', { issueId: 'issue-7', reason: 'r'.repeat(3000) })
  const brief = payloadBrief(longIssue)
  assert.ok(brief.length <= PAYLOAD_BRIEF_LIMIT)
  assert.ok(brief.includes('…[已截断]'))
  assert.ok(brief.includes('完整内容用 baton_issue_get(issueId=issue-7) 查看'))
  assert.ok(brief.startsWith('issueId: issue-7\nreason: '))

  const taskEvent = { id: 'e000000000002', type: 'task.dispatched', source: 'dispatch', partition: 'task:t-1', subject: { kind: 'task', id: 't-1' }, payload: { taskId: 't-1', prompt: 'p'.repeat(3000) } }
  const taskBrief = payloadBrief(taskEvent)
  assert.ok(taskBrief.length <= PAYLOAD_BRIEF_LIMIT)
  assert.ok(taskBrief.includes('…[已截断]'))
  assert.ok(!taskBrief.includes('baton_issue_get'), 'no issueId, no baton_issue_get hint')
})

test('a non-empty payload.summary wins unchanged over comment and compact forms', () => {
  const summary = '自定义摘要：原样优先'
  const withSummary = event('issue.commented', { summary, comment: { actor: 'alice', body: '评论正文不应出现' }, bySessionId: 'human', labels: ['x'] })
  assert.equal(payloadBrief(withSummary), summary)
  const text = wakeMessageText(withSummary, decision)
  assert.ok(text.includes(summary))
  assert.ok(!text.includes('评论正文不应出现'))
  assert.ok(!text.includes('bySessionId'))

  const longSummary = 's'.repeat(2000)
  assert.equal(payloadBrief(event('issue.started', { summary: longSummary })), longSummary, 'summaries stay unclipped as before')

  const emptySummary = event('issue.commented', { summary: '', comment: { actor: 'carol', body: '正文' } })
  assert.equal(payloadBrief(emptySummary), '评论（carol）：正文')
})
