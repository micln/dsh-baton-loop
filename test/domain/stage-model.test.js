import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { emptyIssue, foldIssue } from '../../src/domain/issue.js'
import { buildFlows } from '../../src/domain/flows.js'
import { parseStages, parseStagesFile, readProjectStages, stageBrief, STAGE_OUTPUT_LIMIT } from '../../src/domain/stage-model.js'

const STAGES = [
  { id: 'review', label: '需求评审', maxRounds: 3, gate: 'reviewer' },
  { id: 'design', label: '技术设计', maxRounds: 2, gate: 'human', criteria: [{ text: 'design doc written' }] },
  { id: 'dev', label: '技术开发', bot: 'coder', maxRounds: 5, timeoutMs: 3_600_000, criteria: [{ text: 'tests pass', command: 'npm test' }] },
]

test('a valid definition parses, defaults the gate and namespaces criteria ids', () => {
  const { stages, error } = parseStages(STAGES)
  assert.equal(error, undefined)
  assert.equal(stages.length, 3)
  assert.equal(stages[2].gate, 'none')
  assert.deepEqual(stages[1].criteria, [{ id: 'design.1', text: 'design doc written' }])
  assert.deepEqual(stages[2].criteria, [{ id: 'dev.1', text: 'tests pass', command: 'npm test' }])
  assert.deepEqual(parseStages([]), { stages: [] })
})

test('an invalid definition is an error, never a partial list', () => {
  const bad = [
    [[{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }], /duplicated/],
    [[{ id: 'a', label: 'A', maxRound: 3 }], /maxRound is not a stage field/],
    [[{ id: 'a', label: 'A', maxRounds: 0 }], /maxRounds/],
    [[{ id: 'a', label: 'A', gate: 'robot' }], /gate/],
    [[{ id: 'bad id', label: 'A' }], /id must match/],
    [[{ id: 'a', label: '' }], /label/],
    [[{ id: 'a', label: 'A', timeoutMs: 5 }], /timeoutMs/],
    [[{ id: 'a', label: 'A', criteria: [{ text: 'x', extra: 1 }] }], /only takes text and command/],
    ['nope', /must be an array/],
  ]
  for (const [input, pattern] of bad) {
    const result = parseStages(input)
    assert.match(result.error ?? '', pattern)
    assert.equal(result.stages, undefined)
  }
  assert.match(parseStagesFile('{').error, /invalid JSON/)
  assert.match(parseStagesFile('{"version":2,"stages":[]}').error, /version/)
  assert.match(parseStagesFile('{"version":1,"stages":[],"x":1}').error, /top level/)
})

test('the project file: missing = no stages, broken = error and no stages, edited = re-read', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-stages-'))
  try {
    mkdirSync(join(root, '.baton'))
    assert.deepEqual(readProjectStages(root), { stages: null })
    writeFileSync(join(root, '.baton', 'stages.json'), '{"version":1,"stages":[{"id":"a"}]}')
    const broken = readProjectStages(root)
    assert.equal(broken.stages, null)
    assert.match(broken.error, /label/)
    writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({ version: 1, stages: STAGES }))
    assert.equal(readProjectStages(root).stages.length, 3)
    writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({ version: 1, stages: [] }))
    assert.equal(readProjectStages(root).stages, null, 'an empty list means no stages')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const ev = (type, payload, ts = 10, extra = {}) => ({ id: `e-${type}-${ts}`, seq: ts, ts, type, subject: { kind: 'issue', id: 'i1' }, payload: { issueId: 'i1', ...payload }, ...extra })
const base = (state = 'ready', extra = {}) => ({ ...emptyIssue('i1', { title: 't', ts: 0 }), state, assignee: 'steward', ...extra })

test('without a stage every fold is unchanged: no new keys, same objects', () => {
  const ready = base('ready')
  const started = foldIssue(ready, ev('issue.started', { sessionId: 's1', phase: 'dev' }))
  for (const key of ['stage', 'stageRounds', 'stageStartedAt', 'stageOutputs', 'stageGate']) assert.equal(Object.hasOwn(started, key), false)
  assert.equal(started.phase, 'dev')
  const recovered = foldIssue(started, ev('issue.recovery', { sessionId: 's1' }, 11))
  assert.equal(recovered, started, 'recovery folds nothing for an unstaged requirement')
  const commented = foldIssue(started, ev('issue.commented', { phase: 'test', comment: { id: 'c', actor: 'human', body: 'x' } }, 12))
  assert.equal(commented.phase, 'test', 'the dev/test phase still works without stages')
  // Stage events on an unstaged requirement are ignored.
  assert.equal(foldIssue(started, ev('issue.stage_advanced', { from: 'a', to: 'b' }, 13)), started)
})

