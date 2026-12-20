import assert from 'node:assert/strict'
import test from 'node:test'
import {
  olderOutputsSummary,
  parseStages,
  stageBrief,
  STAGE_BRIEF_LIMIT,
  STAGE_OUTPUT_LIMIT,
  upstreamOutputs,
} from '../../src/domain/stage-model.js'

const STAGES = [
  { id: 'review', label: '需求评审' },
  { id: 'design', label: '技术设计', criteria: [{ text: 'design doc written' }] },
  { id: 'build', label: '技术开发' },
  { id: 'qa', label: '功能测试', criteria: [{ text: '端到端用例全绿', command: 'npm run e2e' }] },
]

const blk = (tag, length) => `${tag}:${'x'.repeat(length)}:END-${tag}`
const fullLine = (label, id) => `### ${label}（${id}）`
const lastLine = brief => brief.split('\n').at(-1)
const submitLine = '这是最后一个阶段：做完调用 baton_issue_submit'
const blockLine = '卡住就调用 baton_issue_block'

test('多个上游阶段：最近上游全文保留，更早上游只给摘要并带 baton_issue_get 指引', () => {
  const { stages } = parseStages(STAGES)
  const reviewText = blk('REVIEW', 1200)
  const designText = 'DESIGN 结论：用事件总线'
  const buildText = 'BUILD 结论：全部测试通过'
  const issue = {
    id: 'i1',
    title: '多阶段特性',
    stageOutputs: {
      review: { text: reviewText },
      design: { text: designText },
      build: { text: buildText },
    },
  }
  const brief = stageBrief(issue, stages, 'qa')
  // 最近一个有产出的上游阶段（build）全文在简报里。
  assert.ok(brief.includes(`${fullLine('技术开发', 'build')}\n${buildText}`))
  assert.ok(brief.indexOf('[qa.1]') < brief.indexOf(buildText), '本阶段标准在前，上游产出在后')
  // 更早的 design 只剩一行摘要；更早且超长的 review 只保留开头 200 字并带截断标记。
  assert.match(brief, /- 技术设计（design）：DESIGN 结论：用事件总线/)
  assert.doesNotMatch(brief, new RegExp(`### 技术设计（design）\\n${designText}`))
  assert.match(brief, /- 需求评审（review）：REVIEW:/)
  assert.ok(!brief.includes('END-REVIEW'), '更早阶段的全文尾部不进简报')
  assert.doesNotMatch(brief, new RegExp(fullLine('需求评审', 'review')))
  assert.match(brief, /更早的上游阶段（仅摘要）/)
  assert.match(brief, /baton_issue_get 的 stageOutputs 查看/)
  assert.match(brief, /\[qa\.1\] 端到端用例全绿 — 命令：`npm run e2e`/)
  assert.match(brief, /最后一个阶段：做完调用 baton_issue_submit/)
  assert.ok(brief.length <= STAGE_BRIEF_LIMIT)
})

test('预算紧张时优先保住最近全文、本阶段标准与完整收尾指令', () => {
  // 12 个阶段是上限：11 个上游长产出 + 当前阶段 3 条长标准。
  const raw = [
    ...Array.from({ length: 11 }, (_, i) => ({
      id: `s${i + 1}`,
      label: `阶段${i + 1}`,
      criteria: [{ text: `标准${i + 1}` }],
    })),
    { id: 'last', label: '收尾', criteria: [{ text: 'A'.repeat(1500) }, { text: 'B'.repeat(1500) }, { text: 'C'.repeat(1500) }] },
  ]
  const { stages, error } = parseStages(raw)
  assert.equal(error, undefined)
  const stageOutputs = {}
  for (let i = 1; i <= 11; i += 1) stageOutputs[`s${i}`] = { text: blk(`S${i}`, STAGE_OUTPUT_LIMIT - 10) }
  const issue = { id: 'i2', title: '预算', stageOutputs }
  const brief = stageBrief(issue, stages, 'last')
  assert.ok(brief.length <= STAGE_BRIEF_LIMIT, `总长 ${brief.length} 应 ≤ ${STAGE_BRIEF_LIMIT}`)
  // 当前阶段三条标准逐条完整出现（不出现半截标准）。
  for (const letter of ['A', 'B', 'C']) assert.ok(brief.includes(`${letter.repeat(1500)}（人工判定）`))
  // 最近上游仍然优先：开头内容在，末尾被截断并有标记；更早阶段只剩余省略/摘要提示。
  assert.ok(brief.includes('### 阶段11（s11）\nS11:'))
  assert.ok(!brief.includes('END-S11'))
  assert.match(brief, /…\[已截断\]/)
  assert.match(brief, /baton_issue_get 的 stageOutputs 查看/)
  assert.match(brief, /更早阶段仅摘要或省略/)
  // 收尾指令整行保留到最后，绝不被截断。
  assert.ok(brief.includes(submitLine))
  assert.equal(lastLine(brief), '卡住就调用 baton_issue_block（issueId=i2，reason=原因），别默默停下。')
  assert.ok(brief.indexOf(submitLine) > brief.indexOf('C'.repeat(1500)))
})

