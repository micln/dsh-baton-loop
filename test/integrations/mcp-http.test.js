import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  bearerMatches,
  createMcpHttp,
  MAX_MCP_BODY_BYTES,
  MCP_PATH,
  MCP_PROTOCOL_VERSION,
  negotiateProtocol,
  schemaErrors,
} from '../../src/integrations/mcp-http.js'

const TOKEN = 'test-token'
const HOST = '127.0.0.1:61995'
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }
const INITIALIZED = { jsonrpc: '2.0', method: 'notifications/initialized' }

const ECHO = {
  name: 'baton_echo',
  description: 'Echo arguments and the calling actor',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      text: { type: 'string' },
      count: { type: 'integer' },
      mode: { type: 'string', enum: ['a', 'b'] },
      nested: { type: 'object', additionalProperties: false, properties: { flag: { type: 'boolean' } } },
    },
    required: ['text'],
  },
  output: { render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
  execute: async (args, exec) => ({ args, actor: exec.external }),
}
const FAIL = {
  name: 'baton_fail',
  description: 'Always throws',
  parameters: { type: 'object', additionalProperties: false, properties: {} },
  output: { render: (_args, value) => [{ type: 'text', text: String(value) }] },
  execute: async () => { throw new Error('boom') },
}

function harness(options = {}) {
  const routes = new Map()
  const webServer = {
    register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
  }
  const runtime = { status: {} }
  const http = {
    available: () => options.noWebServer !== true,
    register(route) {
      if (options.noWebServer === true) return false
      routes.set(route.path, route)
      return true
    },
  }
  const config = {
    cwd: options.cwd ?? '/default-cwd',
    mcp: { token: options.token === null ? undefined : TOKEN, cwd: options.mcpCwd },
  }
  const definitions = options.definitions ?? [ECHO, FAIL]
  const mcp = createMcpHttp({ http, runtime, config, definitions, version: '9.9.9' })
  mcp.setupMcp()
  return { mcp, runtime, routes, config }
}

function requestOf({ body = INIT, method = 'POST', headers = {}, url = MCP_PATH } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const request = Readable.from(text === '' ? [] : [Buffer.from(text)])
  request.method = method
  request.url = url
  request.headers = { host: HOST, 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers }
  return request
}

/** Send one request through the HTTP handler and resolve its response. */
function send(mcp, options) {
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
    void mcp.handleRequest(requestOf(options), response)
  })
}

const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
const call = (id, name, args) => rpc(id, 'tools/call', { name, arguments: args })

test('bearerMatches accepts the exact token only', () => {
  assert.equal(bearerMatches(`Bearer ${TOKEN}`, TOKEN), true)
  assert.equal(bearerMatches(`bearer ${TOKEN}`, TOKEN), true)
  assert.equal(bearerMatches(`Bearer ${TOKEN} extra`, TOKEN), false)
  assert.equal(bearerMatches(`Bearer wrong`, TOKEN), false)
  assert.equal(bearerMatches('Basic abc', TOKEN), false)
  assert.equal(bearerMatches(undefined, TOKEN), false)
  assert.equal(bearerMatches(`Bearer ${TOKEN}`, ''), false)
})

test('setup registers POST /mcp anonymously only when the token resolves', () => {
  const ready = harness()
  assert.equal(ready.runtime.status.mcp, 'ready')
  assert.equal(ready.routes.get(MCP_PATH).auth, 'anonymous')
  assert.equal(ready.routes.get(MCP_PATH).kind, 'exact')

  const missing = harness({ token: null })
  assert.equal(missing.runtime.status.mcp, 'not-configured')
  assert.equal(missing.routes.has(MCP_PATH), false)

  const headless = harness({ noWebServer: true })
  assert.equal(headless.runtime.status.mcp, 'unavailable')
})

test('a missing or wrong bearer token is a 401 with a Bearer challenge', async () => {
  const { mcp } = harness()
  const missing = await send(mcp, { headers: { authorization: undefined } })
  assert.equal(missing.status, 401)
  assert.equal(missing.headers['www-authenticate'], 'Bearer')
  const wrong = await send(mcp, { headers: { authorization: 'Bearer nope' } })
  assert.equal(wrong.status, 401)
})

test('a foreign Origin is refused; the endpoint own origin is allowed', async () => {
  const { mcp } = harness()
  const bad = await send(mcp, { headers: { origin: 'https://evil.example' } })
  assert.equal(bad.status, 403)
  const good = await send(mcp, { headers: { origin: `http://${HOST}` } })
  assert.equal(good.status, 200)
  assert.equal(good.json.result.protocolVersion, '2025-06-18')
})

test('GET and DELETE are 405: this server offers no SSE stream and no sessions', async () => {
  const { mcp } = harness()
  for (const method of ['GET', 'DELETE']) {
    const result = await send(mcp, { method, body: '' })
    assert.equal(result.status, 405)
    assert.equal(result.headers.allow, 'POST')
  }
})

