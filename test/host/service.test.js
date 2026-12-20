import assert from 'node:assert/strict'
import test from 'node:test'
import { issueView, loadWorkbenchService, parseCriteriaJson, wakeCounts } from '../../src/host/service.js'
import { normalizeSettings, projectFields, SETTINGS_KEYS } from '../../src/storage/settings.js'
import { registerTools } from '../../src/tools/tools.js'
import { WORKBENCH_SPEC } from '../../src/host/wire.js'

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
      a: { decision: { seq: 1, mode: 'reuse' } },
      b: { decision: { seq: 2, mode: 'fresh', suppressed: undefined } },
      c: { decision: { seq: 3, mode: 'reuse', suppressed: 'quiet_hours' } },
      d: { decision: { seq: 4, mode: 'reuse' } },
      e: { decision: { seq: 1, mode: 'none' } },
    },
  })
  const counts = wakeCounts(api)
  assert.equal(counts.get('iss-a'), 2)
  assert.equal(counts.get('iss-b') ?? 0, 0)
})

test('wakeCounts skips gates recorded with their real string suppression', () => {
  const api = apiOf({
    log: {
      1: { event: { seq: 1, partition: 'issue:iss-a' } },
      2: { event: { seq: 2, partition: 'issue:iss-a' } },
      3: { event: { seq: 3, partition: 'issue:iss-a' } },
      4: { event: { seq: 4, partition: 'issue:iss-a' } },
    },
    decisions: {
      delivered: { decision: { seq: 1, mode: 'reuse' } },
      budget: { decision: { seq: 2, mode: 'reuse', suppressed: 'budget' } },
      depth: { decision: { seq: 3, mode: 'reuse', suppressed: 'depth' } },
      concurrency: { decision: { seq: 4, mode: 'reuse', suppressed: 'concurrency' } },
    },
  })
  const counts = wakeCounts(api)
  assert.equal(counts.get('iss-a'), 1, 'a gate-suppressed wake was never delivered')
})

test('wakeCounts tolerates a store without tables or rows', () => {
  assert.deepEqual([...wakeCounts({ getStore: () => undefined }).keys()], [])
  assert.deepEqual([...wakeCounts({ getStore: () => storeOf({}) }).keys()], [])
})

test('issue view preserves session origin and tolerates historical rows', () => {
  const issue = { id: 'i', labels: [], comments: [], tasks: [], sessionOrigin: 'user@host#dsh' }
  assert.equal(issueView(issue).sessionOrigin, 'user@host#dsh')
  assert.equal(issueView(issue).start, null)
  assert.equal(issueView(issue).acceptedNote, null)
  delete issue.sessionOrigin
  assert.equal(issueView(issue).sessionOrigin, null)
})

test('issue view keeps the failed-start retry state and the acceptance note', () => {
  const start = { attempts: 2, error: 'Unknown agent preset: dev', at: 100, nextStartAt: 200, gaveUp: false }
  const issue = { id: 'i', labels: [], comments: [], tasks: [], start, acceptedNote: 'looks good' }
  const view = issueView(issue)
  assert.deepEqual(view.start, start)
  assert.equal(view.acceptedNote, 'looks good')
  const listed = issueView({ ...issue, start: undefined, acceptedNote: undefined })
  assert.equal(listed.start, null)
  assert.equal(listed.acceptedNote, null)
})

test('listIssues keeps the start state the panel uses for retry wording', async t => {
  const start = { attempts: 2, error: 'Unknown agent preset: dev', at: 100, nextStartAt: 200, gaveUp: false }
  const Service = await loadWorkbenchService({
    humanActor: 'human',
    getStore: () => storeOf({}),
    listIssues: () => [{ id: 'iss-1', labels: [], comments: [], tasks: [], start }],
  })
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  const result = service.listIssues(10)
  assert.deepEqual(result.items[0].start, start)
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
  assert.deepEqual(saved, { bot: { id: 'old-id', name: 'Bot', avatar: '🤖', prompt: 'prompt', allow: ['a', 'b'], deny: ['c'], model: 'model', load: 4, mcp: null, skills: null, disabled: false, scope: 'global', workspace: '' } })
  assert.deepEqual(service.botBind('session', 'old-id'), { sessionId: 'session', botId: 'old-id', applied: true })
  assert.deepEqual(service.botDelete('old-id'), { removed: true })
  assert.deepEqual(calls.map(call => call[0]), ['save', 'bind', 'apply', 'delete'])
  assert.deepEqual(service.roles(), service.bots())
  assert.deepEqual(service.roleBind('session', 'old-id'), { sessionId: 'session', roleId: 'old-id', applied: true })
})

