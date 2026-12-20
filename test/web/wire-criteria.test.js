import assert from 'node:assert/strict'
import test from 'node:test'
import { WORKBENCH_INVOCATIONS, WORKBENCH_SPEC } from '../../src/host/wire.js'
import { client, memoryStorage } from '../helpers/wire-fixture.js'

const core = client.core

function paramsOf(method) {
  const row = WORKBENCH_SPEC.find(item => item.method === method)
  assert.ok(row, `${method} is declared`)
  return row.params
}

test('the criteria contract mirror still matches the host spec', () => {
  assert.deepEqual(core.SPEC, WORKBENCH_SPEC, 'client.js mirrors wire.js; edit both')
  assert.deepEqual(core.INVOCATIONS.map(item => item.parameters.length), WORKBENCH_INVOCATIONS.map(item => item.parameters.length))
})

test('the criteria parameters are declared last, in wire order', () => {
  assert.deepEqual(paramsOf('createIssue').map(item => item.name), ['title', 'body', 'workspace', 'assignee', 'autoAssign', 'criteria', 'useWorktree'])
  assert.deepEqual(paramsOf('updateIssue').map(item => item.name), ['issueId', 'title', 'body'])
  assert.deepEqual(paramsOf('setCriteria').map(item => item.name), ['issueId', 'criteria'])
  assert.deepEqual(paramsOf('reviewIssue').map(item => item.name), ['issueId', 'verdict', 'body', 'override'])
  const create = paramsOf('createIssue').at(-2)
  const useWorktree = paramsOf('createIssue').at(-1)
  const criteria = paramsOf('setCriteria').at(-1)
  const review = paramsOf('reviewIssue').at(-1)
  assert.deepEqual(create.schema, { type: 'string' })
  assert.deepEqual(useWorktree.schema, { type: 'boolean' })
  assert.deepEqual(criteria.schema, { type: 'string' })
  assert.deepEqual(review.schema, { type: 'boolean' })
  assert.match(create.description, /criteria|验收标准/)
  assert.match(useWorktree.description, /worktree/)
  assert.match(criteria.description, /criteria|验收标准/)
  assert.match(review.description, /override|跳过/)
})

test('criteria text round-trips text, commands, blank lines and :: in a command', () => {
  const criteria = [
    { text: '构建通过', command: 'npm run build' },
    { text: '人工确认木纹方向' },
    { text: '日志检查', command: 'echo a::b' },
  ]
  const text = core.criteriaText(criteria)
  assert.equal(text, '构建通过 :: npm run build\n人工确认木纹方向\n日志检查 :: echo a::b')
  assert.deepEqual(core.parseCriteriaText(text), criteria)
})

test('parseCriteriaText keeps only the first :: as the separator', () => {
  assert.deepEqual(core.parseCriteriaText('检查输出 :: echo a::b'), [{ text: '检查输出', command: 'echo a::b' }])
  assert.deepEqual(core.parseCriteriaText('  :: 只有命令'), [])
  assert.deepEqual(core.parseCriteriaText('只有文本 ::'), [{ text: '只有文本' }])
  assert.deepEqual(core.parseCriteriaText('a :: b :: c'), [{ text: 'a', command: 'b :: c' }])
})

test('criteria text ignores blank and malformed rows and empty arrays are stable', () => {
  assert.equal(core.criteriaText([]), '')
  assert.equal(core.criteriaText(undefined), '')
  assert.deepEqual(core.parseCriteriaText(''), [])
  assert.deepEqual(core.parseCriteriaText('   \n\n  \t\n'), [])
  assert.deepEqual(core.parseCriteriaText('第一条\n\n第二条\r\n'), [{ text: '第一条' }, { text: '第二条' }])
  assert.equal(core.criteriaText([null, 3, [], { text: '  ' }, { text: '保留', command: '  echo ok  ' }]), '保留 :: echo ok')
  assert.equal(core.criteriaText([{ text: '没有命令', command: '   ' }]), '没有命令')
})

test('criteria text caps the row count and each field like the host parser', () => {
  const long = 'x'.repeat(2100)
  assert.deepEqual(core.parseCriteriaText(`${long} :: ${long}`), [{ text: 'x'.repeat(2000), command: 'x'.repeat(2000) }])
  const many = Array.from({ length: 25 }, (_, index) => `第 ${index + 1} 条`).join('\n')
  const parsed = core.parseCriteriaText(many)
  assert.equal(parsed.length, 20)
  assert.equal(parsed[0].text, '第 1 条')
  assert.equal(parsed.at(-1).text, '第 20 条')
  assert.equal(core.criteriaText(Array.from({ length: 25 }, (_, index) => ({ text: `第 ${index + 1} 条` }))).split('\n').length, 20)
})

test('criteriaState reports pass, fail, missing and manual per criterion', () => {
  const issue = {
    criteria: [
      { id: 'crit-1', text: '构建通过', command: 'npm test' },
      { id: 'crit-2', text: '类型检查', command: 'npm run typecheck' },
      { id: 'crit-3', text: '冒烟', command: 'npm run smoke' },
      { id: 'crit-4', text: '人工确认' },
      { id: 'crit-5', text: '人工拒绝' },
      { id: 'crit-6', text: '等待人工' },
    ],
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', command: 'npm run typecheck', exitCode: 2 },
      { criterionId: 'crit-4', verdict: 'pass' },
      { criterionId: 'crit-5', verdict: 'fail' },
    ],
  }
  assert.deepEqual(core.criteriaState(issue).map(row => row.status), ['pass', 'fail', 'missing', 'pass', 'fail', 'manual'])
  assert.deepEqual(core.criteriaState(issue)[0], { id: 'crit-1', text: '构建通过', command: 'npm test', status: 'pass' })
  assert.deepEqual(core.criteriaState(issue)[3], { id: 'crit-4', text: '人工确认', command: '', status: 'pass' })
})

