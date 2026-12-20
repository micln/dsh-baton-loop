import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

/**
 * Per-project stages (.baton/stages.json, stages.js): entering the first stage,
 * the three gates, a bot handoff, round limits, stage timeouts, and the last
 * stage handing over to acceptance. Without the file nothing changes.
 */

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)
const textsOf = agent => (agent?.received ?? []).map(message => message.content[0].text)

function writeStages(stages, root = fixture().root) {
  writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({ version: 1, stages }))
}

/** Boot, optionally with stages, then create and start one requirement. */
async function started({ stages, config = {}, criteria, saveBots = [], clock } = {}) {
  if (stages !== undefined) writeStages(stages)
  const created = []
  const plugin = await boot({ createHook: options => created.push(options), config: { agentLoadDefault: 2, ...config } })
  for (const bot of saveBots) plugin.api.saveRole(bot)
  if (clock !== undefined) clock.install()
  const issue = await plugin.api.createIssue({ title: 'staged feature', body: 'do the thing', ...(criteria ? { criteria } : {}) })
  const after = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  return { ...plugin, issueId: issue.id, lead: after.leadSessionId, created }
}

/** A controllable clock (Date.now) for sweeps; installed after boot. */
function clockFor(t) {
  let now = Date.now()
  return {
    install: () => t.mock.method(Date, 'now', () => now),
    advance(ms) { now += ms },
  }
}

const advance = (tools, issueId, sessionId, extra = {}) => callTool(tools, 'baton_stage_advance', { issueId, output: 'stage output', ...extra }, fakeAgent(sessionId))

test('without stages.json the journey is unchanged: no stage keys, the start wake asks for baton_issue_submit', async () => {
  const { api, tools, agents, issueId, lead } = await started()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.phase, 'dev')
  for (const key of ['stage', 'stageRounds', 'stageStartedAt', 'stageOutputs', 'stageGate']) assert.equal(Object.hasOwn(issue, key), false, key)
  const [start] = ofType(api, 'issue.started')
  assert.equal(Object.hasOwn(start.payload, 'stage'), false)
  assert.equal(start.payload.summary, '需求已分配给你：staged feature')
  assert.match(textsOf(agents.get(lead))[0], /做完了调用 baton_issue_submit/)
  assert.equal(api.flows({ workspace: fixture().root }).source, 'builtin')
  await assert.rejects(advance(tools, issueId, lead), /has no stages/)
})

test('an invalid stages.json is reported and the requirement runs without stages', async () => {
  writeFileSync(join(fixture().root, '.baton', 'stages.json'), '{"version":1,"stages":[{"id":"a","label":"A","maxRound":3}]}')
  const { api, tools, issueId, lead } = await started()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.stage, undefined)
  assert.match(api.runtime.status.lastStagesError, /maxRound is not a stage field/)
  await assert.rejects(advance(tools, issueId, lead), /has no stages/)
})

