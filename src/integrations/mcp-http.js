/**
 * Streamable HTTP MCP endpoint: `POST /mcp`.
 *
 * Stateless JSON-RPC on top of the plugin's existing web server: no SSE
 * stream, no session id, no extra process. Requests are authenticated with
 * `Authorization: Bearer <token>` where the token is `config.mcp.token`
 * (`env:NAME` resolves at setup time). The route is only registered when a
 * token resolves; without `webServer` the status is `unavailable`.
 *
 * Tool definitions are the same objects the DSH tool registry receives, so
 * the schema, validation-free executor and output renderer have one source.
 * MCP calls run as an external actor (`external.actorId === 'mcp'`): they are
 * attributed as an agent write, never as a human or a DSH session.
 *
 * @module dsh-baton-loop/mcp-http
 */

import { timingSafeEqual } from 'node:crypto'
import { resolveSecret } from './ingress.js'
import { mcpToolName } from '../tools/tool-names.js'

export const MCP_PATH = '/mcp'
export const MAX_MCP_BODY_BYTES = 1024 * 1024
export const MCP_PROTOCOL_VERSION = '2025-06-18'
export const MCP_SERVER_NAME = 'baton-loop'
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05'])
const MCP_ACTOR_ID = 'mcp'
const INSTRUCTIONS = 'Baton Loop workbench tools. Calls are made as an external agent named "mcp": they are not a DSH session and are not treated as human. To attribute a new issue to a project, pass `workspace` on issue_create or configure the endpoint URL with ?cwd=/absolute/path. DSH agents are woken by the event bus (assignee, mainSessionId), not by this connection.'

/** A JSON-RPC error that should be returned to the caller. */
function rpcError(code, message) {
  return Object.assign(new Error(message), { rpcCode: code })
}

function headerOf(headers, name) {
  const value = headers?.[name]
  return Array.isArray(value) ? value[0] : value
}

/** Constant-time Bearer token comparison. Does not throw on malformed input. */
export function bearerMatches(header, secret) {
  const raw = Array.isArray(header) ? header[0] : header
  if (typeof raw !== 'string' || typeof secret !== 'string' || secret === '') return false
  const match = /^Bearer[ \t]+(.+)$/i.exec(raw.trim())
  if (match === null) return false
  const given = Buffer.from(match[1].trim(), 'utf8')
  const expected = Buffer.from(secret, 'utf8')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Echo a supported requested version, otherwise answer with the newest we speak. */
export function negotiateProtocol(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION
}

function typeMatches(type, value) {
  switch (type) {
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'array': return Array.isArray(value)
    case 'string': return typeof value === 'string'
    case 'integer': return Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'null': return value === null
    default: return true
  }
}

/**
 * Check a value against the JSON-Schema subset the tool parameters use
 * (type / required / properties / additionalProperties / items / enum).
 * The DSH tool registry validates arguments before execute; this keeps the
 * MCP path equally strict without a dependency.
 * @returns list of readable violations; empty means valid.
 */
export function schemaErrors(schema, value, path = 'arguments', output = []) {
  if (schema === null || typeof schema !== 'object') return output
  if (typeof schema.type === 'string' && !typeMatches(schema.type, value)) {
    output.push(`${path} must be ${schema.type}`)
    return output
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    output.push(`${path} must be one of ${schema.enum.map(item => JSON.stringify(item)).join(', ')}`)
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const field of Array.isArray(schema.required) ? schema.required : []) {
      if (value[field] === undefined) output.push(`${path}.${field} is required`)
    }
    const properties = schema.properties !== null && typeof schema.properties === 'object' ? schema.properties : {}
    for (const [field, child] of Object.entries(properties)) {
      if (value[field] !== undefined) schemaErrors(child, value[field], `${path}.${field}`, output)
    }
    for (const [field, childValue] of Object.entries(value)) {
      if (Object.hasOwn(properties, field)) continue
      if (schema.additionalProperties === false) output.push(`${path}.${field} is not allowed`)
      else if (schema.additionalProperties !== null && typeof schema.additionalProperties === 'object') {
        schemaErrors(schema.additionalProperties, childValue, `${path}.${field}`, output)
      }
    }
  }
  if (Array.isArray(value) && schema.items !== null && typeof schema.items === 'object') {
    value.forEach((item, index) => schemaErrors(schema.items, item, `${path}[${index}]`, output))
  }
  return output
}

/**
 * Build the `/mcp` handler around the shared ToolDefinitions.
 * @param {object} deps
 * @param {object} deps.http host HTTP port (`available()`, `register(route)`).
 * @param {object} deps.runtime plugin runtime (`status`).
 * @param {object} deps.config normalized plugin config.
 * @param {(message: string) => void} [deps.trace] debug trace sink.
 * @param {object[]} deps.definitions ToolDefinition array from `buildTools`.
 * @param {string} [deps.version] package version for `serverInfo`.
 */