test('criteriaState returns nothing without criteria and tolerates malformed input', () => {
  assert.deepEqual(core.criteriaState(null), [])
  assert.deepEqual(core.criteriaState({}), [])
  assert.deepEqual(core.criteriaState({ criteria: [] }), [])
  assert.deepEqual(core.criteriaState({ criteria: 'nope', evidence: [] }), [])
  assert.deepEqual(core.criteriaState({
    criteria: [null, { text: '  ' }, 'raw', { id: 'crit-9', text: '无证据', command: 'npm test' }],
    evidence: [null, 'raw', { criterionId: 'crit-9' }],
  }), [{ id: 'crit-9', text: '无证据', command: 'npm test', status: 'fail' }])
  assert.deepEqual(core.criteriaState({ criteria: [{ text: '自动补 id', command: 'npm test' }] }), [
    { id: 'crit-1', text: '自动补 id', command: 'npm test', status: 'missing' },
  ])
})

test('staleCriteriaSignature only treats an arguments-invalid criteria rejection as a legacy host', () => {
  assert.equal(core.staleCriteriaSignature(new Error('gateway/arguments-invalid: unexpected "criteria"')), true)
  assert.equal(core.staleCriteriaSignature('gateway/arguments-invalid: unexpected criteria'), true)
  assert.equal(core.staleCriteriaSignature(new Error('gateway/arguments-invalid: unexpected "autoAssign"')), false)
  assert.equal(core.staleCriteriaSignature(new Error('cannot submit: criteria needs evidence')), false)
  assert.equal(core.staleCriteriaSignature(undefined), false)
})

test('the compose draft keeps criteria across a reload and tolerates old drafts', () => {
  const storage = memoryStorage()
  core.persistCompose(storage, {
    composing: true, newTitle: 't', newBody: 'b', newWorkspace: '', newAssignee: '', newCriteria: '构建 :: npm test',
  })
  assert.equal(core.readCompose(storage).criteria, '构建 :: npm test')
  core.persistCompose(storage, { composing: false, newTitle: '', newBody: '' })
  assert.equal(core.readCompose(storage).criteria, '构建 :: npm test', 'a stale empty form never erases the criteria draft')
  storage.setItem(core.COMPOSE_KEY, JSON.stringify({ composing: true, title: 'old', body: '' }))
  assert.equal(core.readCompose(storage).criteria, '', 'a draft written before criteria existed has none')
})

test('compose sends criteria JSON and degrades safely on a five-argument host', async () => {
  const calls = []
  const t = value => value
  const remote = (failOnCriteria) => ({
    createIssue: async (...args) => {
      calls.push(args)
      if (failOnCriteria && args.length > 5) throw new Error('gateway/arguments-invalid: args fields do not match the descriptor: unexpected "criteria"')
      return { ok: true, value: { issue: { id: 'created' } } }
    },
    listIssues: async () => ({ items: [] }), workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: [] }), agents: async () => ({ items: [] }),
    status: async () => ({}), roles: async () => ({ items: [] }), roleSave: async () => ({}),
    tools: async () => ({ items: [] }), models: async () => ({ items: [] }),
    getIssue: async id => ({ issue: { id }, comments: [], decisions: [] }),
  })
  const form = criteria => ({ newTitle: 'new', newBody: '', newWorkspace: '', newAssignee: '', roles: [], newCriteria: criteria })

  core.panel.set({ project: '', issueId: null, error: undefined })
  await core.submitCompose(remote(false), t, form('构建 :: npm test\n人工确认'), false)
  assert.deepEqual(calls[0], ['new', '', '', '', true, JSON.stringify([
    { text: '构建', command: 'npm test' },
    { text: '人工确认' },
  ])])

  calls.length = 0
  await core.submitCompose(remote(true), t, form('人工确认'), false)
  assert.equal(calls.length, 1, 'criteria are never silently dropped')
  assert.equal(core.panel.get().error, 'composeHeldNeedsRestart')
  assert.equal(core.panel.get().busy, false)

  calls.length = 0
  core.panel.set({ error: undefined })
  await core.submitCompose(remote(true), t, form(''), false)
  assert.deepEqual(calls[0].length, 6)
  assert.deepEqual(calls[1], ['new', '', '', '', true], 'only the empty-criteria call retries with five arguments')
  assert.equal(core.panel.get().error, undefined)

  calls.length = 0
  await core.submitCompose(remote(true), t, { ...form(''), newAssignee: core.NO_ASSIGNEE }, false)
  assert.deepEqual(calls[1], ['new', '', '', '', false], 'a five-argument host still understands "no bot"')
})

test('staleOverrideSignature recognizes only the new review argument rejection', () => {
  assert.equal(core.staleOverrideSignature(new Error('gateway/arguments-invalid: args fields do not match the descriptor: unexpected "override"')), true)
  assert.equal(core.staleOverrideSignature('gateway/arguments-invalid: criteria'), false)
  assert.equal(core.staleOverrideSignature(new Error('gateway/arguments-invalid: unexpected "criteria"')), false)
  assert.equal(core.staleOverrideSignature(undefined), false)
})