test('start enters the first stage; gate none advances in the same session and returns the next brief', async () => {
  const { api, tools, agents, issueId, lead, created } = await started({ stages: [
    { id: 'review', label: '需求评审', criteria: [{ text: 'scope agreed' }] },
    { id: 'design', label: '技术设计' },
    { id: 'dev', label: '技术开发' },
  ] })
  const issue = api.getIssue(issueId)
  assert.equal(issue.stage, 'review')
  assert.deepEqual(issue.stageRounds, { review: 1 })
  assert.equal(issue.phase, null)
  const first = textsOf(agents.get(lead))[0]
  assert.match(first, /当前阶段 1\/3：需求评审（review）/)
  assert.match(first, /\[review\.1\] scope agreed/)
  assert.match(first, /非最后阶段做完调用 baton_stage_advance/)
  await assert.rejects(advance(tools, issueId, lead), /missing verdict for review\.1/, 'stage criteria are checked when the stage advances')
  assert.equal(ofType(api, 'issue.stage_advanced').length, 0)
  const wakesBefore = textsOf(agents.get(lead)).length
  const result = await advance(tools, issueId, lead, { output: 'SCOPE: login only', evidence: [{ criterionId: 'review.1', verdict: 'pass' }] })
  assert.equal(result.stage, 'design')
  assert.match(result.brief, /### 需求评审（review）\nSCOPE: login only/)
  const moved = api.getIssue(issueId)
  assert.equal(moved.stage, 'design')
  assert.equal(moved.state, 'in_progress')
  assert.equal(moved.leadSessionId, lead)
  assert.equal(moved.stageOutputs.review.text, 'SCOPE: login only')
  assert.equal(textsOf(agents.get(lead)).length, wakesBefore, 'the advancing session reads the tool result, it is not woken')
  assert.equal(created.length, 1)
  const [event] = ofType(api, 'issue.stage_advanced')
  assert.equal(event.payload.bySessionId, lead)
})

test('the first stage bot takes over before start: the auto-assigned steward opens no session', async () => {
  const { api, agents, issueId, lead, created } = await started({
    stages: [
      { id: 'dev', label: '技术开发', bot: 'coder', criteria: [{ text: 'suite passes' }] },
      { id: 'qa', label: '功能测试', bot: 'tester' },
    ],
    saveBots: [
      { id: 'coder', name: 'coder', prompt: 'You code.' },
      { id: 'tester', name: 'tester', prompt: 'You test.' },
    ],
  })
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.assignee, 'coder')
  assert.equal(issue.stage, 'dev')
  assert.equal(api.roleOf(lead), 'coder')
  assert.equal(created.length, 1, 'no steward session was opened')
  assert.equal(agents.size, 1)
  const assigned = ofType(api, 'issue.assigned').filter(event => event.payload.assignee === 'coder')
  assert.equal(assigned.length, 1)
  assert.equal(assigned[0].payload.by, 'workbench')
  assert.equal(assigned[0].payload.bySessionId, 'workbench')
  const first = textsOf(agents.get(lead))[0]
  assert.match(first, /You code\./)
  assert.match(first, /当前阶段 1\/2：技术开发（dev）/)
  assert.match(first, /\[dev\.1\] suite passes/)
})

test('the first stage bot wins over an explicit assignee', async () => {
  const created = []
  writeStages([{ id: 'dev', label: '技术开发', bot: 'coder' }])
  const plugin = await boot({ createHook: options => created.push(options), config: { agentLoadDefault: 2 } })
  plugin.api.saveRole({ id: 'coder', name: 'coder' })
  const issue = await plugin.api.createIssue({ title: 'first stage wins', body: 'x', assignee: 'steward' })
  await plugin.api.pumpNow()
  const after = plugin.api.getIssue(issue.id)
  assert.equal(after.assignee, 'coder')
  assert.equal(after.state, 'in_progress')
  assert.equal(after.stage, 'dev')
  assert.equal(created.length, 1)
  assert.equal(ofType(plugin.api, 'issue.assigned').filter(event => event.payload.by === 'workbench').length, 1)
})

test('an assignee that is already the first stage bot is left alone', async () => {
  const same = []
  writeStages([{ id: 'dev', label: '技术开发', bot: 'coder' }])
  const plugin = await boot({ createHook: options => same.push(options), config: { agentLoadDefault: 2 } })
  plugin.api.saveRole({ id: 'coder', name: 'coder' })
  const issue = await plugin.api.createIssue({ title: 'already coder', body: 'x', assignee: 'coder' })
  await plugin.api.pumpNow()
  const after = plugin.api.getIssue(issue.id)
  assert.equal(after.assignee, 'coder')
  assert.equal(after.state, 'in_progress')
  assert.equal(after.stage, 'dev')
  assert.equal(same.length, 1)
  assert.equal(ofType(plugin.api, 'issue.assigned').filter(event => event.payload.by === 'workbench').length, 0)
})

