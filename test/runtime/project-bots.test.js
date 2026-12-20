import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_BOTS_RELATIVE, readProjectBots, writeProjectBots } from '../../src/storage/bot-store.js'
import { botRosterText, roleSummary } from '../../src/runtime/roles.js'
import { MAIN, boot, callTool, fakeAgent, fixture, test } from '../helpers/plugin-fixture.js'

const findRole = (api, id) => api.listRoles().find(item => item.id === id)

const role = {
  id: 'bot-alpha', name: 'Alpha 机器人', avatar: '', prompt: '做 Alpha 的事\n详细指令', model: null,
  load: 2, allow: [], deny: [], mcp: null, skills: null, disabled: false, updatedAt: 7,
}

test('project bots round-trip through <workspace>/.baton/bots.json with revision checks', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-project-bots-')))
  try {
    const first = readProjectBots(root)
    assert.equal(first.exists, false)
    assert.deepEqual(first.bots, [])
    assert.equal(first.error, undefined)

    const written = writeProjectBots(root, [role], first.revision)
    assert.equal(written.path, join(root, PROJECT_BOTS_RELATIVE))
    assert.equal(existsSync(written.path), true)
    const file = JSON.parse(readFileSync(written.path, 'utf8'))
    assert.equal(file.version, 1)
    assert.deepEqual(file.bots, [role], 'the project file stores the plain bot rows, not derived scope fields')
    const read = readProjectBots(root)
    assert.equal(read.exists, true)
    assert.equal(read.error, undefined)
    assert.deepEqual(read.bots, [role])
    assert.equal(read.revision, written.revision)

    assert.throws(() => writeProjectBots(root, [], first.revision), /changed since it was read/)
    assert.deepEqual(readProjectBots(root).bots, [role], 'a stale writer cannot clobber the newer file')

    writeFileSync(written.path, '{"version":1,"bots":[]}')
    assert.deepEqual(readProjectBots(root).bots, [])
    writeFileSync(written.path, '{not json')
    const broken = readProjectBots(root)
    assert.match(broken.error, /unreadable bots file/)
    assert.deepEqual(broken.bots, [])
    writeFileSync(written.path, JSON.stringify({ version: 1, bots: [role, role] }))
    assert.match(readProjectBots(root).error, /duplicate bot id/)
    writeFileSync(written.path, JSON.stringify({ version: 1, bots: [{ ...role, allow: 'nope' }] }))
    assert.match(readProjectBots(root).error, /invalid allow list/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('project bots live in the project .baton file and list with their scope', async () => {
  const root = fixture().root
  const alpha = join(root, 'proj-alpha')
  const beta = join(root, 'proj-beta')
  mkdirSync(alpha, { recursive: true })
  mkdirSync(beta, { recursive: true })
  const { api } = await boot({
    agents: new Map([[MAIN, fakeAgent(MAIN)]]),
    workspaces: [
      { id: 'ws-alpha', path: alpha, title: 'Alpha' },
      { id: 'ws-beta', path: beta, title: 'Beta' },
    ],
  })

  assert.equal(api.listRoles().find(item => item.id === 'steward').scope, 'global')
  const saved = api.saveRole({ ...role, id: 'bot-alpha', prompt: '旧摘要\n旧正文', scope: 'project', workspace: 'ws-alpha' })
  assert.equal(saved.scope, 'project')
  assert.equal(saved.workspaceId, 'ws-alpha')
  assert.equal(saved.workspaceTitle, 'Alpha')

  const file = join(alpha, '.baton', 'bots.json')
  assert.equal(existsSync(file), true)
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.version, 1)
  assert.deepEqual(stored.bots.map(bot => bot.id), ['bot-alpha'])
  assert.equal(Object.hasOwn(stored.bots[0], 'scope'), false, 'scope comes from the file location, not the stored row')
  assert.equal(Object.hasOwn(stored.bots[0], 'workspacePath'), false)

  const listed = api.listRoles().find(item => item.id === 'bot-alpha')
  assert.equal(listed.scope, 'project')
  assert.equal(listed.workspaceTitle, 'Alpha')
  assert.equal(listed.prompt, '旧摘要\n旧正文')
  assert.equal(findRole(api, 'bot-alpha').scope, 'project')

  await api.emit({
    source: 'workbench', type: 'issue.created', partition: 'issue:i-alpha', subject: { kind: 'issue', id: 'i-alpha' },
    payload: { issueId: 'i-alpha', title: 't', body: '', by: 'human', bySessionId: 'human', cwd: alpha },
  })
  await api.emit({
    source: 'workbench', type: 'issue.assigned', partition: 'issue:i-alpha', subject: { kind: 'issue', id: 'i-alpha' },
    payload: { issueId: 'i-alpha', assignee: 'bot-alpha', by: 'human', bySessionId: 'human' },
  })
  assert.equal(api.getIssue('i-alpha').assignee, 'bot-alpha', 'a project bot is assignable by id')

  api.saveRole({ ...listed, prompt: '新摘要\n新正文', scope: 'project', workspace: 'ws-alpha' })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).bots.length, 1, 'editing replaces in place')
  assert.equal(findRole(api, 'bot-alpha').prompt, '新摘要\n新正文')

  assert.throws(
    () => api.saveRole({ ...role, id: 'bot-alpha', scope: 'project', workspace: 'ws-beta' }),
    /another project uses the id/,
    'the same id cannot exist in two projects',
  )
  assert.throws(
    () => api.saveRole({ ...role, id: 'steward', scope: 'project', workspace: 'ws-beta' }),
    /global bot already uses the id/,
  )
  assert.throws(
    () => api.saveRole({ ...role, id: 'bot-alpha', scope: 'global', workspace: '' }),
    /project bot already uses the id/,
    'a project bot id cannot be reused for a global bot',
  )
  assert.throws(
    () => api.saveRole({ ...role, id: 'bot-nope', scope: 'project', workspace: 'no-such-ws' }),
    /no such workspace/,
  )

  api.deleteRole('bot-alpha')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).bots, [])
  assert.equal(findRole(api, 'bot-alpha'), undefined)
})

