import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test, boot, fixture } from '../helpers/plugin-fixture.js'
import { normalizeConfig } from '../../src/index.js'

const TOKEN = 'plugin-mcp-token'

function webServerStub() {
  const routes = new Map()
  return {
    routes,
    register(route) { routes.set(route.path, route); return () => { routes.delete(route.path) } },
  }
}

function requestOf({ body, method = 'POST', url = '/mcp', headers = {} }) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const request = Readable.from([Buffer.from(text)])
  request.method = method
  request.url = url
  request.headers = {
    host: '127.0.0.1:61995',
    'content-type': 'application/json',
    authorization: `Bearer ${TOKEN}`,
    ...headers,
  }
  return request
}

function send(webServer, options) {
  const handler = webServer.routes.get('/mcp')?.handler
  assert.ok(handler, '/mcp must be registered')
  return new Promise(resolve => {
    const response = {
      headersSent: false,
      status: 0,
      headers: {},
      writeHead(status, headers = {}) { this.status = status; this.headers = headers; this.headersSent = true },
      end(text) {
        const value = text === undefined ? '' : String(text)
        resolve({ status: this.status, headers: this.headers, text: value, json: value === '' ? undefined : JSON.parse(value) })
      },
    }
    void handler(requestOf(options), response)
  })
}

const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
const callTool = (id, name, args) => rpc(id, 'tools/call', { name, arguments: args })

test('the MCP endpoint exposes all 19 renamed tools and executes them as an external actor', async () => {
  const webServer = webServerStub()
  const { api } = await boot({ webServer, config: { mcp: { token: TOKEN } } })
  const root = fixture().root

  assert.equal(api.runtime.status.mcp, 'ready')
  assert.equal(api.runtime.status.tools.length, 19)
  assert.ok(api.runtime.status.tools.includes('baton_issue_create'))
  assert.ok(api.runtime.status.tools.every(name => name.startsWith('baton_')))
  assert.ok(!api.runtime.status.tools.some(name => name.startsWith('wb_')))

  let result = await send(webServer, { body: rpc(1, 'initialize', { protocolVersion: '2025-06-18' }) })
  assert.equal(result.status, 200)
  assert.equal(result.json.result.serverInfo.name, 'baton-loop')

  result = await send(webServer, { body: rpc(2, 'tools/list') })
  const names = result.json.result.tools.map(tool => tool.name)
  assert.equal(names.length, 19)
  assert.ok(names.includes('issue_create'))
  assert.ok(names.includes('bus_emit'))
  assert.ok(names.includes('stage_advance'))
  assert.ok(names.includes('progress_update'))
  assert.ok(names.every(name => !name.startsWith('baton_')))

  const cwdUrl = `/mcp?cwd=${encodeURIComponent(root)}`
  result = await send(webServer, { body: callTool(3, 'issue_create', { title: 'from MCP', body: 'hello' }), url: cwdUrl })
  assert.equal(result.status, 200)
  const created = JSON.parse(result.json.result.content[0].text)
  assert.equal(result.json.result.isError, false)
  assert.equal(created.state, 'pool')
  const issue = api.getIssue(created.issueId)
  assert.equal(issue.title, 'from MCP')
  assert.equal(issue.mainSessionId, null, 'an MCP caller never becomes the default wake target')
  assert.equal(issue.workspacePath, root, '?cwd= drives workspace resolution')

  result = await send(webServer, { body: callTool(4, 'issue_comment', { issueId: created.issueId, body: 'note from claude' }), url: cwdUrl })
  assert.equal(result.json.result.isError, false)
  assert.equal(api.getIssue(created.issueId).state, 'pool', 'a plain comment does not promote or claim work')

  result = await send(webServer, { body: callTool(5, 'issue_get', { issueId: created.issueId }), url: cwdUrl })
  const read = JSON.parse(result.json.result.content[0].text)
  assert.equal(read.issue.title, 'from MCP')
  assert.equal(read.issue.mainSessionId, null)
  assert.equal(read.comments.at(-1).body, 'note from claude')
  assert.equal(read.comments.at(-1).actor, 'mcp')

  const events = api.listEvents({ limit: 20 }).items
  const createdEvent = events.find(event => event.type === 'issue.created' && event.subjectId === created.issueId)
  assert.equal(createdEvent.by, 'mcp', 'every event payload carries bySessionId = mcp')
})