test('initialize negotiates a supported version and describes the server', async () => {
  const { mcp } = harness()
  const old = await send(mcp, { body: rpc(1, 'initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'claude-code' } }) })
  assert.equal(old.status, 200)
  assert.equal(old.json.id, 1)
  assert.equal(old.json.result.protocolVersion, '2025-03-26')
  assert.deepEqual(old.json.result.capabilities, { tools: { listChanged: false } })
  assert.deepEqual(old.json.result.serverInfo, { name: 'baton-loop', version: '9.9.9' })
  assert.match(old.json.result.instructions, /external agent/)
  // Unsupported versions fall back to the newest we speak.
  assert.equal(negotiateProtocol('1999-01-01'), MCP_PROTOCOL_VERSION)
  assert.equal(negotiateProtocol(undefined), MCP_PROTOCOL_VERSION)
})

test('notifications get 202 with no body and ping answers an empty result', async () => {
  const { mcp } = harness()
  const notified = await send(mcp, { body: INITIALIZED })
  assert.equal(notified.status, 202)
  assert.equal(notified.text, '')
  const pong = await send(mcp, { body: rpc(7, 'ping') })
  assert.equal(pong.status, 200)
  assert.deepEqual(pong.json, { jsonrpc: '2.0', id: 7, result: {} })
})

test('tools/list strips the baton_ prefix and reuses the tool schema', async () => {
  const { mcp } = harness()
  const result = await send(mcp, { body: rpc(2, 'tools/list') })
  assert.equal(result.status, 200)
  assert.deepEqual(result.json.result.tools.map(tool => tool.name), ['echo', 'fail'])
  assert.equal(result.json.result.tools[0].description, ECHO.description)
  assert.deepEqual(result.json.result.tools[0].inputSchema, ECHO.parameters)
})

test('tools/call runs the shared executor as the external mcp actor', async () => {
  const { mcp } = harness({ cwd: '/boot-cwd' })
  const result = await send(mcp, {
    body: call(3, 'echo', { text: 'hi', count: 2 }),
    url: `${MCP_PATH}?cwd=${encodeURIComponent('/project/from query')}`,
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.result.isError, false)
  const value = JSON.parse(result.json.result.content[0].text)
  assert.deepEqual(value.args, { text: 'hi', count: 2 })
  assert.deepEqual(value.actor, { actorId: 'mcp', cwd: '/project/from query' })
})

test('cwd falls back from ?cwd= to mcp.cwd to the plugin cwd', async () => {
  const withConfigCwd = harness({ cwd: '/boot-cwd', mcpCwd: '/configured-cwd' })
  let result = await send(withConfigCwd.mcp, { body: call(4, 'echo', { text: 'x' }) })
  assert.equal(JSON.parse(result.json.result.content[0].text).actor.cwd, '/configured-cwd')
  const noConfigCwd = harness({ cwd: '/boot-cwd' })
  result = await send(noConfigCwd.mcp, { body: call(4, 'echo', { text: 'x' }) })
  assert.equal(JSON.parse(result.json.result.content[0].text).actor.cwd, '/boot-cwd')
})

test('an executor error comes back as isError with the message', async () => {
  const { mcp } = harness()
  const result = await send(mcp, { body: call(5, 'fail', {}) })
  assert.equal(result.status, 200)
  assert.equal(result.json.result.isError, true)
  assert.match(result.json.result.content[0].text, /boom/)
})

test('unknown tools, unknown methods and invalid arguments are JSON-RPC errors', async () => {
  const { mcp } = harness()
  const unknown = await send(mcp, { body: call(6, 'nope', {}) })
  assert.equal(unknown.status, 200)
  assert.equal(unknown.json.error.code, -32602)
  const method = await send(mcp, { body: rpc(7, 'resources/list') })
  assert.equal(method.json.error.code, -32601)
  assert.equal(method.json.id, 7)
  const missing = await send(mcp, { body: call(8, 'echo', {}) })
  assert.equal(missing.json.error.code, -32602)
  assert.match(missing.json.error.message, /arguments\.text is required/)
})

test('argument validation enforces types, enums, nested objects and extra fields', () => {
  assert.deepEqual(schemaErrors(ECHO.parameters, { text: 'x' }), [])
  assert.match(schemaErrors(ECHO.parameters, { text: 5 }).join(';'), /arguments\.text must be string/)
  assert.match(schemaErrors(ECHO.parameters, { text: 'x', count: 1.5 }).join(';'), /arguments\.count must be integer/)
  assert.match(schemaErrors(ECHO.parameters, { text: 'x', mode: 'c' }).join(';'), /must be one of/)
  assert.match(schemaErrors(ECHO.parameters, { text: 'x', extra: 1 }).join(';'), /arguments\.extra is not allowed/)
  assert.match(schemaErrors(ECHO.parameters, { text: 'x', nested: { flag: 'yes' } }).join(';'), /arguments\.nested\.flag must be boolean/)
  const invalid = harness()
  return send(invalid.mcp, { body: call(9, 'echo', { text: 'x', count: 'two' }) }).then(result => {
    assert.equal(result.json.error.code, -32602)
  })
})

test('malformed JSON is a 400 parse error; a bad envelope is a 400 invalid request', async () => {
  const { mcp } = harness()
  const parse = await send(mcp, { body: '{nope' })
  assert.equal(parse.status, 400)
  assert.equal(parse.json.error.code, -32700)
  const envelope = await send(mcp, { body: { jsonrpc: '1.0', id: 1, method: 'ping' } })
  assert.equal(envelope.status, 400)
  assert.equal(envelope.json.error.code, -32600)
  const batch = await send(mcp, { body: [INIT] })
  assert.equal(batch.status, 400)
  assert.equal(batch.json.error.code, -32600)
})

test('the body cap is 1 MiB and refuses both declared and streamed oversize', async () => {
  const { mcp } = harness()
  const huge = 'x'.repeat(MAX_MCP_BODY_BYTES + 1)
  const declared = await send(mcp, { body: huge, headers: { 'content-length': String(MAX_MCP_BODY_BYTES + 1) } })
  assert.equal(declared.status, 413)
  assert.match(declared.json.error, /exceeds 1048576 bytes/)
  const streamed = await send(mcp, { body: huge })
  assert.equal(streamed.status, 413)
})

test('duplicate MCP-facing tool names are rejected at construction', () => {
  assert.throws(() => harness({ definitions: [ECHO, { ...FAIL, name: 'echo' }] }), /duplicate MCP tool name: echo/)
})