test('非最后阶段：超长上游截断后 baton_stage_advance 与 block 指令仍完整', () => {
  const { stages } = parseStages(STAGES)
  const issue = {
    id: 'i3',
    title: '截断',
    stageOutputs: {
      review: { text: blk('REVIEW', 2500) },
      design: { text: blk('DESIGN', STAGE_OUTPUT_LIMIT * 2) },
      build: { text: '当前阶段的产出不算上游' },
    },
  }
  const brief = stageBrief(issue, stages, 'build', { note: `打回：${'N'.repeat(1500)}` })
  assert.ok(brief.length <= STAGE_BRIEF_LIMIT)
  assert.ok(brief.includes('### 技术设计（design）\nDESIGN:'), '最近上游给全文（受单条上限约束）')
  assert.ok(!brief.includes('END-DESIGN'), '超过单条上限的产出带截断标记')
  assert.ok(!brief.includes('当前阶段的产出不算上游'), '当前阶段自己的产出不算上游')
  assert.match(brief, /- 需求评审（review）：REVIEW:/, '更早上游只给摘要')
  assert.match(brief, /本阶段被打回，批注：打回：/)
  assert.match(brief, /…\[已截断\]/)
  assert.match(brief, /做完本阶段调用 baton_stage_advance/)
  assert.equal(lastLine(brief), '卡住就调用 baton_issue_block（issueId=i3，reason=原因），别默默停下。')
  assert.ok(brief.indexOf('做完本阶段调用 baton_stage_advance') < brief.indexOf('卡住就调用 baton_issue_block'), '收尾指令顺序不变')
})

test('无上游与单上游保持原格式（含批注/标准/收尾指令）', () => {
  const { stages } = parseStages(STAGES)
  const bare = stageBrief({ id: 'i4', title: '首阶段', stageOutputs: {} }, stages, 'review')
  assert.doesNotMatch(bare, /上游阶段产出/)
  assert.match(bare, /当前阶段 1\/4：需求评审（review）/)
  assert.match(bare, /本阶段验收标准：无。/)
  assert.match(bare, /做完本阶段调用 baton_stage_advance/)
  assert.ok(bare.endsWith('卡住就调用 baton_issue_block（issueId=i4，reason=原因），别默默停下。'))

  const single = stageBrief({
    id: 'i5',
    title: '单上游',
    stageOutputs: { review: { text: 'REVIEW OUT' } },
  }, stages, 'design')
  // 与旧版逐字一致：标题下直接给全文，没有摘要分层。
  assert.ok(single.includes('上游阶段产出：\n### 需求评审（review）\nREVIEW OUT\n'))
  assert.doesNotMatch(single, /更早的上游阶段/)
  assert.match(single, /做完本阶段调用 baton_stage_advance/)
  assert.ok(single.length <= STAGE_BRIEF_LIMIT)

  const back = stageBrief({
    id: 'i6',
    title: '打回',
    stageOutputs: { review: { text: 'REVIEW v2' } },
  }, stages, 'design', { note: 'missing edge case' })
  assert.ok(back.includes('### 需求评审（review）\nREVIEW v2'))
  assert.ok(back.includes('本阶段被打回，批注：missing edge case'))
  assert.ok(back.includes('[design.1] design doc written'))
})

test('单上游超长时截断上游文本但保留标准与收尾指令，并带 baton_issue_get 指引', () => {
  const { stages } = parseStages(STAGES)
  const long = blk('ONLY', STAGE_OUTPUT_LIMIT * 3)
  const brief = stageBrief({ id: 'i7', title: '单条截断', stageOutputs: { review: { text: long } } }, stages, 'design')
  assert.ok(brief.length <= STAGE_BRIEF_LIMIT)
  assert.ok(brief.includes('…[已截断]'))
  assert.match(brief, /baton_issue_get 的 stageOutputs 查看/)
  assert.ok(brief.includes('[design.1] design doc written'))
  assert.ok(brief.includes('做完本阶段调用 baton_stage_advance'))
  assert.equal(lastLine(brief), '卡住就调用 baton_issue_block（issueId=i7，reason=原因），别默默停下。')
  assert.ok(!brief.includes('END-ONLY'))
})

test('纯函数 upstreamOutputs / olderOutputsSummary 只按当前阶段之前的产出分层', () => {
  const { stages } = parseStages(STAGES)
  const issue = {
    id: 'i8',
    title: '纯函数',
    stageOutputs: {
      review: { text: 'R1\nR2' },
      build: { text: 'B' },
      qa: { text: '当前阶段的产出不算上游' },
    },
  }
  const outputs = upstreamOutputs(issue, stages, 'build')
  assert.deepEqual(outputs.map(item => item.stage.id), ['review'])
  assert.equal(outputs[0].text, 'R1\nR2')
  assert.deepEqual(upstreamOutputs(issue, stages, 'review'), [])
  assert.deepEqual(upstreamOutputs(issue, stages, 'qa').map(item => item.stage.id), ['review', 'build'])
  const summary = olderOutputsSummary([{ stage: stages[0], text: `line1\nline2 ${'z'.repeat(400)}` }])
  assert.equal(summary.length, 1)
  assert.equal(summary[0].startsWith('- 需求评审（review）：line1 line2 '), true)
  assert.equal(summary[0].endsWith('…[已截断]'), true)
  assert.ok(summary[0].length < 260)
})
