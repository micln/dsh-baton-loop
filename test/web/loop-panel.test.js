import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { client } from '../helpers/wire-fixture.js'
import { DICTS } from '../helpers/client-chunks.mjs'
import { panelFields, SETTINGS_FIELDS } from '../../src/storage/settings.js'
import { issueView } from '../../src/host/service.js'
import { buildFlows } from '../../src/domain/flows.js'

/**
 * Panel wiring of the loop features (worktree, progress, auto review / block
 * needs, CI/PR links, stages): the host view carries the fields, the client's
 * pure readers turn them into what the detail pane and the settings tab draw.
 */
const core = client.core

const LOOP_KEYS = [
  'stagePill', 'stageHint', 'stageRound', 'stageStay', 'stageTitle', 'stageNoOutputs', 'stageOutputOf', 'stageOutputCurrent',
  'stageRelease', 'stageReject', 'stageReleasedNotice', 'stageGateTitle', 'stageGateNeed', 'stageGateHint', 'stageGatePlaceholder', 'stageGateReviewer',
  'progressTitle', 'progressRejection', 'progress_tried', 'progress_blocker', 'progress_next', 'progress_notes', 'progressReadOnly',
  'linksTitle', 'ciHint', 'ci_success', 'ci_failure', 'ci_pending', 'ci_none', 'prNone', 'pr_open', 'pr_merged', 'pr_closed',
  'machine_passed', 'machine_rejected', 'machine_requested', 'machine_skipped', 'machinePassedNeed',
  'blockedNeedsHuman', 'blockedNeedsAgent', 'worktreeCopy', 'worktreeCopied', 'settingsReviewerOff', 'settingsEnabled',
  'settingsOption_worktreeMode_off', 'settingsOption_worktreeMode_per_issue',
]

test('every new panel string exists in both dictionaries', () => {
  for (const lang of ['en', 'zh']) {
    for (const key of LOOP_KEYS) assert.equal(typeof DICTS[lang][key], 'string', `${lang}.${key}`)
    for (const [key, texts] of Object.entries(core.SETTINGS_TEXT)) {
      for (const text of texts) assert.equal(typeof DICTS[lang][text], 'string', `${lang}.${text} (${key})`)
    }
  }
  // The stage-gate wording must say it is not the acceptance.
  assert.match(DICTS.zh.stageGateNeed, /不是需求验收/)
  assert.match(DICTS.en.stageGateNeed, /not acceptance/)
})

test('stage pipeline editor, detail and relations wording exist in both dictionaries', () => {
  const keys = [
    'stagesTitle', 'stagesEditorHint', 'stagesFile', 'stagesEmptyHint', 'stagesAdd', 'stagesStage', 'stagesRemove', 'stagesMoveUp', 'stagesMoveDown',
    'stagesId', 'stagesLabel', 'stagesBot', 'stagesBotInherit', 'stagesGate', 'stagesGateNone', 'stagesGateReviewer', 'stagesGateHuman',
    'stagesReviewer', 'stagesReviewerInherit', 'stagesMaxRounds', 'stagesTimeoutMs', 'stagesCriteria', 'stagesCriterionText',
    'stagesCriterionCommand', 'stagesAddCriterion', 'stagesRemoveCriterion', 'stagesSave', 'stagesReload', 'stagesSaved',
    'stagesNeedsRestart', 'stagesFileInvalid', 'stagesRawHint', 'stagesMissingBot', 'stagesMissingBotHelp', 'stagesLoadFirst',
    'stagesCriteriaEmpty', 'stageRunsAs', 'stageGateLine', 'stageCriteriaTitle', 'stageNextSame', 'stageNextBot', 'stageCommand',
    'flowStagesTitle', 'flowStagesHint', 'flowStageBot', 'flowStageOwner', 'flowStageGate', 'flowStageMove',
  ]
  for (const lang of ['en', 'zh']) {
    for (const key of keys) assert.equal(typeof DICTS[lang][key], 'string', `${lang}.${key}`)
  }
  // Every designed stage move and its condition has readable wording.
  const flow = buildFlows({ stages: [{ id: 'dev', label: '开发' }] })
  for (const edge of flow.stageFlow) {
    for (const lang of ['en', 'zh']) {
      assert.equal(typeof DICTS[lang][`flowStageMove_${edge.stage}`], 'string', `${lang}.flowStageMove_${edge.stage}`)
      if (typeof edge.condition === 'string' && edge.condition !== '') {
        assert.equal(typeof DICTS[lang][`flowCond_${edge.condition}`], 'string', `${lang}.flowCond_${edge.condition}`)
      }
    }
  }
})

