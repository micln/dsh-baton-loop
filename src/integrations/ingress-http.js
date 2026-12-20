/**
 * HTTP ingress.
 *
 * Extracted from index.js. Ingress only normalizes a request into an event and
 * appends it — waking happens later, in dispatch. Outbound notices moved to
 * notify.js (a dispatch-side consumer).
 */
import { resolveSecret, signatureHeaderFor, signatureMatches } from './ingress.js'
import { githubPayload } from './ci-link.js'
import { mrGithubPayload } from './mr-link.js'
import { assertRawEventType } from '../domain/raw-events.js'

/** Hard cap on one ingress request body; anonymous routes must not buffer unbounded input. */
export const MAX_INGRESS_BODY_BYTES = 256 * 1024

/**
 * @param {object} deps
 * @param {object} deps.http the host's HTTP port (`register(route)` → boolean).
 * @param {object} deps.runtime plugin runtime (`status`).
 * @param {object} deps.config normalized plugin config (`ingress`).
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {(input: object) => Promise<{event: {id: string}, duplicate: boolean}>} deps.emit append one event.
 */
export function createIngressHttp({ http, runtime, config, trace, emit }) {
/** Register HTTP ingress routes when a web server exists. */
function setupIngress() {
  const sources = [
    ['github', config.ingress.github],
    ['generic', config.ingress.generic],
  ]
  const configured = sources.filter(([, settings]) => settings !== undefined)
  if (!http.available()) {
    runtime.status.ingress = { http: 'unavailable' }
    return
  }
  if (configured.length === 0) {
    runtime.status.ingress = { http: 'not-configured', routes: [] }
    return
  }
  const registered = []
  for (const [source, settings] of configured) {
    const path = settings.route ?? `/workbench/ingress/${source}`
    const ok = http.register({
      kind: 'exact',
      path,
      auth: 'anonymous',
      handler: (request, response) => { void handleIngress(source, settings, request, response) },
    })
    if (!ok) {
      runtime.status.ingress = { http: 'unavailable' }
      return
    }
    registered.push({ source, path })
  }
  runtime.status.ingress = { http: 'ready', routes: registered }
}

/** One ingress request: verify, normalize, append, answer. Never wakes. */
async function handleIngress(source, settings, request, response) {
  try {
    await ingest(source, settings, request, response)
  } catch (error) {
    // An unhandled rejection inside a route handler takes the host down: the
    // HTTP layer does not own one plugin's failure, so answer and stay up.
    runtime.status.lastIngressError = String(error?.message ?? error)
    trace(`ingress:error ${source}: ${runtime.status.lastIngressError}`)
    if (!response.headersSent) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'ingress failed' }))
    } else {
      response.end()
    }
  }
}

/** Body of {@link handleIngress}; split out so one try/catch covers it all. */
async function ingest(source, settings, request, response) {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > MAX_INGRESS_BODY_BYTES) {
    response.writeHead(413, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: `request body exceeds ${MAX_INGRESS_BODY_BYTES} bytes` }))
    return
  }
  const chunks = []
  let bytes = 0
  let tooLarge = false
  for await (const chunk of request) {
    if (tooLarge) continue
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    bytes += buffer.length
    if (bytes > MAX_INGRESS_BODY_BYTES) {
      tooLarge = true
      chunks.length = 0
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: `request body exceeds ${MAX_INGRESS_BODY_BYTES} bytes` }))
      continue
    }
    chunks.push(buffer)
  }
  if (tooLarge) return
  const body = Buffer.concat(chunks).toString('utf8')
  if (settings.secret !== undefined && !verifySignature(source, settings, body, request.headers)) {
    response.writeHead(401, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'bad signature' }))
    return
  }
  let parsed
  try {
    parsed = body.trim() === '' ? {} : JSON.parse(body)
  } catch {
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'body must be JSON' }))
    return
  }
  const headers = request.headers
  // Normalization only: CI/PR webhooks are slimmed to what ci-link.js reads and
  // MR comment/review webhooks to what mr-link.js reads (full GitHub bodies
  // exceed the bus's inline payload limit). Other bodies are stored as before;
  // linking to a requirement happens later, in dispatch.
  const slim = source === 'github' && parsed.type === undefined
    ? (githubPayload(headers['x-github-event'], parsed) ?? mrGithubPayload(headers['x-github-event'], parsed))
    : undefined
  try {
    const type = assertRawEventType(typeof parsed.type === 'string' ? parsed.type : 'external.received')
    const result = await emit({
      source,
      type,
      partition: typeof parsed.partition === 'string' ? parsed.partition : `external:${source}`,
      dedupeKey: parsed.dedupeKey ?? headers['x-github-delivery'] ?? headers['x-request-id'],
      subject: parsed.subject,
      payload: slim ?? parsed.payload ?? parsed,
    })
    response.writeHead(202, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ eventId: result.event.id, duplicate: result.duplicate }))
  } catch (error) {
    response.writeHead(400, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: String(error?.message ?? error) }))
  }
}

/** HMAC-SHA256 of the raw body, hex, compared in constant time. */
/** Verify one delivery against its source's signature header. */
function verifySignature(source, settings, body, headers) {
  const name = settings.header ?? signatureHeaderFor(source)
  // `env:NAME` is resolved here: the host passes plugin config through verbatim.
  return signatureMatches({ secret: resolveSecret(settings.secret), body, header: headers[name] })
}

  return { setupIngress }
}