test('the stage fold: enter, gate, reject, advance, recovery, unblock, phase frozen', () => {
  let issue = foldIssue(base('ready'), ev('issue.started', { sessionId: 's1', phase: 'dev', stage: 'review' }, 10))
  assert.equal(issue.stage, 'review')
  assert.deepEqual(issue.stageRounds, { review: 1 })
  assert.equal(issue.stageStartedAt, 10)
  assert.equal(issue.phase, null, 'stages replace the phase')
  issue = foldIssue(issue, ev('issue.commented', { phase: 'test', comment: { id: 'c', actor: 'human', body: 'x' } }, 11))
  assert.equal(issue.phase, null, 'a phase switch cannot fight the stage')
  issue = foldIssue(issue, ev('issue.recovery', { sessionId: 's1', stage: 'review' }, 12))
  assert.deepEqual(issue.stageRounds, { review: 2 }, 'an automatic continuation is a round')
  issue = foldIssue(issue, ev('issue.stage_gate', { stage: 'review', gate: 'reviewer', next: 'design', output: 'scope ok', bySessionId: 's1' }, 13))
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.stageGate.gate, 'reviewer')
  assert.equal(issue.stageOutputs.review.text, 'scope ok')
  issue = foldIssue(issue, ev('issue.stage_rejected', { stage: 'review', note: 'missing edge case', bySessionId: 'rev' }, 14))
  assert.equal(issue.state, 'in_progress')
  assert.deepEqual(issue.stageRounds, { review: 3 })
  assert.equal(issue.stageGate, null)
  assert.equal(issue.progress.rejection.note, 'missing edge case')
  issue = foldIssue(issue, ev('issue.stage_gate', { stage: 'review', gate: 'reviewer', output: 'scope ok v2', bySessionId: 's1' }, 15))
  issue = foldIssue(issue, ev('issue.stage_advanced', { from: 'review', to: 'design', bySessionId: 'rev' }, 16))
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.stage, 'design')
  assert.deepEqual(issue.stageRounds, { review: 3, design: 1 })
  assert.equal(issue.stageStartedAt, 16)
  assert.equal(issue.stageOutputs.review.text, 'scope ok v2', 'a gated advance keeps the output recorded at the gate')
  // Handoff to another bot: back to the queue with the new assignee.
  issue = foldIssue(issue, ev('issue.stage_advanced', { from: 'design', to: 'dev', output: 'x'.repeat(STAGE_OUTPUT_LIMIT + 50), handoff: true, assignee: 'coder', previousSessionId: 's1', bySessionId: 's1' }, 17))
  assert.equal(issue.state, 'ready')
  assert.equal(issue.assignee, 'coder')
  assert.equal(issue.leadSessionId, null)
  assert.equal(issue.stageOutputs.design.text.length, STAGE_OUTPUT_LIMIT, 'outputs are capped')
  issue = foldIssue(issue, ev('issue.started', { sessionId: 's2', phase: 'dev', stage: 'dev' }, 18))
  assert.equal(issue.leadSessionId, 's2')
  assert.equal(issue.stage, 'dev')
  assert.deepEqual(issue.stageRounds, { review: 3, design: 1, dev: 1 }, 'the handoff start keeps the counters')
  assert.equal(issue.stageStartedAt, 17)
  issue = foldIssue(issue, ev('issue.blocked', { reason: 'timeout', automated: true }, 19))
  issue = foldIssue(issue, ev('issue.unblocked', { by: 'human' }, 20))
  assert.equal(issue.stageStartedAt, 20, 'unblocking opens a fresh stage window')
  assert.equal(issue.stageRounds.dev, 1)
  issue = foldIssue(issue, ev('issue.submitted', { summary: 'shipped', bySessionId: 's2' }, 21))
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.stageOutputs.dev.text, 'shipped')
  issue = foldIssue(issue, ev('issue.reviewed', { verdict: 'reject', by: 'human' }, 22))
  assert.equal(issue.stageRounds.dev, 2, 'a rejected final submission is a round of the last stage')
})

test('the stage brief names the stage, its criteria, upstream outputs and the next call', () => {
  const { stages } = parseStages(STAGES)
  const issue = { id: 'i1', title: 'feature', stageOutputs: { review: { text: 'REVIEW OUT' }, design: { text: 'DESIGN OUT' } } }
  const brief = stageBrief(issue, stages, 'dev')
  assert.match(brief, /当前阶段 3\/3：技术开发（dev）/)
  assert.match(brief, /\[dev\.1\] tests pass — 命令：`npm test`/)
  // 多个上游阶段：最近一个有产出的阶段给全文，更早的只给一行摘要。
  assert.match(brief, /### 技术设计（design）\nDESIGN OUT/)
  assert.match(brief, /更早的上游阶段（仅摘要）/)
  assert.match(brief, /- 需求评审（review）：REVIEW OUT/)
  assert.match(brief, /baton_issue_get 的 stageOutputs 查看/)
  assert.match(brief, /最后一个阶段：做完调用 baton_issue_submit/)
  const designBrief = stageBrief(issue, stages, 'design')
  assert.match(designBrief, /### 需求评审（review）\nREVIEW OUT/, '单上游保持原格式')
  assert.match(designBrief, /做完本阶段调用 baton_stage_advance/)
})

test('buildFlows reports a project with stages as source project', () => {
  const { stages } = parseStages(STAGES)
  const model = buildFlows({ workspace: 'ws-a', stages })
  assert.equal(model.source, 'project')
  assert.deepEqual(model.stages.map(stage => stage.id), ['review', 'design', 'dev'])
  assert.ok(model.stageFlow.some(edge => edge.event === 'issue.stage_gate' && edge.to === 'awaiting_acceptance'))
  const plain = buildFlows({ workspace: 'ws-a' })
  assert.equal(plain.source, 'builtin')
  assert.equal(Object.hasOwn(plain, 'stages'), false)
  assert.equal(Object.hasOwn(plain, 'stageFlow'), false)
})
