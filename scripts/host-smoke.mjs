#!/usr/bin/env node
/**
 * Real-host smoke test for the workbench plugin (dsh-baton-loop).
 *
 * It creates a throw-away DSH_HOME under the OS temp directory, a fresh `web` profile, installs
 * this checkout with `dsh plugin add`, writes a profile entry override, boots
 * `dsh web` on an isolated port and checks, in order:
 *
 *   1. the composed entry tree (`--dump-config`);
 *   2. the client module row in `/plugins/events` (SSE);
 *   3. the HTTP ingress (valid HMAC → 202, bad HMAC → 401, replay → duplicate);
 *   4. `<workspace>/.baton/` project storage on disk;
 *   5. a live profile reload (`devMode`), a full disable, and a restore.
 *
 * Zero runtime dependencies: only `node:*` (Node 24).
 *
 * Usage:
 *   node scripts/host-smoke.mjs [--keep] [--port <n>]
 *
 * --keep      keep the temporary DSH_HOME/workspace even on success
 * --port <n>  listen on this port (0 = let the OS pick); it is checked first
 *
 * Exit code 0 = all checks passed. On failure the host is always stopped, the
 * raw host log and `.baton` file list are printed, and the temporary directory
 * is kept for inspection.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import net from 'node:net'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = 'smoke'
const SECRET = 'smoke-secret'
const INGRESS_PATH = '/workbench/ingress/generic'
const CLIENT_ID = 'dsh-baton-loop'
const DSH_BIN = process.env.DSH_BIN || (process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
const WINDOWS_SHIM = process.platform === 'win32' && /\.(cmd|bat)$/i.test(DSH_BIN)

const { values: options } = parseArgs({
  options: {
    keep: { type: 'boolean', default: false },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
  allowPositionals: false,
})

if (options.help) {
  console.log('Usage: node scripts/host-smoke.mjs [--keep] [--port <n>]')
  process.exit(0)
}

const requestedPort = options.port === undefined ? 0 : Number(options.port)
if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
  console.error(`--port must be an integer between 0 and 65535, got ${JSON.stringify(options.port)}`)
  process.exit(2)
}

const TEMP_ROOT = mkdtempSync(join(tmpdir(), 'dsh-host-smoke-'))
const DSH_HOME = join(TEMP_ROOT, 'home')
const WORKSPACE = join(TEMP_ROOT, 'workspace')
const PROFILE_DIR = join(DSH_HOME, 'profiles', PROFILE)
const PATCH_PATH = join(PROFILE_DIR, 'cordis.patch.yml')
const HOST_LOG = join(TEMP_ROOT, 'host.log')
const DSH_ENV = { ...process.env, DSH_HOME }
// The plugin's debug trace is a fixed global path. Never enable it here.
delete DSH_ENV.WB_DEBUG

mkdirSync(DSH_HOME, { recursive: true })
mkdirSync(WORKSPACE, { recursive: true })
const REAL_WORKSPACE = realpathSync(WORKSPACE)

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))
const rows = []
let host
let actualPort
let cookie
let tokenUrl

function pass(name, detail) {
  rows.push({ name, status: 'PASS', detail: detail ?? '' })
}

function fail(name, error) {
  const message = error instanceof Error ? error.message : String(error)
  rows.push({ name, status: 'FAIL', detail: message.split('\n', 1)[0].slice(0, 300) })
}

function printTable() {
  const width = Math.max(4, ...rows.map(row => row.name.length))
  console.log('')
  console.log(`${'RESULT'.padEnd(6)}  ${'CHECK'.padEnd(width)}  DETAIL`)
  for (const row of rows) {
    console.log(`${row.status.padEnd(6)}  ${row.name.padEnd(width)}  ${row.detail}`)
  }
}

class StepFailure extends Error {
  constructor(name, cause) {
    super(`${name}: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'StepFailure'
  }
}

async function check(name, fn) {
  try {
    const detail = await fn()
    pass(name, typeof detail === 'string' ? detail : '')
    return detail
  } catch (error) {
    fail(name, error)
    throw new StepFailure(name, error)
  }
}

function redact(text) {
  return String(text)
    .replace(/([?&]token=)[^&\s]+/g, '$1<redacted>')
    .replace(/(x-workbench-signature:\s*)[^\s]+/gi, '$1<redacted>')
}

function runDsh(args, { timeout = 180_000, cwd = REPO_ROOT } = {}) {
  const result = spawnDsh(args, {
    encoding: 'utf8',
    env: DSH_ENV,
    cwd,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  }, true)
  if (result.error) throw new Error(`${DSH_BIN} ${args.join(' ')}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${DSH_BIN} ${args.join(' ')} exited ${result.status}\n${redact(result.stdout ?? '')}\n${redact(result.stderr ?? '')}`)
  }
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function spawnDsh(args, options, sync = false) {
  const launch = sync ? spawnSync : spawn
  if (!WINDOWS_SHIM) return launch(DSH_BIN, args, options)
  // Node cannot spawn a .cmd shim directly on Windows; invoke it through cmd.
  // Without /s, cmd accepts the individually quoted executable and arguments.
  return launch(process.env.ComSpec || 'cmd.exe', ['/d', '/c', DSH_BIN, ...args], options)
}

async function assertPortFree(port) {
  if (port === 0) return
  await new Promise((resolvePromise, reject) => {
    const server = net.createServer()
    server.once('error', error => reject(new Error(`port ${port} is not available (${error.code ?? error.message})`)))
    server.listen({ host: '127.0.0.1', port }, () => server.close(() => resolvePromise()))
  })
}

function writePatch(mode) {
  let yaml
  if (mode === 'disabled') {
    yaml = '- id: workbench\n  disabled: true\n'
  } else {
    yaml = [
      '- id: workbench',
      '  config:',
      `    cwd: ${JSON.stringify(REAL_WORKSPACE)}`,
      `    devMode: ${mode === 'dev' ? 'true' : 'false'}`,
      '    ingress:',
      '      generic:',
      `        route: ${INGRESS_PATH}`,
      `        secret: ${SECRET}`,
      '',
    ].join('\n')
  }
  writeFileSync(PATCH_PATH, yaml)
}

function workbenchBlock(dump) {
  const lines = dump.split('\n')
  const start = lines.findIndex(line => /^- id: workbench$/.test(line))
  if (start === -1) throw new Error('`--dump-config` has no `- id: workbench` entry')
  const block = []
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index]
    if (index > start && /^- \S/.test(line)) break
    if (index > start && line.trim() !== '' && !line.startsWith('  ')) break
    block.push(line)
  }
  return block.join('\n')
}

function hostLogText() {
  try { return readFileSync(HOST_LOG, 'utf8') } catch { return '' }
}

function startupFailureLogs() {
  const directory = join(DSH_HOME, 'logs')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter(name => /^startup-.*\.log$/.test(name))
    .map(name => ({ name, text: readFileSync(join(directory, name), 'utf8') }))
}

function assertNoStartupFailure() {
  const logs = startupFailureLogs()
  if (logs.length === 0) return
  throw new Error(`startup failure log(s): ${logs.map(log => log.name).join(', ')}\n${logs.map(log => log.text).join('\n')}`)
}

function hostErrorLines() {
  const patterns = [
    /domain 'baton' is already open/i,
    /active Service ["']?workbench["']? is unavailable/i,
    /cannot open its store/i,
    /workbench: cleanup failed/i,
    /workbench: cannot open/i,
  ]
  return hostLogText()
    .split('\n')
    .filter(line => patterns.some(pattern => pattern.test(line)))
}

function assertNoHostErrors() {
  assertNoStartupFailure()
  const lines = hostErrorLines()
  if (lines.length > 0) throw new Error(`host logged plugin errors:\n${lines.join('\n')}`)
}

function listBatonFiles() {
  const root = join(WORKSPACE, '.baton')
  const files = []
  const walk = directory => {
    if (!existsSync(directory)) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else files.push(relative(root, path))
    }
  }
  walk(root)
  return files.sort()
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

async function mintCookie() {
  const response = await fetch(tokenUrl, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
  if (response.status !== 303) throw new Error(`token exchange returned HTTP ${response.status} (expected 303)`)
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const raw = setCookies[0] ?? response.headers.get('set-cookie')
  if (!raw) throw new Error('token exchange returned no Set-Cookie')
  return raw.split(';', 1)[0]
}

async function rpc(method, args = {}) {
  if (cookie === undefined) throw new Error('RPC requires the browser cookie')
  const body = {
    type: 'client-request',
    rpcId: randomUUID(),
    method,
    payload: { args },
  }
  const response = await fetch(`http://127.0.0.1:${actualPort}/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}: ${redact(text).slice(0, 500)}`)
  let envelope
  try { envelope = JSON.parse(text) } catch { throw new Error(`${method}: non-JSON response: ${redact(text).slice(0, 500)}`) }
  const result = envelope?.result
  if (result?.ok !== true) {
    const error = result?.error
    throw new Error(`${method}: ${error?.code ?? 'unknown'} ${error?.message ?? 'RPC failed'}`)
  }
  return result.value
}

async function statusSoft() {
  try {
    return { ok: true, value: await rpc('workbench/status') }
  } catch (error) {
    return { ok: false, error }
  }
}

async function waitForStatus(predicate, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    last = await statusSoft()
    if (last.ok && predicate(last.value)) return last.value
    await sleep(250)
  }
  throw new Error(`workbench/status did not become ready within ${timeoutMs} ms; last=${JSON.stringify(last?.ok ? last.value : String(last?.error))}`)
}

async function waitForStatusUnavailable(timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs
  let consecutive = 0
  while (Date.now() < end) {
    const status = await statusSoft()
    consecutive = status.ok ? 0 : consecutive + 1
    if (consecutive >= 3) return
    await sleep(300)
  }
  throw new Error(`workbench/status stayed available for ${timeoutMs} ms after disabling the entry`)
}

function findClientEntry(graph) {
  if (!Array.isArray(graph?.entries)) return null
  const entry = graph.entries.find(item => item?.id === CLIENT_ID)
  return entry === undefined ? null : entry
}

/** Read one SSE snapshot; `observed` is false when no graph frame arrived in time. */
async function readClientEntry(timeoutMs = 2_500) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let reader
  try {
    const response = await fetch(`http://127.0.0.1:${actualPort}/plugins/events`, {
      headers: cookie === undefined ? {} : { cookie },
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`/plugins/events returned HTTP ${response.status}`)
    reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '') continue
          let message
          try { message = JSON.parse(data) } catch { continue }
          if (message?.type === 'graph') return { observed: true, entry: findClientEntry(message.graph) }
          if (message?.type === 'rebuilt' && message.id === CLIENT_ID) {
            return { observed: true, entry: { id: CLIENT_ID, rev: message.rev, rebuilt: true } }
          }
        }
      }
    }
    return { observed: false, entry: null }
  } catch (error) {
    if (error?.name === 'AbortError') return { observed: false, entry: null }
    throw error
  } finally {
    clearTimeout(timer)
    try { await reader?.cancel() } catch {}
    try { controller.abort() } catch {}
  }
}

