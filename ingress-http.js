/**
 * Outbound notices and HTTP ingress.
 *
 * Extracted from index.js; behaviour is unchanged. Ingress only normalizes a
 * request into an event and appends it — waking happens later, in dispatch.
 */
import { signatureHeaderFor, signatureMatches } from './ingress.js'

/**
 * @param {object} deps
 * @param {object} deps.ctx plugin context (`get('webServer')`, `effect`).
 * @param {object} deps.runtime plugin runtime (`status`).
 * @param {object} deps.config normalized plugin config (`ingress`, `notify`).
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {(input: object) => Promise<{event: {id: string}, duplicate: boolean}>} deps.emit append one event.
 */
export function createIngressHttp({ ctx, runtime, config, trace, emit }) {
/** Post a completion notice to the configured outbound endpoints. */
async function notifyOutbound(event) {
  const endpoints = config.notify.outbound ?? []
  for (const endpoint of endpoints) {
    try {
      await fetch(endpoint.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventId: event.id, type: event.type, payload: event.payload }),
      })
    } catch (error) {
      runtime.status.lastNotifyError = String(error?.message ?? error)
    }
  }
}

/** Register HTTP ingress routes when a web server exists. */
function setupIngress() {
  const webServer = ctx.get('webServer')
  if (webServer === undefined) {
    runtime.status.ingress = { http: 'unavailable' }
    return
  }
  const sources = [
    ['github', config.ingress.github],
    ['generic', config.ingress.generic],
  ]
  const registered = []
  for (const [source, settings] of sources) {
    if (settings === undefined) continue
    const path = settings.route ?? `/workbench/ingress/${source}`
    const dispose = webServer.register({
      kind: 'exact',
      path,
      auth: 'anonymous',
      handler: (request, response) => { void handleIngress(source, settings, request, response) },
    })
    ctx.effect(() => () => dispose())
    registered.push({ source, path })
  }
  runtime.status.ingress = { http: registered.length === 0 ? 'not-configured' : 'ready', routes: registered }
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
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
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
  try {
    const result = await emit({
      source,
      type: typeof parsed.type === 'string' ? parsed.type : 'external.received',
      partition: typeof parsed.partition === 'string' ? parsed.partition : `external:${source}`,
      dedupeKey: parsed.dedupeKey ?? headers['x-github-delivery'] ?? headers['x-request-id'],
      subject: parsed.subject,
      payload: parsed.payload ?? parsed,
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
  return signatureMatches({ secret: settings.secret, body, header: headers[name] })
}

  return { notifyOutbound, setupIngress }
}
