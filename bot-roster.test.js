import assert from 'node:assert/strict'
import { test, boot, callTool, fakeAgent, MAIN } from './plugin-fixture.js'
import { DESCRIPTION_MAX, botRosterText, normalizeDescription, roleSummary } from './roles.js'

test('the roster lists the other bots by id with a one-line capacity summary', () => {
  const roles = [
    { id: 'writer', name: 'Writer', description: '  写文档与 README  ', prompt: 'x' },
    { id: 'coder', name: 'Coder', prompt: '第一行：写代码与测试\n第二行细节不该进名册' },
    { id: 'me', name: 'Me', description: '自己' },
  ]
  const text = botRosterText(roles, 'me')
  assert.match(text, /工作台里的其他机器人/)
  assert.match(text, /- coder（Coder）：第一行：写代码与测试/)
  assert.doesNotMatch(text, /第二行细节不该进名册/)
  assert.match(text, /- writer（Writer）：写文档与 README/)
  assert.ok(text.indexOf('- coder') < text.indexOf('- writer'), 'sorted by id for a stable prompt signature')
  assert.doesNotMatch(text, /- me（Me）/, 'a bot is not listed in its own roster')
  assert.match(text, /baton_bot_list/)
  assert.match(text, /baton_issue_assign/)
  assert.match(text, /baton_task_dispatch/)
  assert.equal(botRosterText([{ id: 'me', name: 'Me' }], 'me'), '', 'a lone bot has an empty roster')
})

test('the capability summary falls back to the prompt first line and is clipped', () => {
  assert.equal(roleSummary({ description: ' 擅长审查 ', prompt: '提示词' }), '擅长审查')
  assert.equal(roleSummary({ description: '   ', prompt: '\n  第一行  \n第二行' }), '第一行')
  const long = roleSummary({ prompt: '长'.repeat(120) })
  assert.equal(long.length, 81, 'long first lines end with an ellipsis at 80 characters')
  assert.ok(long.endsWith('…'))
  assert.equal(normalizeDescription('a'.repeat(DESCRIPTION_MAX + 20)).length, DESCRIPTION_MAX)
  assert.equal(normalizeDescription(undefined), '')
})

test('baton_bot_save round-trips a trimmed, clipped description and bot_list returns it', async () => {
  const main = fakeAgent(MAIN)
  const { tools } = await boot({ agents: new Map([[MAIN, main]]) })
  const saved = await callTool(tools, 'baton_bot_save', {
    id: 'dev', name: 'Dev', prompt: '写代码', description: `  ${'长'.repeat(DESCRIPTION_MAX + 10)}  `, load: 2,
  }, main)
  assert.equal(saved.description.length, DESCRIPTION_MAX)
  const listed = await callTool(tools, 'baton_bot_list', {}, main)
  const dev = listed.bots.find(bot => bot.id === 'dev')
  assert.equal(dev.description, saved.description)
  // Older bots without the field normalize to an empty summary, never undefined.
  assert.equal(typeof listed.bots.find(bot => bot.id === 'steward').description, 'string')
})

test('baton_bot_list includes access whitelists, load and the live in-progress count', async () => {
  const main = fakeAgent(MAIN)
  const { tools, api } = await boot({ agents: new Map([[MAIN, main]]), config: { agentLoadDefault: 2 } })
  await callTool(tools, 'baton_bot_save', {
    id: 'dev', name: 'Dev', description: '写代码与测试', prompt: 'x',
    mcp: ['memory'], skills: ['tdd'], load: 2,
  }, main)
  const before = (await callTool(tools, 'baton_bot_list', {}, main)).bots.find(bot => bot.id === 'dev')
  assert.deepEqual(before.mcp, ['memory'])
  assert.deepEqual(before.skills, ['tdd'])
  assert.equal(before.load, 2)
  assert.equal(before.running, 0)

  // The fixture has no skills service, so a bot with a skills whitelist fails
  // closed before starting; give the issue to the unrestricted steward instead.
  const created = await callTool(tools, 'baton_issue_create', { title: 'one', assignee: 'steward' }, main)
  await api.pumpNow()
  const after = await callTool(tools, 'baton_bot_list', {}, main)
  assert.equal(api.getIssue(created.issueId)?.state, 'in_progress')
  assert.equal(after.bots.find(bot => bot.id === 'steward').running, 1, 'in_progress requirements assigned to the bot are counted')
  assert.equal(after.bots.find(bot => bot.id === 'dev').running, 0)
  // A bot whose limits are empty returns null = every server/skill, matching roles' storage shape.
  const steward = after.bots.find(bot => bot.id === 'steward')
  assert.equal(steward.mcp, null)
  assert.equal(steward.skills, null)
})