test('a missing first-stage bot blocks the requirement instead of opening a session', async () => {
  const { api, agents, issueId, created } = await started({ stages: [{ id: 'dev', label: '技术开发', bot: 'ghost' }] })
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'blocked')
  assert.equal(issue.blockedNeeds, 'human')
  assert.equal(issue.resumeState, 'ready')
  assert.match(issue.blockedReason, /第一阶段「技术开发」（dev）指定的机器人「ghost」不存在，需人工处理/)
  assert.equal(created.length, 0)
  assert.equal(agents.size, 0)
  assert.match(api.runtime.status.lastStagesError, /ghost/)
  const blocked = ofType(api, 'issue.blocked')
  assert.equal(blocked.length, 1)
  assert.equal(blocked[0].payload.automated, true)
  assert.equal(blocked[0].payload.bySessionId, 'workbench')
})

test('gate reviewer: a fresh reviewer session decides; reject costs a round, accept moves on and wakes the lead with upstream output', async () => {
  const { api, tools, agents, issueId, lead, created } = await started({ stages: [
    { id: 'review', label: '需求评审', gate: 'reviewer', reviewer: 'verifier', maxRounds: 3 },
    { id: 'dev', label: '技术开发', criteria: [{ text: 'suite passes', command: 'npm test' }] },
  ] })
  const result = await advance(tools, issueId, lead, { output: 'REVIEW v1' })
  assert.equal(result.gate, 'reviewer')
  let issue = api.getIssue(issueId)
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.stageGate.gate, 'reviewer')
  const reviewer = issue.reviewRequest.sessionId
  assert.equal(created.at(-1).sessionId, reviewer)
  assert.equal(api.roleOf(reviewer), 'verifier')
  assert.match(textsOf(agents.get(reviewer))[0], /阶段「需求评审」（review）产出[\s\S]*REVIEW v1/)
  await assert.rejects(callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(lead)), /cannot (accept|release)/)
  await callTool(tools, 'baton_issue_review', { issueId, verdict: 'reject', body: 'missing the error path' }, fakeAgent(reviewer))
  issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.stage, 'review')
  assert.equal(issue.stageRounds.review, 2)
  assert.match(textsOf(agents.get(lead)).at(-1), /本阶段被打回，批注：missing the error path/)
  await advance(tools, issueId, lead, { output: 'REVIEW v2' })
  const second = api.getIssue(issueId).reviewRequest.sessionId
  assert.notEqual(second, reviewer, 'every gate round gets its own reviewer session')
  await callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent(second))
  issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.stage, 'dev')
  assert.equal(issue.leadSessionId, lead)
  assert.equal(issue.stageOutputs.review.text, 'REVIEW v2')
  const wake = textsOf(agents.get(lead)).at(-1)
  assert.match(wake, /当前阶段 2\/2：技术开发（dev）/)
  assert.match(wake, /\[dev\.1\] suite passes — 命令：`npm test`/)
  assert.match(wake, /### 需求评审（review）\nREVIEW v2/)
  assert.match(wake, /最后一个阶段：做完调用 baton_issue_submit/)
  assert.equal(ofType(api, 'issue.stage_advanced')[0].payload.bySessionId, second)
})

test('gate human: an agent cannot release it, the panel verdict does', async () => {
  const { api, tools, issueId, lead } = await started({ stages: [
    { id: 'design', label: '技术设计', gate: 'human' },
    { id: 'dev', label: '技术开发' },
  ] })
  await advance(tools, issueId, lead, { output: 'DESIGN' })
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  assert.equal(ofType(api, 'issue.review_requested').length, 0, 'no reviewer for a human gate')
  await assert.rejects(callTool(tools, 'baton_issue_review', { issueId, verdict: 'accept' }, fakeAgent('session-other')), /waits for a human/)
  const after = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(after.state, 'in_progress')
  assert.equal(after.stage, 'dev')
  assert.equal(after.acceptedBy, null, 'a released gate is not an acceptance')
})