async function waitForClient(present, timeoutMs = 25_000) {
  const end = Date.now() + timeoutMs
  let last = null
  while (Date.now() < end) {
    last = await readClientEntry(2_500)
    if (last.observed && ((last.entry !== null) === present)) return last.entry
    await sleep(300)
  }
  throw new Error(`client module ${CLIENT_ID} did not ${present ? 'appear' : 'disappear'} within ${timeoutMs} ms (last=${JSON.stringify(last)})`)
}

function signature(body) {
  return createHmac('sha256', SECRET).update(body).digest('hex')
}

async function postIngress({ body, requestId, badSignature = false, path = INGRESS_PATH }) {
  const headers = { 'content-type': 'application/json' }
  if (badSignature) headers['x-workbench-signature'] = '0'.repeat(64)
  else headers['x-workbench-signature'] = signature(body)
  if (requestId !== undefined) headers['x-request-id'] = requestId
  const response = await fetch(`http://127.0.0.1:${actualPort}${path}`, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(10_000),
  })
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch {}
  return { status: response.status, text, json }
}

async function waitForUrl(timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const text = hostLogText()
    const match = /(https?:\/\/[^\s]*[?&]token=[^\s]+)/.exec(text)
    if (match) {
      const url = new URL(match[1])
      if (url.hostname !== '127.0.0.1') {
        throw new Error(`host advertised a non-loopback URL: ${redact(match[1])}`)
      }
      return { url: url.href, port: Number(url.port || 80), token: url.searchParams.get('token') }
    }
    if (host !== undefined && host.exitCode !== null) {
      throw new Error(`dsh exited before printing a URL (code ${host.exitCode})\n${redact(hostLogText())}`)
    }
    await sleep(200)
  }
  throw new Error(`dsh did not print a Web URL within ${timeoutMs} ms\n${redact(hostLogText())}`)
}