test('every host settings field is rendered with a label, help line and a fitting control', () => {
  // What the settings RPC sends (settings-api.js maps SETTINGS_FIELDS like this).
  const fields = panelFields().map(field => ({ key: field.key, kind: field.kind, options: field.options ? [...field.options] : null }))
  assert.equal(fields.length, SETTINGS_FIELDS.length)
  for (const field of fields) {
    assert.ok(core.SETTINGS_FORM_KEYS.includes(field.key), `${field.key} has a form slot`)
    assert.equal(core.SETTINGS_TEXT[field.key].length >= 2, true, `${field.key} has label + help`)
  }
  const kinds = Object.fromEntries(fields.map(field => [field.key, core.settingsControlKind(field)]))
  assert.equal(kinds.autoReviewer, 'reviewer', 'a bot dropdown with an "off" choice, not free text')
  assert.equal(core.settingsControlKind({ key: 'mrReviewer', kind: 'text' }), 'reviewer', 'MR auto review uses the same bot dropdown with an "off" choice')
  assert.equal(kinds.worktreeMode, 'enum')
  // mrWatch is a plain enum from the host: its options come from the dictionaries.
  assert.equal(core.settingsControlKind({ key: 'mrWatch', kind: 'enum', options: ['off', 'auto', 'gh', 'glab', 'gt'] }), 'enum')
  for (const option of ['off', 'auto', 'gh', 'glab', 'gt']) {
    for (const lang of ['en', 'zh']) assert.equal(typeof DICTS[lang][`settingsOption_mrWatch_${option}`], 'string', `${lang}.settingsOption_mrWatch_${option}`)
  }
  for (const key of ['humanFinalAcceptance', 'reviewerDifferentModel', 'requireCiPass', 'devMode']) {
    assert.equal(kinds[key], 'check')
    assert.equal(typeof core.SETTINGS_TEXT[key][2], 'string', `${key} has its own checkbox text`)
  }
  assert.equal(kinds.autoAssignRole, 'role')
  assert.equal(kinds.wakePreset, 'preset')
  assert.equal(kinds.agentLoadDefault, 'number')
  // An older host sends no options: the enum falls back to a text box.
  assert.equal(core.settingsControlKind({ key: 'worktreeMode', kind: 'enum', options: null }), 'text')
  // The form carries the new fields so a save names them explicitly.
  const form = core.settingsFormValues({ autoReviewer: '', mrReviewer: 'bot-a', humanFinalAcceptance: true, requireCiPass: false, worktreeMode: 'off' }, {}, 'global')
  assert.deepEqual([form.autoReviewer, form.mrReviewer, form.humanFinalAcceptance, form.requireCiPass, form.worktreeMode], ['', 'bot-a', 'true', 'false', 'off'])
})

test('"Needs me" only takes blocks a human must clear', () => {
  const agents = [{ sessionId: 's1', status: 'running' }]
  const base = { id: 'i', state: 'blocked', leadSessionId: 's1', updatedAt: 0 }
  assert.equal(core.needsMeReason({ ...base, blockedNeeds: 'human' }, agents, 1), 'blocked')
  assert.equal(core.needsMeReason({ ...base, blockedNeeds: null }, agents, 1), 'blocked', 'an older record without needs is the human\'s')
  assert.equal(core.needsMeReason({ ...base, blockedNeeds: 'agent' }, agents, 1), null)
  assert.equal(core.needsMeReason({ ...base, blockedNeeds: 'agent' }, agents, 1, { kind: 'question' }), 'decision', 'a live question still needs you')
  const issues = [{ ...base, id: 'a', blockedNeeds: 'agent' }, { ...base, id: 'h', blockedNeeds: 'human' }]
  const attention = new Map(issues.map(issue => [issue.id, core.needsMeReason(issue, agents, 1)]).filter(([, reason]) => reason !== null))
  assert.equal(core.filterCounts(issues, attention).needs_me, 1)
  assert.equal(core.blockNeeds({ blockedNeeds: 'agent' }), 'agent')
  assert.equal(core.blockNeeds({}), 'human')
})