test('a next stage with another bot hands off: the queue opens its session, the brief carries upstream output, the old session retires', async () => {
  const { api, tools, agents, issueId, lead, created } = await started({
    stages: [{ id: 'design', label: '技术设计' }, { id: 'dev', label: '技术开发', bot: 'coder' }],
    saveBots: [{ id: 'coder', name: 'coder', prompt: 'You write code.' }],
  })
  await advance(tools, issueId, lead, { output: 'DESIGN: use a queue' })
  await api.pumpNow()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'in_progress')
  assert.equal(issue.assignee, 'coder')
  assert.equal(issue.stage, 'dev')
  const next = issue.leadSessionId
  assert.notEqual(next, lead)
  assert.equal(created.length, 2)
  assert.equal(api.roleOf(next), 'coder')
  const text = textsOf(agents.get(next))[0]
  assert.match(text, /You write code\./)
  assert.match(text, /当前阶段 2\/2：技术开发（dev）/)
  assert.match(text, /### 技术设计（design）\nDESIGN: use a queue/)
  const [handoff] = ofType(api, 'issue.stage_advanced')
  assert.equal(handoff.payload.previousSessionId, lead)
  for (let attempt = 0; attempt < 50 && agents.has(lead); attempt += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(agents.has(lead), false, 'the previous stage session retired')
  assert.equal(api.runtime.status.lastRetire.sessionId, lead)
})

test('a handoff to a missing bot is refused before anything is written', async () => {
  const { api, tools, issueId, lead } = await started({ stages: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B', bot: 'ghost' }] })
  await assert.rejects(advance(tools, issueId, lead), /bot "ghost", which does not exist/)
  assert.equal(api.getIssue(issueId).stage, 'a')
  assert.equal(ofType(api, 'issue.stage_advanced').length, 0)
})

test('a rejection past maxRounds blocks for a human once, without waking the lead', async () => {
  const { api, tools, agents, issueId, lead } = await started({ stages: [
    { id: 'design', label: '技术设计', gate: 'human', maxRounds: 1 },
    { id: 'dev', label: '技术开发' },
  ] })
  await advance(tools, issueId, lead, { output: 'v1' })
  const wakes = textsOf(agents.get(lead)).length
  await api.reviewIssue({ issueId, verdict: 'reject', by: 'human', note: 'no' })
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'blocked')
  assert.equal(issue.blockedNeeds, 'human')
  assert.equal(issue.resumeState, 'in_progress')
  assert.match(issue.blockedReason, /阶段「技术设计」（design）已用 2 轮，上限 1 轮/)
  assert.equal(textsOf(agents.get(lead)).length, wakes, 'neither the rejection nor the automatic block wakes the lead')
  const [blocked] = ofType(api, 'issue.blocked')
  assert.equal(blocked.payload.automated, true)
  assert.equal(blocked.payload.bySessionId, 'workbench')
  await api.runtime.stages.sweep()
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.blocked').length, 1, 'idempotent')
  // A human unblocking gives the stage a fresh budget.
  const resumed = await api.unblockIssue(issueId, 'try again', 'human')
  assert.equal(resumed.state, 'in_progress')
  assert.equal(resumed.stageRounds.design, 1)
})

test('automatic continuations count as rounds; past maxRounds the sweep blocks instead of reviving, once', async t => {
  const clock = clockFor(t)
  const { api, issueId } = await started({
    stages: [{ id: 'dev', label: '技术开发', maxRounds: 2 }, { id: 'test', label: '功能测试' }],
    config: { reliveCooldownMs: 0, reliveLimit: 10 },
    clock,
  })
  for (let minute = 0; minute < 6; minute += 1) { clock.advance(61_000); await api.pumpNow() }
  assert.equal(ofType(api, 'issue.recovery').length, 1, 'one continuation fits the budget (round 2 of 2)')
  const issue = api.getIssue(issueId)
  assert.equal(issue.stageRounds.dev, 2)
  assert.equal(issue.state, 'blocked')
  assert.match(issue.blockedReason, /已用 2 轮，上限 2 轮，自动续跑被拦下/)
  assert.equal(ofType(api, 'issue.blocked').length, 1)
})

test('a stage timeout escalates once; quiet hours neither count nor escalate', async t => {
  const clock = clockFor(t)
  const hour = new Date().getHours()
  const pad = value => String(value).padStart(2, '0')
  const quiet = await started({
    stages: [{ id: 'dev', label: '技术开发', timeoutMs: 60_000 }, { id: 'test', label: '功能测试' }],
    config: { reliveSweepMs: 0, quietHours: [`${pad(hour)}:00-${pad((hour + 2) % 24)}:00`] },
    clock,
  })
  clock.advance(120_000)
  await quiet.api.pumpNow()
  await quiet.api.runtime.stages.sweep()
  assert.equal(quiet.api.getIssue(quiet.issueId).state, 'in_progress', 'quiet hours: no escalation')
  assert.equal(ofType(quiet.api, 'issue.blocked').length, 0)
})

test('a stage timeout outside quiet hours blocks with a stable key', async t => {
  const clock = clockFor(t)
  const { api, issueId } = await started({
    stages: [{ id: 'dev', label: '技术开发', timeoutMs: 60_000 }, { id: 'test', label: '功能测试' }],
    clock,
  })
  clock.advance(30_000)
  await api.runtime.stages.sweep()
  assert.equal(api.getIssue(issueId).state, 'in_progress')
  clock.advance(31_000)
  await api.runtime.stages.sweep()
  await api.runtime.stages.sweep()
  await api.pumpNow()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'blocked')
  assert.match(issue.blockedReason, /停留超过 1 分钟（timeoutMs=60000）/)
  const blocked = ofType(api, 'issue.blocked')
  assert.equal(blocked.length, 1)
  assert.equal(blocked[0].dedupeKey, `stage-timeout:${issueId}:dev:${issue.stageStartedAt}`)
})

test('the last stage finishes with baton_issue_submit: earlier stages cannot submit, stage criteria join the evidence', async () => {
  const { api, tools, issueId, lead } = await started({
    stages: [{ id: 'dev', label: '技术开发' }, { id: 'qa', label: '功能测试', criteria: [{ text: 'e2e green', command: 'npm run e2e' }] }],
    criteria: [{ text: 'docs updated' }],
  })
  const submit = evidence => callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence }, fakeAgent(lead))
  await assert.rejects(submit([{ criterionId: 'crit-1', verdict: 'pass' }]), /stage "dev" \(1\/2\); finish it with baton_stage_advance/)
  await advance(tools, issueId, lead, { output: 'built' })
  await assert.rejects(advance(tools, issueId, lead), /last stage: finish it with baton_issue_submit/)
  await assert.rejects(submit([{ criterionId: 'crit-1', verdict: 'pass' }]), /missing evidence for qa\.1/)
  await submit([{ criterionId: 'crit-1', verdict: 'pass' }, { criterionId: 'qa.1', command: 'npm run e2e', exitCode: 0 }])
  let issue = api.getIssue(issueId)
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.stageGate, null)
  assert.equal(issue.stageOutputs.qa.text, 'done')
  issue = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(issue.state, 'accepted', 'the existing acceptance flow takes over')
})