test('a disabled bot leaves the roster, the bot list and assignment until re-enabled', async () => {
  const main = fakeAgent(MAIN)
  const { api, tools } = await boot({ agents: new Map([[MAIN, main]]) })
  const verifier = api.listRoles().find(item => item.id === 'verifier')
  api.saveRole({ ...verifier, disabled: true })
  assert.equal(findRole(api, 'verifier').disabled, true)

  const listed = await callTool(tools, 'baton_bot_list', {}, main)
  assert.equal(listed.bots.some(item => item.id === 'verifier'), false, 'disabled bots are hidden from baton_bot_list')
  assert.equal(listed.bots.some(item => item.id === 'steward'), true)
  assert.equal(botRosterText(api.listRoles(), 'steward').includes('verifier'), false, 'the prompt roster hides disabled bots too')
  assert.equal(botRosterText(api.listRoles(), 'steward').includes('pm'), true)

  await assert.rejects(
    callTool(tools, 'baton_issue_create', { title: 'x', assignee: 'verifier' }, main),
    /bot is disabled: verifier/,
  )
  const issue = await callTool(tools, 'baton_issue_create', { title: '不指派', autoAssign: false }, main)
  await assert.rejects(
    callTool(tools, 'baton_issue_assign', { issueId: issue.issueId, assignee: 'verifier' }, main),
    /bot is disabled: verifier/,
  )

  api.saveRole({ ...findRole(api, 'verifier'), disabled: false })
  assert.equal(findRole(api, 'verifier').disabled, false)
  assert.equal((await callTool(tools, 'baton_bot_list', {}, main)).bots.some(item => item.id === 'verifier'), true)
})

test('a fresh install seeds a six-bot development squad as global bots', async () => {
  const { api } = await boot({ agents: new Map([[MAIN, fakeAgent(MAIN)]]) })
  const roles = api.listRoles()
  assert.deepEqual(roles.map(item => item.name), ['大总管', '产品经理', '架构师', '开发工程师', '测试工程师', '审查员'])
  assert.ok(roles.every(item => item.scope === 'global' && item.disabled === false))
  assert.ok(roles.every(item => item.prompt.split('\n')[0].trim() === roleSummary(item) && roleSummary(item) !== ''))
  assert.ok(roles.every(item => item.prompt.includes('\n')), 'each seed has a summary line and instructions')
  assert.equal(new Set(roles.map(item => item.id)).size, roles.length)
})