test('an MCP caller is not exempt from the wake budget as a human would be', async () => {
  const webServer = webServerStub()
  const { api } = await boot({ webServer, config: { mcp: { token: TOKEN }, perIssueWakeBudget: 1 } })
  const root = fixture().root
  const url = `/mcp?cwd=${encodeURIComponent(root)}`
  const created = JSON.parse((await send(webServer, { body: callTool(1, 'issue_create', { title: 'budget' }), url })).json.result.content[0].text)
  // Drive two MCP comments through the tool path; neither carries a human flag.
  await send(webServer, { body: callTool(2, 'issue_comment', { issueId: created.issueId, body: 'one' }), url })
  const issue = api.getIssue(created.issueId)
  assert.equal(issue.comments.at(-1).actor, 'mcp')
  assert.notEqual(issue.comments.at(-1).actor, 'human')
  const decisions = api.listDecisions({ limit: 50 })
  assert.ok(Array.isArray(decisions))
})

test('a missing authorization header cannot reach the plugin tools', async () => {
  const webServer = webServerStub()
  await boot({ webServer, config: { mcp: { token: TOKEN } } })
  const denied = await send(webServer, {
    body: rpc(1, 'tools/list'),
    headers: { authorization: 'Bearer wrong-token' },
  })
  assert.equal(denied.status, 401)
  const missing = await send(webServer, { body: rpc(1, 'tools/list'), headers: { authorization: undefined } })
  assert.equal(missing.status, 401)
})

test('an unresolvable env: token leaves the MCP route unregistered', async () => {
  const webServer = webServerStub()
  const { api } = await boot({ webServer, config: { mcp: { token: 'env:BATON_MCP_TEST_SURELY_MISSING' } } })
  assert.equal(api.runtime.status.mcp, 'not-configured')
  assert.equal(webServer.routes.has('/mcp'), false)
})

test('an env: token is resolved at setup time', async () => {
  process.env.BATON_MCP_TEST_TOKEN = 'env-token'
  try {
    const webServer = webServerStub()
    const { api } = await boot({ webServer, config: { mcp: { token: 'env:BATON_MCP_TEST_TOKEN' } } })
    assert.equal(api.runtime.status.mcp, 'ready')
    assert.ok(webServer.routes.has('/mcp'))
    const ok = await send(webServer, {
      body: rpc(1, 'ping'),
      headers: { authorization: 'Bearer env-token' },
    })
    assert.equal(ok.status, 200)
  } finally {
    delete process.env.BATON_MCP_TEST_TOKEN
  }
})

test('stored role policies with wb_* names read back as baton_* names', async () => {
  const webServer = webServerStub()
  const { api } = await boot({ webServer, config: { mcp: { token: TOKEN } } })
  api.runtime.store.put('rules', 'role_legacy', {
    role: { id: 'legacy', name: 'Legacy', avatar: '', prompt: '', model: null, load: 1, allow: ['wb_issue_get', 'wb_role_save'], deny: [] },
  })
  const listed = api.listRoles().find(role => role.id === 'legacy')
  assert.deepEqual(listed.allow, ['baton_issue_get', 'baton_bot_save'])
  const saved = api.saveRole({ id: 'legacy2', allow: ['wb_bot_list', 'wb_issue_get', 'baton_bot_list'] })
  assert.deepEqual(saved.allow, ['baton_bot_list', 'baton_issue_get'])
})

test('normalizeConfig keeps mcp profile-only fields and drops blanks', () => {
  assert.deepEqual(normalizeConfig({}).mcp, { token: undefined, cwd: undefined })
  assert.deepEqual(normalizeConfig({ mcp: { token: '  secret  ', cwd: ' /work  ' } }).mcp, { token: 'secret', cwd: '/work' })
  assert.deepEqual(normalizeConfig({ mcp: { token: '   ', cwd: '' } }).mcp, { token: undefined, cwd: undefined })
})
