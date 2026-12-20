import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createIngressHttp, MAX_INGRESS_BODY_BYTES } from '../../src/integrations/ingress-http.js'
import { createDshHost } from '../../src/host/host-dsh.js'

/** Minimal host fixture: anonymous generic route and a recording emit. */
function harness() {
  const routes = new Map()
  const webServer = { register: route => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
  const ctx = {
    get: name => name === 'webServer' ? webServer : undefined,
    effect: () => {},
  }
  const runtime = { status: {} }
  const emitted = []
  const host = createDshHost(ctx)
  const { setupIngress } = createIngressHttp({
    http: host.http,
    runtime,
    config: { ingress: { generic: {} } },
    trace: () => {},
    emit: async input => { emitted.push(input); return { event: { id: 'e000000000001' }, duplicate: false } },
  })
  setupIngress()
  return { runtime, emitted, handler: routes.get('/workbench/ingress/generic') }
}

/** Send one request through the registered handler and resolve its response. */
function post(handler, request) {
  return new Promise(resolve => {
    const response = {
      headersSent: false, status: 0,
      writeHead(status) { this.status = status; this.headersSent = true },
      end(text) { resolve({ status: this.status, json: text ? JSON.parse(text) : undefined }) },
    }
    handler(request, response)
  })
}

const bodyOf = (chunks, headers = {}) => Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), { headers })

test('an over-limit ingress body gets 413 and is never emitted', async () => {
  const { runtime, emitted, handler } = harness()
  const body = JSON.stringify({ type: 'external.received', payload: { pad: 'x'.repeat(MAX_INGRESS_BODY_BYTES) } })
  assert.ok(Buffer.byteLength(body) > MAX_INGRESS_BODY_BYTES)
  const result = await post(handler, bodyOf([body.slice(0, MAX_INGRESS_BODY_BYTES), body.slice(MAX_INGRESS_BODY_BYTES)]))
  assert.equal(result.status, 413)
  assert.match(result.json.error, /exceeds 262144 bytes/)
  assert.equal(emitted.length, 0)
  assert.equal(runtime.status.lastIngressError, undefined, '413 is not a 500')
})

test('an over-limit content-length is refused without reading the stream', async () => {
  const { emitted, handler } = harness()
  let started = false
  const request = new Readable({
    read() { started = true; this.push(null) },
  })
  request.headers = { 'content-length': String(MAX_INGRESS_BODY_BYTES + 1) }
  const result = await post(handler, request)
  assert.equal(result.status, 413)
  assert.match(result.json.error, /exceeds 262144 bytes/)
  assert.equal(started, false)
  assert.equal(emitted.length, 0)
})

test('a lying content-length does not bypass the streaming byte cap', async () => {
  const { emitted, handler } = harness()
  const body = 'x'.repeat(MAX_INGRESS_BODY_BYTES + 1)
  const result = await post(handler, bodyOf([body], { 'content-length': '10' }))
  assert.equal(result.status, 413)
  assert.equal(emitted.length, 0)
})

test('a normal body still gets 202 and a body exactly at the limit is accepted', async () => {
  const { emitted, handler } = harness()
  const small = await post(handler, bodyOf(['{"type":"ping","payload":{"ok":true}}']))
  assert.equal(small.status, 202)
  assert.deepEqual(small.json, { eventId: 'e000000000001', duplicate: false })
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].type, 'ping')

  const prefix = '{"type":"ping","pad":"'
  const suffix = '"}'
  const exact = prefix + 'a'.repeat(MAX_INGRESS_BODY_BYTES - Buffer.byteLength(prefix + suffix)) + suffix
  assert.equal(Buffer.byteLength(exact), MAX_INGRESS_BODY_BYTES)
  const atLimit = await post(handler, bodyOf([exact]))
  assert.equal(atLimit.status, 202)
  assert.equal(emitted.length, 2)
})

test('generic ingress refuses built-in lifecycle events but keeps custom signals', async () => {
  const { emitted, handler } = harness()
  const refused = await post(handler, bodyOf([JSON.stringify({
    type: 'issue.state_changed',
    payload: { issueId: 'issue-x', state: 'accepted' },
  })]))
  assert.equal(refused.status, 400)
  assert.match(refused.json.error, /raw entry cannot emit built-in lifecycle event/)
  assert.equal(emitted.length, 0)

  const signal = await post(handler, bodyOf([JSON.stringify({ type: 'external.received', payload: { ok: true } })]))
  assert.equal(signal.status, 202)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].type, 'external.received')
})

test('the ingress limit counts UTF-8 bytes, not characters', async () => {
  const { emitted, handler } = harness()
  const body = JSON.stringify({ type: 'ping', payload: { pad: '中'.repeat(Math.ceil(MAX_INGRESS_BODY_BYTES / 3)) } })
  assert.ok(body.length < MAX_INGRESS_BODY_BYTES, 'fewer characters than the cap')
  assert.ok(Buffer.byteLength(body) > MAX_INGRESS_BODY_BYTES, 'more UTF-8 bytes than the cap')
  const over = await post(handler, bodyOf([body]))
  assert.equal(over.status, 413)
  assert.equal(emitted.length, 0)

  const under = await post(handler, bodyOf(['{"type":"ping","payload":{"text":"你好"}}']))
  assert.equal(under.status, 202)
  assert.equal(emitted[0].payload.text, '你好')
})

test('a stream error mid-body still answers 500 and emits nothing', async () => {
  const { runtime, emitted, handler } = harness()
  const request = new Readable({
    read() { this.destroy(new Error('stream broke')) },
  })
  request.headers = {}
  const result = await post(handler, request)
  assert.equal(result.status, 500)
  assert.deepEqual(result.json, { error: 'ingress failed' })
  assert.equal(runtime.status.lastIngressError, 'stream broke')
  assert.equal(emitted.length, 0)
})
