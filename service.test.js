import assert from 'node:assert/strict'
import test from 'node:test'
import { issueView, loadWorkbenchService, wakeCounts } from './service.js'
import { normalizeSettings, projectFields, SETTINGS_KEYS } from './settings.js'
import { registerTools } from './tools.js'

/** Minimal store surface: `entries(table)` yields [key, row] pairs. */
function storeOf(tables) {
  return { entries: table => Object.entries(tables[table] ?? {}) }
}

function apiOf(tables) {
  return { getStore: () => storeOf(tables) }
}

test('wakeCounts counts only delivered decisions, keyed by the issue event', () => {
  const api = apiOf({
    log: {
      1: { event: { seq: 1, partition: 'issue:iss-a' } },
      2: { event: { seq: 2, partition: 'issue:iss-a' } },
      3: { event: { seq: 3, subject: { kind: 'issue', id: 'iss-b' } } },
      4: { event: { seq: 4, partition: 'task:t1' } },
    },
    decisions: {
      a: { decision: { seq: 1, mode: 'reuse', suppressed: false } },
      b: { decision: { seq: 2, mode: 'fresh', suppressed: null } },
      c: { decision: { seq: 3, mode: 'reuse', suppressed: true } },
      d: { decision: { seq: 4, mode: 'reuse', suppressed: false } },
      e: { decision: { seq: 1, mode: 'none', suppressed: false } },
    },
  })
  const counts = wakeCounts(api)
  assert.equal(counts.get('iss-a'), 2)
  assert.equal(counts.get('iss-b') ?? 0, 0)
})

test('wakeCounts tolerates a store without tables or rows', () => {
  assert.deepEqual([...wakeCounts({ getStore: () => undefined }).keys()], [])
  assert.deepEqual([...wakeCounts({ getStore: () => storeOf({}) }).keys()], [])
})

test('issue view preserves session origin and tolerates historical rows', () => {
  const issue = { id: 'i', labels: [], comments: [], tasks: [], sessionOrigin: 'user@host#dsh' }
  assert.equal(issueView(issue).sessionOrigin, 'user@host#dsh')
  delete issue.sessionOrigin
  assert.equal(issueView(issue).sessionOrigin, null)
})

test('bot RPC wrappers preserve the existing role registry and bindings', async t => {
  const calls = []
  const api = {
    listRoles: () => [{ id: 'old-id', name: 'Existing' }],
    saveRole: role => { calls.push(['save', role]); return role },
    deleteRole: id => { calls.push(['delete', id]); return true },
    bindRole: (sessionId, id) => { calls.push(['bind', sessionId, id]); return id },
    applyRolePolicy: sessionId => { calls.push(['apply', sessionId]); return true },
  }
  const Service = await loadWorkbenchService(api)
  if (!Service) return t.skip('optional Typert peer is absent')
  // Exercise methods without constructing a Cordis service or mutating the host.
  const service = Object.create(Service.prototype)
  assert.deepEqual(service.bots(), { items: [{ id: 'old-id', name: 'Existing' }], total: 1 })
  const saved = service.botSave('old-id', 'Bot', 'prompt', 'a, b', 'c', 'model', 4, '🤖')
  assert.deepEqual(saved, { bot: { id: 'old-id', name: 'Bot', avatar: '🤖', prompt: 'prompt', allow: ['a', 'b'], deny: ['c'], model: 'model', load: 4 } })
  assert.deepEqual(service.botBind('session', 'old-id'), { sessionId: 'session', botId: 'old-id', applied: true })
  assert.deepEqual(service.botDelete('old-id'), { removed: true })
  assert.deepEqual(calls.map(call => call[0]), ['save', 'bind', 'apply', 'delete'])
  assert.deepEqual(service.roles(), service.bots())
  assert.deepEqual(service.roleBind('session', 'old-id'), { sessionId: 'session', roleId: 'old-id', applied: true })
})

test('bot bind reports failed and unavailable policy application to the caller', async () => {
  const definitions = []
  let applied = 'failed'
  const api = {
    bindRole: () => {},
    applyRolePolicy: () => applied,
    roleOf: () => 'bot',
    pumpNow: async () => {},
  }
  registerTools({ tools: { register: definition => definitions.push(definition) } }, api)
  const bind = definitions.find(definition => definition.name === 'wb_bot_bind')
  assert.match(bind.description, /`failed`/)
  assert.match(bind.description, /`no-agent`/)
  assert.match(bind.description, /independently.*not guaranteed/)
  for (const status of ['failed', 'no-agent', 'applied']) {
    applied = status
    const result = await bind.execute({ sessionId: 'session', botId: 'bot' })
    assert.equal(result.applied, status)
    assert.deepEqual(JSON.parse(bind.output.render({}, result)[0].text), result)
  }
})

test('settings RPC forwards the client baseline revision', async t => {
  let received
  const Service = await loadWorkbenchService({
    settings: ({ workspace }) => ({ project: { workspace, revision: 'r1' } }),
    saveSettings: input => { received = input; return { project: { revision: 'r2' } } },
  })
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  assert.equal(service.settings('/project').project.revision, 'r1')
  assert.equal(service.saveSettings('project', '/project', '{}', 'r1').project.revision, 'r2')
  assert.deepEqual(received, { scope: 'project', workspace: '/project', values: '{}', revision: 'r1' })
})

test('development mode is a global boolean, never a project override', () => {
  assert.equal(SETTINGS_KEYS.includes('devMode'), true)
  assert.deepEqual(normalizeSettings({ devMode: 'true' }), { devMode: true })
  assert.deepEqual(normalizeSettings({ devMode: true }), { devMode: true })
  assert.deepEqual(normalizeSettings({ devMode: 'false' }), { devMode: false })
  assert.deepEqual(normalizeSettings({ devMode: 'yes' }), {}, 'anything but a boolean is dropped, not guessed')
  assert.equal(projectFields().includes('devMode'), false, 'a project file must not choose whether its instance restarts')
})