test('the relations model of a project with stages reports them with source project', async () => {
  const { api } = await started({ stages: [{ id: 'review', label: '需求评审' }, { id: 'dev', label: '技术开发' }] })
  const model = api.flows({ workspace: fixture().root })
  assert.equal(model.source, 'project')
  assert.deepEqual(model.stages.map(stage => stage.id), ['review', 'dev'])
  assert.equal(api.flows({}).source, 'builtin', 'no workspace, no project override')
})

test('the stage file editor reads, validates and saves with a revision', async () => {
  const plugin = await boot({ config: {} })
  const root = fixture().root
  const before = plugin.api.stagesFile(root)
  assert.equal(before.exists, false)
  assert.equal(before.file, join('.baton', 'stages.json'))
  assert.equal(before.revision, 'missing')
  assert.deepEqual(before.stages, [])
  assert.equal(before.error, null)
  const body = `${JSON.stringify({
    version: 1,
    stages: [{ id: 'dev', label: '技术开发', bot: 'coder', maxRounds: 3, criteria: [{ text: 'suite passes', command: 'npm test' }] }],
  }, null, 2)}\n`
  const saved = await plugin.api.saveStages({ workspace: root, text: body, revision: before.revision })
  assert.equal(saved.exists, true)
  assert.equal(saved.error, null)
  assert.equal(saved.revision.length, 64)
  assert.deepEqual(saved.stages.map(stage => [stage.id, stage.label, stage.bot, stage.maxRounds]), [['dev', '技术开发', 'coder', 3]])
  assert.deepEqual(saved.stages[0].criteria, [{ id: 'dev.1', text: 'suite passes', command: 'npm test' }])
  assert.equal(saved.backup, null)
  assert.equal(readFileSync(join(root, '.baton', 'stages.json'), 'utf8'), body)
  const runtimeRead = plugin.api.runtime.stages.stagesFor({ workspacePath: root })
  assert.equal(runtimeRead[0].id, 'dev', 'the runtime reads the new file immediately (cache cleared)')
  await assert.rejects(
    plugin.api.saveStages({ workspace: root, text: '{"version":1,"stages":[]}', revision: before.revision }),
    /changed since it was read/,
  )
  await assert.rejects(
    plugin.api.saveStages({ workspace: root, text: '{"version":1,"stages":[{"id":"dev","label":"D","maxRound":3}]}', revision: saved.revision }),
    /invalid stage definitions/,
  )
  assert.equal(readFileSync(join(root, '.baton', 'stages.json'), 'utf8'), body, 'an invalid write leaves the file untouched')
  const cleared = await plugin.api.saveStages({ workspace: root, text: '{"version":1,"stages":[]}\n', revision: saved.revision })
  assert.deepEqual(cleared.stages, [])
  assert.equal(cleared.backup !== null, true)
  assert.equal(plugin.api.runtime.stages.stagesFor({ workspacePath: root }), null)
})