function stagedProject() {
  const root = mkdtempSync(join(tmpdir(), 'wb-loop-'))
  mkdirSync(join(root, '.baton'))
  writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({
    version: 1,
    stages: [
      { id: 'review', label: '需求评审', maxRounds: 3, bot: 'coder', criteria: [{ text: 'scope agreed', command: 'npm test' }] },
      { id: 'design', label: '设计', gate: 'human' },
      { id: 'dev', label: '开发', bot: 'qa' },
    ],
  }))
  return root
}

function record(overrides = {}) {
  return {
    id: 'issue-1', title: 't', body: '', state: 'in_progress', labels: [], assignee: 'dev', comments: [], tasks: [],
    createdAt: 1, updatedAt: 1, ...overrides,
  }
}

test('issueView carries worktree, links, CI, progress and stage definitions that the client reads back', () => {
  const root = stagedProject()
  const issue = record({
    workspacePath: root,
    worktree: { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1', base: 'main' },
    links: { prs: [{ url: 'https://github.com/o/r/pull/4', number: 4, state: 'merged', branch: 'baton/issue-1', at: 5 }] },
    ci: { sha: 'abcdef1234', conclusion: 'failure', name: 'test', url: 'https://ci/1', at: 6, runs: [{ name: 'lint', conclusion: 'success', at: 6 }, { name: 'test', conclusion: 'failure', url: 'https://ci/1', at: 6 }] },
    progress: { tried: 'reran', blocker: null, next: 'fix flake', notes: null, updatedAt: 7, bySessionId: 's1', rejection: { note: 'missing test', by: 'human', at: 8 } },
    blockedNeeds: null,
    machineReview: { verdict: 'accept', reviewerSessionId: 's-r', at: 9, note: 'crit-1 reran' },
    stage: 'design', stageRounds: { review: 2, design: 1 }, stageStartedAt: 1000,
    stageOutputs: { review: { text: 'SCOPE: login', at: 900 }, design: { text: 'DESIGN v1', at: 1500 } },
    stageGate: null,
  })
  const row = issueView(issue)
  assert.deepEqual(row.worktree, issue.worktree)
  assert.equal(row.links.prs[0].state, 'merged')
  assert.equal(row.ci.conclusion, 'failure')
  assert.equal(row.progress, undefined, 'the board row stays small')
  assert.equal(row.stageDefs, undefined)
  const detail = issueView(issue, 0, true)
  assert.deepEqual(detail.stageDefs.map(stage => [stage.id, stage.label, stage.maxRounds, stage.gate]), [['review', '需求评审', 3, 'none'], ['design', '设计', null, 'human'], ['dev', '开发', null, 'none']])
  assert.equal(detail.stageDefs[0].bot, 'coder', 'the detail can say who runs the stage')
  assert.deepEqual(detail.stageDefs[0].criteria, [{ id: 'review.1', text: 'scope agreed', command: 'npm test' }])
  assert.equal(detail.stageDefs[1].bot, null)
  assert.equal(detail.stageDefs[2].bot, 'qa')

  const ci = core.ciView(detail)
  assert.equal(ci.status, 'failure')
  assert.deepEqual([ci.name, ci.url, ci.sha, ci.runs.length], ['test', 'https://ci/1', 'abcdef1', 2])
  assert.deepEqual(ci.prs, [{ url: 'https://github.com/o/r/pull/4', number: 4, state: 'merged', branch: 'baton/issue-1' }])

  const progress = core.progressView(detail.progress)
  assert.deepEqual(progress.rows.map(item => item.key), ['tried', 'next'])
  assert.equal(progress.rejection.note, 'missing test')

  const stage = core.stageInfo(detail, 1000 + 2 * 3600e3)
  assert.deepEqual([stage.label, stage.index, stage.total, stage.round, stage.maxRounds, stage.gate], ['设计', 2, 3, 1, null, null])
  assert.equal(core.durationText(stage.stayMs), '2h')
  assert.deepEqual(stage.outputs.map(item => item.id), ['review'], 'only upstream outputs while the stage is running')
  assert.deepEqual(stage.current, { id: 'design', bot: '', reviewer: '', gate: 'human', criteria: [] })
  assert.deepEqual(stage.next, { id: 'dev', label: '开发', bot: 'qa' }, 'the next stage names the bot that takes over')
  assert.deepEqual(stage.stages.map(item => item.bot), ['coder', '', 'qa'])

  // An unstaged, unlinked record keeps the new readers quiet.
  const plain = issueView(record())
  assert.equal(core.ciView(plain), null)
  assert.equal(core.stageInfo(plain), null)
  assert.equal(core.progressView(issueView(record(), 0, true).progress), null)
  assert.equal(plain.worktree, null)
})

test('a human stage gate turns the review card into a stage release; machine review is labelled', () => {
  const gate = { stage: 'design', gate: 'human', next: 'dev', eventId: 'e1', requestedBy: 's1', at: 2 }
  const issue = {
    state: 'awaiting_acceptance', stage: 'design', stageGate: gate, stageRounds: { design: 1 }, stageStartedAt: 1,
    stageDefs: [{ id: 'review', label: 'R' }, { id: 'design', label: 'D', maxRounds: 2 }],
    stageOutputs: { review: { text: 'r' }, design: { text: 'd' } },
  }
  assert.equal(core.stageGated(issue), true)
  const info = core.stageInfo(issue, 61e3)
  assert.equal(info.gate, 'human')
  assert.deepEqual(info.outputs.map(item => [item.id, item.current]), [['review', false], ['design', true]], 'the output waiting for release is shown too')
  assert.equal(core.stageGated({ ...issue, stageGate: { ...gate, stage: 'review' } }), false, 'a stale gate is not a release')
  assert.equal(core.stageGated({ state: 'awaiting_acceptance' }), false, 'a plain submission is the acceptance')

  assert.deepEqual(core.machineReviewView({ machineReview: { verdict: 'accept', note: 'ok', reviewerSessionId: 's-r' } }), { kind: 'passed', note: 'ok', sessionId: 's-r' })
  assert.equal(core.machineReviewView({ machineReview: { verdict: 'reject', note: 'no' } }).kind, 'rejected')
  assert.equal(core.machineReviewView({ reviewRequest: { status: 'requested', sessionId: 's-r' } }).kind, 'requested')
  assert.deepEqual(core.machineReviewView({ reviewRequest: { status: 'skipped', reason: 'same-model' } }), { kind: 'skipped', note: 'same-model', sessionId: null })
  assert.equal(core.machineReviewView({}), null)
})

test('CI status: none until a check reports, unsafe links are dropped', () => {
  assert.equal(core.ciView({ ci: { sha: 'a', conclusion: 'pending', runs: [] } }).status, 'none')
  assert.equal(core.ciView({ ci: { conclusion: 'pending', runs: [{ name: 'x', conclusion: 'pending' }] } }).status, 'pending')
  assert.equal(core.ciView({ ci: { conclusion: 'success', runs: [{ name: 'x', conclusion: 'success' }] } }).status, 'success')
  const view = core.ciView({ ci: { conclusion: 'failure', url: 'javascript:alert(1)', runs: [{ name: 'x', conclusion: 'failure' }] }, links: { prs: [{ url: 'https://pr/1' }] } })
  assert.equal(view.url, '')
  assert.deepEqual(view.prs[0], { url: 'https://pr/1', number: null, state: 'open', branch: '' })
  assert.equal(core.ciView({ links: { prs: [] } }), null)
  assert.equal(core.durationText(30e3), '1m')
  assert.equal(core.durationText(3 * 86400e3), '3d')
})

test('icon paths ship in the styles chunk with every glyph the panel names', async () => {
  const { chunk } = await import('../helpers/client-chunks.mjs')
  const { GLYPHS } = chunk('client.styles.js')
  for (const name of ['comment', 'bolt', 'folder', 'search', 'check', 'alert', 'clock', 'branch', 'edit', 'arrowUp', 'arrowDown']) {
    assert.ok(Array.isArray(GLYPHS[name]) && GLYPHS[name].length > 0, name)
  }
})

test('the stage editor converts form drafts to the exact file body and back', () => {
  const drafts = core.toStageDrafts([{
    id: 'dev', label: '技术开发', bot: 'coder', gate: 'reviewer', reviewer: 'verifier',
    maxRounds: 5, timeoutMs: 60000, criteria: [{ id: 'dev.1', text: 'suite', command: 'npm test' }],
  }])
  assert.equal(drafts[0].maxRounds, '5')
  assert.equal(drafts[0].timeoutMs, '60000')
  assert.deepEqual(core.stagesFromDrafts(drafts), [{
    id: 'dev', label: '技术开发', bot: 'coder', reviewer: 'verifier', gate: 'reviewer',
    maxRounds: 5, timeoutMs: 60000, criteria: [{ text: 'suite', command: 'npm test' }],
  }])
  const text = core.stagesFileText(drafts)
  assert.deepEqual(JSON.parse(text), { version: 1, stages: core.stagesFromDrafts(drafts) })
  const sparse = [{ id: 'a', label: 'A', bot: '', reviewer: '', gate: 'none', maxRounds: '', timeoutMs: '', criteria: [{ text: '', command: '' }, { text: ' ok ' }] }]
  assert.deepEqual(core.stagesFromDrafts(sparse), [{ id: 'a', label: 'A', criteria: [{ text: 'ok' }] }])
  const numberBad = [{ id: 'a', label: 'A', bot: '', reviewer: '', gate: 'none', maxRounds: 'lots', timeoutMs: '', criteria: [] }]
  assert.equal(Number.isNaN(core.stagesFromDrafts(numberBad)[0].maxRounds), true, 'the host parser rejects a non-numeric limit')
})

test('the stage editor loads a project file and saves the form under its loaded revision', async () => {
  const t = key => key
  const calls = []
  const remote = {
    stages: workspace => {
      calls.push(['load', workspace])
      return { ok: true, value: {
        file: '.baton/stages.json', exists: true, text: '{"version":1,"stages":[]}\n', stages: [{ id: 'dev', label: '开发', bot: 'coder', gate: 'none', criteria: [] }],
        error: null, revision: 'r1',
      } }
    },
    saveStages: (...args) => {
      calls.push(['save', ...args])
      return { ok: true, value: {
        file: '.baton/stages.json', exists: true, text: args[1], stages: [{ id: 'dev', label: '开发', bot: '' }],
        error: null, revision: 'r2',
      } }
    },
  }
  core.panel.set({
    stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesBusy: false, stagesError: undefined,
    settings: { roles: [] }, issueId: null, tab: 'settings',
  })
  assert.equal(await core.loadStages(remote, t, '/project'), true)
  assert.equal(core.panel.get().stagesWorkspace, '/project')
  assert.equal(core.panel.get().stagesRaw, false)
  assert.equal(core.panel.get().stagesDraft.stages[0].id, 'dev')
  core.panel.set({ stagesDraft: { stages: [{ id: 'dev', label: '开发', bot: '', reviewer: '', gate: 'none', maxRounds: '', timeoutMs: '', criteria: [] }] } })
  assert.equal(await core.saveStages(remote, t), true)
  const save = calls.find(call => call[0] === 'save')
  assert.equal(save[1], '/project')
  assert.equal(save[3], 'r1', 'the revision from the read is sent back')
  assert.deepEqual(JSON.parse(save[2]), { version: 1, stages: [{ id: 'dev', label: '开发' }] })
  assert.equal(core.panel.get().stages.revision, 'r2')
  assert.equal(core.panel.get().stagesDraft.stages[0].bot, '')
  // A host that predates the editor's RPCs says to restart instead of pretending the project has no stages.
  core.panel.set({ stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesRaw: false, stagesError: undefined, stagesBusy: false })
  assert.equal(await core.loadStages({}, t, '/project'), false)
  assert.equal(core.panel.get().stagesError, 'stagesNeedsRestart')
})

test('an invalid stage file opens as raw text and a failed save keeps the draft and shows the host error', async () => {
  const t = key => key
  const data = { file: '.baton/stages.json', exists: true, text: '{broken', stages: [], error: 'invalid JSON: bad', revision: 'r1' }
  const remote = {
    stages: () => ({ ok: true, value: data }),
    saveStages: () => ({ ok: false, error: { code: 'gateway', message: 'stages file changed since it was read; reload' } }),
  }
  core.panel.set({ stages: undefined, stagesWorkspace: '', stagesDraft: undefined, stagesText: undefined, stagesRaw: false, stagesError: undefined, stagesBusy: false, issueId: null, tab: 'settings' })
  assert.equal(await core.loadStages(remote, t, '/project'), true)
  assert.equal(core.panel.get().stagesRaw, true)
  assert.equal(core.panel.get().stagesText, '{broken')
  assert.equal(core.panel.get().stagesDraft, undefined)
  core.panel.set({ stagesText: '{"version":1,"stages":[]}' })
  assert.equal(await core.saveStages(remote, t), false)
  assert.match(core.panel.get().stagesError, /changed since it was read/)
  assert.equal(core.panel.get().stagesText, '{"version":1,"stages":[]}', 'the repair text stays in the editor')
})