test('roleSave with a blank load delegates the default to saveRole', async t => {
  const calls = []
  const api = {
    listRoles: () => [],
    saveRole: role => { calls.push(role); return { ...role, load: role.load ?? 5 } },
  }
  const Service = await loadWorkbenchService(api)
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  const saved = service.roleSave('bot-blank', 'Bot', 'prompt', '', '', '', 0, '', '', '')
  assert.equal(calls[0].load, undefined, 'blank is not frozen to a magic number')
  assert.equal(saved.role.load, 5)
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
  registerTools({ register: definition => definitions.push(definition) }, api)
  const bind = definitions.find(definition => definition.name === 'baton_bot_bind')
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

test('closeIssue answers only after the close has been written', async t => {
  let written = false
  const calls = []
  const Service = await loadWorkbenchService({
    humanActor: 'human',
    async closeIssue(issueId, note, by) {
      calls.push(['close', issueId, note, by])
      await new Promise(resolve => setTimeout(resolve, 5))
      written = true
      return { id: issueId, state: 'closed', labels: [], comments: [], tasks: [] }
    },
  })
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  const result = await service.closeIssue('iss-1', undefined)
  // The gateway serializes the reply the moment the handler returns, so a
  // promise nested in the result is flattened to `{}` and the panel refreshes
  // before `.baton/issues/<id>.json` holds the close: the row and the chip stay.
  assert.equal(written, true, 'the reply must not precede the write it reports')
  assert.deepEqual(JSON.parse(JSON.stringify(result)).issue.state, 'closed')
  assert.deepEqual(calls, [['close', 'iss-1', '', 'human']])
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

test('the events RPC forwards the page size, the project and the cursor', async t => {
  const calls = []
  const Service = await loadWorkbenchService({
    listEvents: input => {
      calls.push(input)
      return { items: [], total: 0, hasMore: false, projects: [] }
    },
  })
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  assert.deepEqual(service.listEvents(50, 'ws-a', 120), { items: [], total: 0, hasMore: false, projects: [] })
  service.listEvents(0, '', 0)
  service.listEvents(undefined, undefined, Number.NaN)
  assert.deepEqual(calls, [
    { limit: 50, workspace: 'ws-a', before: 120 },
    // An empty project means "every project"; the gateway still needs a value.
    { limit: 0, workspace: undefined, before: 0 },
    { limit: undefined, workspace: undefined, before: 0 },
  ])
})

test('the board row carries criteria but not evidence, the detail row carries both', () => {
  const issue = {
    id: 'i', labels: [], comments: [], tasks: [],
    criteria: [{ id: 'crit-1', text: 'suite passes', command: 'npm test' }],
    evidence: [{ criterionId: 'crit-1', command: 'npm test', exitCode: 0 }],
  }
  const row = issueView(issue)
  assert.equal(row.criteria.length, 1)
  assert.equal(row.evidence, undefined, 'a long evidence list must not bloat every board refresh')
  const detail = issueView(issue, undefined, true)
  assert.equal(detail.evidence.length, 1)
  assert.equal(detail.evidence[0].exitCode, 0)
  assert.equal(issueView(issue).submittedBy, null)
})

test('the criteria argument decodes a JSON array and refuses anything else', () => {
  assert.equal(parseCriteriaJson(''), undefined)
  assert.equal(parseCriteriaJson(undefined), undefined)
  assert.deepEqual(parseCriteriaJson([{ text: 'x' }]), [{ text: 'x' }])
  assert.deepEqual(parseCriteriaJson('[{"text":"x"}]'), [{ text: 'x' }])
  assert.throws(() => parseCriteriaJson('{'), /criteria must be a JSON array/)
  assert.throws(() => parseCriteriaJson('{"text":"x"}'), /criteria must be a JSON array/)
})

test('bot RPC carries JSON mcp/skills selections and rejects malformed ones', async t => {
  const calls = []
  const api = {
    saveRole: role => { calls.push(role); return role },
    tools: () => ['bash'],
    mcpServers: () => ['codegraph'],
    skills: async () => [{ name: 'alpha', description: 'a skill' }],
  }
  const Service = await loadWorkbenchService(api)
  if (!Service) return t.skip('optional Typert peer is absent')
  const service = Object.create(Service.prototype)
  assert.deepEqual(await service.tools(), { items: ['bash'] })
  assert.deepEqual(await service.mcpServers(), { items: ['codegraph'] })
  assert.deepEqual(await service.skills(), { items: [{ name: 'alpha', description: 'a skill' }] })

  const saved = service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', JSON.stringify(['codegraph']), JSON.stringify(['alpha']))
  assert.deepEqual(saved.role.mcp, ['codegraph'])
  assert.deepEqual(saved.role.skills, ['alpha'])
  const all = service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', '', '')
  assert.equal(all.role.mcp, null)
  assert.equal(all.role.skills, null)

  for (const bad of ['not-json', '{}', '[1]']) {
    assert.throws(() => service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', bad, ''), /JSON array of names/)
    assert.throws(() => service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', '', bad), /JSON array of names/)
  }
  assert.equal(calls.length, 2, 'malformed selections never reach saveRole')
  // The 2026-12-19 arguments: disabled, scope, workspace. A caller that still
  // passes only ten arguments gets a global, enabled bot.
  const scoped = service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', '', '', true, 'project', 'ws-a')
  assert.deepEqual({ disabled: scoped.role.disabled, scope: scoped.role.scope, workspace: scoped.role.workspace }, { disabled: true, scope: 'project', workspace: 'ws-a' })
  const legacy = service.roleSave('bot', 'Bot', 'prompt', '', '', '', 1, '', '', '')
  assert.deepEqual({ disabled: legacy.role.disabled, scope: legacy.role.scope, workspace: legacy.role.workspace }, { disabled: false, scope: 'global', workspace: '' })
  assert.equal(calls.length, 4)
})


test('every wire method exists on the Service prototype with the declared arity', async t => {
  const Service = await loadWorkbenchService({})
  if (!Service) return t.skip('optional Typert peer is absent')
  const spec = new Map(WORKBENCH_SPEC.map(descriptor => [descriptor.method, descriptor]))
  const methods = Object.getOwnPropertyNames(Service.prototype).filter(name => name !== 'constructor')
  assert.deepEqual(methods.sort(), [...spec.keys()].sort())
  for (const [name, descriptor] of spec) {
    const fn = Service.prototype[name]
    assert.equal(typeof fn, 'function', `${name} is implemented`)
    assert.equal(fn.length, descriptor.params.length, `${name} takes ${descriptor.params.length} positional args`)
  }
})