export function createMcpHttp({ http, runtime, config, trace = () => {}, definitions, version = '0.0.0' }) {
  const secret = resolveSecret(config.mcp?.token)
  const tools = new Map()
  for (const definition of definitions) {
    const name = mcpToolName(definition.name)
    if (tools.has(name)) throw new Error(`duplicate MCP tool name: ${name}`)
    tools.set(name, definition)
  }
  const toolList = definitions.map(definition => ({
    name: mcpToolName(definition.name),
    description: definition.description,
    inputSchema: definition.parameters,
  }))

  function sendJson(response, status, value, headers = {}) {
    if (response.headersSent) { response.end(); return }
    const text = JSON.stringify(value)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(text)),
      ...headers,
    })
    response.end(text)
  }

  function sendEmpty(response, status, headers = {}) {
    if (response.headersSent) { response.end(); return }
    response.writeHead(status, headers)
    response.end()
  }

  function originAllowed(request) {
    const origin = headerOf(request.headers, 'origin')
    if (origin === undefined) return true
    const host = headerOf(request.headers, 'host')
    if (typeof host !== 'string' || host === '') return false
    return origin === `http://${host}` || origin === `https://${host}`
  }

  function requestCwd(request) {
    try {
      const url = new URL(request.url ?? MCP_PATH, 'http://localhost')
      const value = url.searchParams.get('cwd')
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    } catch { /* malformed URL: fall through to the configured default */ }
    return config.mcp?.cwd ?? config.cwd
  }

  async function readBody(request) {
    const declared = Number(headerOf(request.headers, 'content-length'))
    if (Number.isFinite(declared) && declared > MAX_MCP_BODY_BYTES) return { tooLarge: true }
    const chunks = []
    let bytes = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bytes += buffer.length
      if (bytes > MAX_MCP_BODY_BYTES) return { tooLarge: true }
      chunks.push(buffer)
    }
    return { text: Buffer.concat(chunks).toString('utf8') }
  }

  async function callTool(params, request) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) throw rpcError(-32602, 'params must be an object')
    const name = params.name
    if (typeof name !== 'string' || name === '') throw rpcError(-32602, 'params.name must be a non-empty string')
    const definition = tools.get(name)
    if (definition === undefined) throw rpcError(-32602, `unknown tool: ${name}`)
    const args = params.arguments ?? {}
    if (args === null || typeof args !== 'object' || Array.isArray(args)) throw rpcError(-32602, 'params.arguments must be an object')
    const errors = schemaErrors(definition.parameters, args)
    if (errors.length > 0) throw rpcError(-32602, `invalid arguments: ${errors.join('; ')}`)
    const exec = { external: { actorId: MCP_ACTOR_ID, cwd: requestCwd(request) } }
    let value
    try {
      value = await definition.execute(args, exec)
    } catch (error) {
      return { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true }
    }
    try {
      const content = typeof definition.output?.render === 'function'
        ? definition.output.render(args, value)
        : [{ type: 'text', text: JSON.stringify(value ?? null) }]
      return { content, isError: false }
    } catch (error) {
      return { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true }
    }
  }

  async function initialize(params) {
    const requested = params !== null && typeof params === 'object' ? params.protocolVersion : undefined
    return {
      protocolVersion: negotiateProtocol(requested),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: MCP_SERVER_NAME, version: typeof version === 'string' && version !== '' ? version : '0.0.0' },
      instructions: INSTRUCTIONS,
    }
  }

  async function dispatch(method, params, request) {
    switch (method) {
      case 'initialize': return initialize(params)
      case 'ping': return {}
      case 'tools/list': return { tools: toolList }
      case 'tools/call': return callTool(params, request)
      default: throw rpcError(-32601, `method not found: ${method}`)
    }
  }

  async function handlePost(request, response) {
    const body = await readBody(request)
    if (body.tooLarge) {
      sendJson(response, 413, { error: `request body exceeds ${MAX_MCP_BODY_BYTES} bytes` })
      return
    }
    let message
    try {
      message = JSON.parse(body.text)
    } catch {
      sendJson(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
      return
    }
    if (Array.isArray(message)) {
      sendJson(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch requests are not supported' } })
      return
    }
    if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      sendJson(response, 400, { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'invalid request' } })
      return
    }
    // Notifications (no id) get no JSON-RPC response.
    if (!Object.hasOwn(message, 'id') || message.id === undefined) {
      sendEmpty(response, 202)
      return
    }
    try {
      const result = await dispatch(message.method, message.params ?? {}, request)
      sendJson(response, 200, { jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      const code = Number.isInteger(error?.rpcCode) ? error.rpcCode : -32603
      if (code === -32603) {
        runtime.status.lastMcpError = String(error?.message ?? error)
        trace(`mcp: error ${runtime.status.lastMcpError}`)
      }
      sendJson(response, 200, { jsonrpc: '2.0', id: message.id, error: { code, message: String(error?.message ?? error) } })
    }
  }

  /** Owns the whole lifecycle of one HTTP request (never lets a rejection escape). */
  async function handleRequest(request, response) {
    try {
      const method = String(request.method ?? 'GET').toUpperCase()
      if (method !== 'POST') {
        sendJson(response, 405, { error: 'method not allowed; POST /mcp only' }, { allow: 'POST' })
        return
      }
      if (!originAllowed(request)) {
        sendJson(response, 403, { error: 'origin not allowed' })
        return
      }
      if (typeof secret !== 'string' || secret === '' || !bearerMatches(headerOf(request.headers, 'authorization'), secret)) {
        sendJson(response, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
        return
      }
      await handlePost(request, response)
    } catch (error) {
      runtime.status.lastMcpError = String(error?.message ?? error)
      trace(`mcp: request failed ${runtime.status.lastMcpError}`)
      try {
        if (!response.headersSent) sendJson(response, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'internal error' } })
        else response.end()
      } catch { /* the connection is already gone */ }
    }
  }

  /** Register `POST /mcp` when a token resolves and this host has a web server. */
  function setupMcp() {
    if (typeof secret !== 'string' || secret === '') {
      runtime.status.mcp = 'not-configured'
      return
    }
    if (http === undefined || (typeof http.available === 'function' && !http.available())) {
      runtime.status.mcp = 'unavailable'
      return
    }
    const registered = http.register({
      kind: 'exact',
      path: MCP_PATH,
      auth: 'anonymous',
      handler: (request, response) => { void handleRequest(request, response) },
    })
    runtime.status.mcp = registered === false ? 'unavailable' : 'ready'
  }

  return { setupMcp, handleRequest, toolCount: tools.size }
}