async function waitForHttp(port, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1_000) })
      // 401 is expected without the launch token: it proves the listener answers.
      if (response.status === 401 || response.status === 200) return
    } catch {}
    await sleep(200)
  }
  throw new Error(`HTTP listener on 127.0.0.1:${port} did not answer within ${timeoutMs} ms`)
}

async function stopHost() {
  if (host === undefined) return
  if (host.exitCode === null && host.signalCode === null) {
    if (process.platform === 'win32') {
      // The smoke host is launched through cmd.exe on Windows; stop the whole
      // tree so the Electron CLI child cannot keep the port open.
      spawnSync('taskkill', ['/pid', String(host.pid), '/t', '/f'], { stdio: 'ignore', timeout: 15_000 })
      await Promise.race([
        new Promise(resolvePromise => host.once('exit', () => resolvePromise(true))),
        sleep(10_000),
      ])
    } else {
      host.kill('SIGTERM')
      const exited = await Promise.race([
        new Promise(resolvePromise => host.once('exit', () => resolvePromise(true))),
        sleep(10_000).then(() => false),
      ])
      if (!exited) {
        host.kill('SIGKILL')
        await Promise.race([
          new Promise(resolvePromise => host.once('exit', () => resolvePromise(true))),
          sleep(5_000),
        ])
      }
    }
  }
  if (actualPort !== undefined) {
    const end = Date.now() + 10_000
    while (Date.now() < end) {
      const free = await new Promise(resolvePromise => {
        const server = net.createServer()
        server.once('error', () => resolvePromise(false))
        server.listen({ host: '127.0.0.1', port: actualPort }, () => server.close(() => resolvePromise(true)))
      })
      if (free) return
      await sleep(250)
    }
    throw new Error(`port ${actualPort} is still in use after stopping the host`)
  }
}