test('an existing invalid stage file is returned with its text and revision for repair', async () => {
  const plugin = await boot({ config: {} })
  const root = fixture().root
  const broken = '{"version":1,"stages":[{"id":"dev","label":"D","bogus":1}]}'
  writeFileSync(join(root, '.baton', 'stages.json'), broken)
  const read = plugin.api.stagesFile(root)
  assert.equal(read.exists, true)
  assert.equal(read.text, broken)
  assert.deepEqual(read.stages, [])
  assert.match(read.error, /bogus is not a stage field/)
  assert.equal(read.revision.length, 64)
  assert.equal(plugin.api.runtime.stages.stagesFor({ workspacePath: root }), null)
  const fixed = '{"version":1,"stages":[{"id":"dev","label":"开发"}]}\n'
  const saved = await plugin.api.saveStages({ workspace: root, text: fixed, revision: read.revision })
  assert.equal(saved.error, null)
  assert.deepEqual(saved.stages.map(stage => stage.id), ['dev'])
})

test('flows carries the stage file parse error instead of hiding it', async () => {
  writeFileSync(join(fixture().root, '.baton', 'stages.json'), '{"version":1,"stages":[{"id":"dev","label":"D","maxRound":3}]}')
  const plugin = await boot({ config: {} })
  const model = plugin.api.flows({ workspace: fixture().root })
  assert.equal(model.source, 'builtin')
  assert.match(model.stagesError, /maxRound is not a stage field/)
})