function printDiagnostics(error) {
  console.error('')
  console.error('================ FAILURE DIAGNOSTICS ================')
  console.error(redact(error instanceof Error ? error.stack ?? error.message : String(error)))
  console.error('')
  console.error(`--- host log (${HOST_LOG}) ---`)
  const log = redact(hostLogText()).split('\n')
  console.error(log.slice(-60).join('\n') || '(empty)')
  const startup = startupFailureLogs()
  if (startup.length > 0) {
    console.error('')
    console.error('--- startup failure log(s) ---')
    for (const entry of startup) console.error(redact(entry.text))
  }
  console.error('')
  console.error('--- .baton files ---')
  const baton = listBatonFiles()
  console.error(baton.length === 0 ? '(none)' : baton.slice(0, 60).join('\n'))
  console.error('')
  console.error('--- profile patch ---')
  try { console.error(readFileSync(PATCH_PATH, 'utf8')) } catch { console.error('(missing)') }
  console.error('')
  console.error('--- temp directory ---')
  console.error(TEMP_ROOT)
  console.error('=====================================================')
}

let cleanupError
let stepError

try {
  await check('profile', async () => {
    runDsh(['--profile', PROFILE, '--from-default-profile', 'web', '--dump-config'], { timeout: 120_000 })
    if (!existsSync(PATCH_PATH)) throw new Error(`profile directory was not created: ${PROFILE_DIR}`)
    return 'fresh web template'
  })

  await check('plugin add', async () => {
    runDsh(['plugin', '--profile', PROFILE, 'add', REPO_ROOT], { timeout: 180_000 })
    const manifest = readJson(join(PROFILE_DIR, 'package.json'))
    if (manifest?.dependencies?.['dsh-baton-loop'] === undefined) throw new Error('dsh-baton-loop is missing from the profile dependencies')
    if (!manifest?.dsh?.profile?.bundles?.includes('dsh-baton-loop')) throw new Error('dsh-baton-loop is missing from dsh.profile.bundles')
    return 'linked into the profile'
  })

  await check('dump-config', async () => {
    writePatch(false)
    const dump = runDsh(['--profile', PROFILE, '--dump-config'], { timeout: 60_000 }).stdout
    const block = workbenchBlock(dump)
    for (const expected of ['name: dsh-baton-loop', `route: ${INGRESS_PATH}`, `secret: ${SECRET}`, 'devMode: false']) {
      if (!block.includes(expected)) throw new Error(`workbench entry is missing ${JSON.stringify(expected)}:\n${block}`)
    }
    if (!block.includes(REAL_WORKSPACE)) throw new Error(`workbench entry is missing cwd ${REAL_WORKSPACE}:\n${block}`)
    return 'entry config present'
  })

  await check('host start', async () => {
    await assertPortFree(requestedPort)
    const args = ['--profile', PROFILE, '--no-open', '--port', String(requestedPort)]
    host = spawnDsh(args, {
      cwd: WORKSPACE,
      env: DSH_ENV,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks = []
    const append = chunk => {
      chunks.push(String(chunk))
      writeFileSync(HOST_LOG, chunks.join(''))
    }
    host.stdout.on('data', append)
    host.stderr.on('data', append)
    host.once('error', error => append(`spawn error: ${error.message}\n`))
    const ready = await waitForUrl()
    actualPort = ready.port
    tokenUrl = ready.url
    if (requestedPort !== 0 && actualPort !== requestedPort) {
      throw new Error(`asked for port ${requestedPort}, host listened on ${actualPort}`)
    }
    await waitForHttp(actualPort)
    return `127.0.0.1:${actualPort}`
  })

  await check('startup log', async () => {
    assertNoStartupFailure()
    return 'no startup-*.log'
  })

  await check('client module', async () => {
    const entry = await waitForClient(true)
    if (typeof entry.rev !== 'string' || entry.rev === '') throw new Error('client row has no rev')
    return `id=${entry.id} rev=${entry.rev}`
  })

  // Regression guard (real host, 2026-11-22): a fresh web profile answers the
  // workspace registry with `[]`, so the plugin has to keep `config.cwd` as its
  // only project. Before that fix this delivery failed with 400
  // "project unavailable or invalid: unresolved workspace" — no workspace had
  // been registered yet, and the plugin had zero projects.
  await check('cwd-only ingress (no workspace registered)', async () => {
    const body = JSON.stringify({ type: 'issue.created', payload: { issueId: 'smoke-cwd', title: 'cwd only', body: 'x', cwd: REAL_WORKSPACE } })
    const response = await postIngress({ body, requestId: 'req-cwd' })
    if (response.status !== 202) throw new Error(`expected 202 without a registered workspace, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    const file = join(WORKSPACE, '.baton', 'issues', 'smoke-cwd.json')
    if (!existsSync(file)) throw new Error(`missing ${file}: config.cwd did not become a project`)
    return `202 ${response.json?.eventId ?? '?'} issues/smoke-cwd.json`
  })

  await check('workspace register', async () => {
    cookie = await mintCookie()
    const value = await rpc('workspace/create', { request: { path: REAL_WORKSPACE } })
    if (value?.workspace?.path !== REAL_WORKSPACE) {
      throw new Error(`workspace/create returned ${JSON.stringify(value)}; expected path ${REAL_WORKSPACE}`)
    }
    const status = await waitForStatus(value => value.ready === true)
    return `workspaceId=${value.workspace.workspaceId} ready=${status.ready}`
  })

  const created = '{"type":"issue.created","payload":{"issueId":"smoke-1","title":"smoke","body":"x"}}'

  await check('ingress 202', async () => {
    const response = await postIngress({ body: created, requestId: 'req-1' })
    if (response.status !== 202) throw new Error(`expected 202, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    if (typeof response.json?.eventId !== 'string') throw new Error(`response has no eventId: ${redact(response.text).slice(0, 500)}`)
    if (response.json.duplicate !== false) throw new Error(`first delivery reported duplicate=true: ${redact(response.text)}`)
    return `202 eventId=${response.json.eventId}`
  })

  await check('ingress 401', async () => {
    const response = await postIngress({ body: created, requestId: 'req-bad', badSignature: true })
    if (response.status !== 401) throw new Error(`expected 401, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    return '401 bad signature'
  })

  await check('ingress duplicate', async () => {
    const response = await postIngress({ body: created, requestId: 'req-1' })
    if (response.status !== 202) throw new Error(`expected 202, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    if (response.json?.duplicate !== true) throw new Error(`expected duplicate=true, got ${redact(response.text)}`)
    return `202 duplicate=true eventId=${response.json.eventId}`
  })

  await check('project issue file', async () => {
    const file = join(WORKSPACE, '.baton', 'issues', 'smoke-1.json')
    if (!existsSync(file)) throw new Error(`missing ${file}`)
    const document = readJson(file)
    const record = document?.record
    if (document?.version !== 1) throw new Error(`unexpected version: ${JSON.stringify(document?.version)}`)
    if (record?.id !== 'smoke-1') throw new Error(`unexpected id: ${JSON.stringify(record?.id)}`)
    if (record.title !== 'smoke' || record.body !== 'x') throw new Error(`unexpected content: ${JSON.stringify({ title: record.title, body: record.body })}`)
    if (typeof record.state !== 'string') throw new Error('record has no state')
    return `issues/smoke-1.json state=${record.state}`
  })

  await check('project event file', async () => {
    const directory = join(WORKSPACE, '.baton', 'events')
    if (!existsSync(directory)) throw new Error(`missing ${directory}`)
    const files = readdirSync(directory).filter(name => name.endsWith('.json'))
    if (files.length === 0) throw new Error('no event JSON files')
    let found
    for (const name of files) {
      const document = readJson(join(directory, name))
      const record = document?.record
      if (record?.type === 'issue.created' && record?.payload?.issueId === 'smoke-1') {
        found = { name, record }
        break
      }
    }
    if (found === undefined) throw new Error(`no issue.created event for smoke-1 in ${files.join(', ')}`)
    return `events/${found.name} type=${found.record.type}`
  })

  await check('relation views', async () => {
    const value = await rpc('workbench/flows', { workspace: '' })
    if (!Array.isArray(value?.events) || value.events.length === 0) throw new Error('flows returned no event definitions')
    if (!Array.isArray(value?.transitions?.issue) || value.transitions.issue.length === 0) throw new Error('no designed issue moves')
    if (!Array.isArray(value?.transitions?.task) || value.transitions.task.length === 0) throw new Error('no designed task moves')
    const counts = value.counts ?? {}
    if (counts.events !== value.events.length) throw new Error(`event count ${counts.events} != ${value.events.length}`)
    if (counts.issueStates !== value.states.issue.length) throw new Error('issue state count mismatch')
    if (counts.taskStates !== value.states.task.length) throw new Error('task state count mismatch')
    if (counts.triggers !== value.triggers.length) throw new Error('trigger count mismatch')
    if (counts.consumers !== value.consumers.length) throw new Error('consumer count mismatch')
    return `states=${counts.issueStates + counts.taskStates} events=${counts.events} triggers=${counts.triggers} consumers=${counts.consumers} moves=${value.transitions.issue.length + value.transitions.task.length}`
  })

  await check('project owner lock', async () => {
    const file = join(WORKSPACE, '.baton', 'owner.lock')
    if (!existsSync(file)) throw new Error(`missing ${file}`)
    const owner = readJson(file)
    if (owner?.version !== 1 || typeof owner.token !== 'string') throw new Error(`invalid owner lock: ${JSON.stringify(owner)}`)
    return 'owner.lock'
  })

  await check('hot reload', async () => {
    writePatch('dev')
    const status = await waitForStatus(value => value.ready === true && value.dev === true)
    assertNoHostErrors()
    return `ready=${status.ready} dev=${status.dev}`
  })

  const afterReload = '{"type":"issue.created","payload":{"issueId":"smoke-2","title":"smoke2","body":"y"}}'

  await check('ingress after reload', async () => {
    const response = await postIngress({ body: afterReload, requestId: 'req-2' })
    if (response.status !== 202) throw new Error(`expected 202, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    const file = join(WORKSPACE, '.baton', 'issues', 'smoke-2.json')
    if (!existsSync(file)) throw new Error(`missing ${file}`)
    return `202 eventId=${response.json?.eventId} issues/smoke-2.json`
  })

  await check('disable unload', async () => {
    writePatch('disabled')
    await waitForClient(false)
    await waitForStatusUnavailable()
    assertNoHostErrors()
    // A brand-new issue id proves the route is really gone: were the plugin
    // still mounted, this would append successfully and answer 202.
    const probe = '{"type":"issue.created","payload":{"issueId":"smoke-disabled","title":"probe","body":"probe"}}'
    const response = await postIngress({ body: probe, requestId: 'req-disabled' })
    if (response.status === 202) throw new Error('ingress still answered 202 while the entry was disabled')
    return `unloaded ingress=${response.status}`
  })

  const restored = '{"type":"issue.created","payload":{"issueId":"smoke-3","title":"smoke3","body":"z"}}'

  await check('restore', async () => {
    writePatch(false)
    const status = await waitForStatus(value => value.ready === true && value.dev === false)
    const entry = await waitForClient(true)
    assertNoHostErrors()
    const response = await postIngress({ body: restored, requestId: 'req-3' })
    if (response.status !== 202) throw new Error(`expected 202, got ${response.status}: ${redact(response.text).slice(0, 500)}`)
    const file = join(WORKSPACE, '.baton', 'issues', 'smoke-3.json')
    if (!existsSync(file)) throw new Error(`missing ${file}`)
    return `ready=${status.ready} rev=${entry.rev} 202 issues/smoke-3.json`
  })

  await check('project storage files', async () => {
    const files = listBatonFiles()
    for (const expected of ['issues/smoke-1.json', 'issues/smoke-2.json', 'issues/smoke-3.json', 'owner.lock']) {
      if (!files.includes(expected)) throw new Error(`missing .baton/${expected} in ${files.join(', ')}`)
    }
    if (!files.some(file => file.startsWith('events/') && file.endsWith('.json'))) throw new Error('no .baton/events/*.json')
    return `${files.length} file(s)`
  })
} catch (error) {
  stepError = error
} finally {
  try {
    await stopHost()
    pass('cleanup', `host stopped${actualPort === undefined ? '' : `, port ${actualPort} released`}`)
  } catch (error) {
    cleanupError = error
    fail('cleanup', error)
  }
}

const failed = stepError !== undefined || cleanupError !== undefined
printTable()
if (failed) {
  printDiagnostics(stepError ?? cleanupError)
  console.error(`FAILED; kept for inspection: ${TEMP_ROOT}`)
  process.exitCode = 1
} else {
  if (options.keep) console.log(`kept: ${TEMP_ROOT}`)
  else rmSync(TEMP_ROOT, { recursive: true, force: true })
  console.log(`\nPASS ${rows.filter(row => row.status === 'PASS').length}/${rows.length}`)
}
