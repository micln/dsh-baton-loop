import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { client } from '../helpers/wire-fixture.js'
import { DICTS, chunk } from '../helpers/client-chunks.mjs'

test('"needs me" covers human steps and stalled worker sessions', () => {
  const now = 1_000_000
  const agents = [
    { sessionId: 's-run', status: 'running' },
    { sessionId: 's-idle', status: 'idle' },
  ]
  const base = { state: 'in_progress', leadSessionId: 's-run', updatedAt: now - 10 * 60e3 }
  assert.equal(client.core.needsMeReason(base, agents, now), null, 'a running worker owns it')
  assert.equal(client.core.needsMeReason({ ...base, state: 'blocked' }, agents, now), 'blocked')
  assert.equal(client.core.needsMeReason({ ...base, state: 'awaiting_acceptance' }, agents, now), 'review')
  assert.equal(client.core.needsMeReason({ ...base, state: 'pool' }, agents, now), null)
  assert.equal(client.core.needsMeReason({ ...base, state: 'accepted' }, agents, now), null)
  assert.equal(client.core.needsMeReason({ ...base, leadSessionId: null }, agents, now), 'unbound')
  assert.equal(client.core.needsMeReason({ ...base, leadSessionId: 'gone' }, agents, now), 'ended')
  assert.equal(client.core.needsMeReason({ ...base, leadSessionId: 's-idle' }, agents, now), 'idle')
  // An idle worker that was just woken is not stalled yet.
  assert.equal(client.core.needsMeReason({ ...base, leadSessionId: 's-idle', updatedAt: now - 5e3 }, agents, now), null)
  assert.equal(client.core.needsMeReason(undefined, agents, now), null)
  assert.equal(client.core.sessionStatus(agents, 's-idle'), 'idle')
  assert.equal(client.core.sessionStatus(agents, 'gone'), undefined)
  assert.equal(client.core.sessionStatus(undefined, 's-idle'), undefined)
})

test('both locales carry every key the panel renders', () => {
  const en = Object.keys(DICTS.en).sort()
  const zh = Object.keys(DICTS.zh).sort()
  assert.deepEqual(en, zh)
  for (const key of en) {
    assert.ok(DICTS.en[key].length > 0, `en.${key} is empty`)
    assert.ok(DICTS.zh[key].length > 0, `zh.${key} is empty`)
  }
})

test('the display name is Baton in both locales', () => {
  for (const lang of ['en', 'zh']) {
    assert.equal(DICTS[lang].entry, 'Baton')
    assert.equal(DICTS[lang].title, 'Baton')
    const meta = JSON.parse(readFileSync(new URL(`../../locale/${lang}.json`, import.meta.url), 'utf8'))
    assert.equal(meta.meta.title, 'Baton')
  }
})

test('a failed preset surfaces in the error bar and clears after a successful mount', () => {
  assert.equal(client.core.presetFailureText(undefined), undefined)
  assert.equal(client.core.presetFailureText({}), undefined)
  assert.equal(client.core.presetFailureText({ lastPresetError: '' }), undefined)
  const text = client.core.presetFailureText({ lastPresetError: 'dev@session-wb-1 (issue-1): Unknown agent preset: dev' })
  assert.match(text, /Unknown agent preset: dev/)
  // The panel adds only the localized prefix; the host text stays verbatim.
  assert.match(DICTS.en.presetFailed + text, /^Session start failed: dev@/)
  assert.match(DICTS.zh.presetFailed + text, /^会话启动失败：dev@/)
})

test('a queued requirement says why its start failed and when it retries', () => {
  const t = key => DICTS.en[key]
  const now = 1_000_000
  assert.equal(client.core.startRetryText(undefined, t, now), undefined)
  assert.equal(client.core.startRetryText({ attempts: 2 }, t, now), undefined)
  assert.equal(client.core.startRetryText({ attempts: 2, error: '' }, t, now), undefined)
  const cooling = client.core.startRetryText({ attempts: 2, error: 'Unknown agent preset: dev', nextStartAt: now + 45_000 }, t, now)
  assert.match(cooling, /failed \(2 so far\): Unknown agent preset: dev/)
  assert.match(cooling, /Retrying in 45s/)
  const due = client.core.startRetryText({ attempts: 1, error: 'boom', nextStartAt: now - 1 }, t, now)
  assert.match(due, /next sweep/)
})

test('a role avatar falls back to its name and its card carries the identity', () => {  assert.equal(client.core.roleAvatarText({ id: 'dev', name: '开发', avatar: '🛠' }), '🛠')
  assert.equal(client.core.roleAvatarText({ id: 'dev', name: '开发', avatar: '' }), '开')
  assert.equal(client.core.roleAvatarText({ id: 'dev', name: '', avatar: '  ' }), 'd')
  assert.equal(client.core.roleAvatarText(undefined), '?')
  assert.equal(client.core.roleOptionLabel({ id: 'dev', name: '开发', avatar: '' }), '开发')
  assert.equal(client.core.roleOptionLabel({ id: 'dev', name: '开发', avatar: '🛠' }), '🛠 开发')
  assert.deepEqual(
    client.core.roleCardInfo(
      { id: 'dev', load: 2, model: 'provider/model' },
      [{ assignee: 'dev', state: 'in_progress' }, { assignee: 'dev', state: 'ready' }],
      ['bash', 'read'],
    ),
    { running: 1, limit: 2, model: 'provider/model', toolsOn: 2, toolsTotal: 2 },
  )
  assert.equal(client.core.roleCardInfo({ id: 'dev', deny: ['bash'] }, [], ['bash', 'read']).toolsOn, 1)
})

test('the avatar picker offers distinct single-glyph choices', () => {
  const presets = client.core.avatarPresets
  assert.ok(presets.length >= 24)
  assert.equal(new Set(presets).size, presets.length)
  for (const glyph of presets) {
    // The renderer keeps only the first character, so a ZWJ/VS16 sequence
    // would show half of itself; the grid must stay single code points.
    assert.equal([...glyph].length, 1, `${glyph} is not one code point`)
    assert.equal(client.core.roleAvatarText({ avatar: glyph }), glyph)
  }
})

test('the project key is the one the host buckets issues by', () => {
  // A registry row carries both id and path; the id must win, because issues in
  // it are bucketed by workspace id (host `workspaceIdOf`). Keying by path made
  // every project chip come back empty.
  assert.equal(client.core.projectKey({ id: 'ws-a', title: 'a', path: '/code/a', count: 2 }), 'ws-a')
  // A bucket only issues have seen has no id: path is the key on both sides.
  assert.equal(client.core.projectKey({ id: null, title: 'loose', path: '/elsewhere/loose', count: 1 }), '/elsewhere/loose')
  // An issue keys by its own workspace fields, never by its issue id.
  assert.equal(client.core.projectKey({ id: 'issue-1', workspaceId: 'ws-a', workspacePath: '/code/a' }), 'ws-a')
  assert.equal(client.core.projectKey({ id: 'issue-2', workspaceId: null, workspacePath: '/elsewhere/loose' }), '/elsewhere/loose')
  assert.equal(client.core.projectKey(undefined), '')
})

test('a narrow list keeps the role name, truncating it instead of hiding it', () => {
  // The name is the only text a role row carries, so no container query may
  // hide it: below the pills breakpoint the name truncates with an ellipsis.
  const source = chunk('client.styles.js').stylesheet({
    BORDER: 'VAR', SURFACE: 'VAR', RAISED: 'VAR', HOVER: 'VAR',
    SELECTED: 'VAR', MUTED: 'VAR', TEXT: 'VAR', ACCENT: 'VAR',
  })
  const hidden = []
  for (let at = source.indexOf('@container'); at !== -1; at = source.indexOf('@container', at + 1)) {
    const open = source.indexOf('{', at)
    let depth = 0
    let end = open
    for (; end < source.length; end += 1) {
      if (source[end] === '{') depth += 1
      if (source[end] === '}' && (depth -= 1) === 0) break
    }
    const block = source.slice(open + 1, end)
    for (const [, selector, body] of block.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (/display\s*:\s*none/.test(body)) hidden.push(selector.trim())
    }
  }
  assert.deepEqual(hidden.sort(), ['.wb-detail-project,.wb-detail-sep', '.wb-owner-name', '.wb-role-pills'], 'only extra metadata may be dropped')
  const rule = source.match(/\n\.wb-role-name\{([^}]*)\}/)
  assert.ok(rule, 'the role name needs its own rule')
  for (const declaration of ['display:block', 'min-width:0', 'overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) {
    assert.ok(rule[1].includes(declaration), `.wb-role-name needs ${declaration}`)
  }
})

test('the restart button only relaunches a development host', async () => {
  const { restartWorkbench, waitForHost, panel } = client.core
  const t = value => value
  const ports = []
  const dev = { restartHost: async port => { ports.push(port); return { restarted: true, reason: '' } } }
  const installed = { restartHost: async port => { ports.push(port); return { restarted: false, reason: 'not-dev' } } }
  const broken = { restartHost: async () => { throw new Error('gateway/unknown-method: nope') } }

  panel.set({ error: undefined, notice: undefined, restarting: false })
  // An installed copy answers `not-dev`; the panel says why instead of pretending.
  await restartWorkbench(installed, t)
  assert.deepEqual(ports, [0])
  assert.equal(panel.get().error, 'restartDenied')
  assert.equal(panel.get().notice, undefined)
  assert.equal(panel.get().restarting, false)

  // A host that predates the RPC fails loudly on the same line.
  panel.set({ error: undefined })
  await restartWorkbench(broken, t)
  assert.match(panel.get().error, /unknown-method/)
  assert.equal(panel.get().restarting, false)

  // The wait gives up instead of polling forever.
  const previousLocation = globalThis.location
  const previousFetch = globalThis.fetch
  try {
    globalThis.location = { origin: 'http://127.0.0.1:3080', port: '3080', protocol: 'http:', reload: () => {} }
    globalThis.fetch = async () => { throw new Error('ECONNREFUSED') }
    assert.equal(await waitForHost(2, 1), false)
  } finally {
    globalThis.location = previousLocation
    globalThis.fetch = previousFetch
  }

  // Success: the port comes from the page, and the panel reloads only once the
  // replacement answers — reloading while the port is still dead would blank it.
  const probes = []
  let reloaded = 0
  try {
    globalThis.location = { origin: 'http://127.0.0.1:3080', port: '3080', protocol: 'http:', reload: () => { reloaded += 1 } }
    globalThis.fetch = async url => {
      probes.push(url)
      if (probes.length < 3) throw new Error('ECONNREFUSED')
      return { ok: true }
    }
    panel.set({ error: undefined, notice: undefined, restarting: false })
    await restartWorkbench(dev, t)
  } finally {
    globalThis.location = previousLocation
    globalThis.fetch = previousFetch
  }
  assert.equal(ports.at(-1), 3080)
  assert.deepEqual(probes, ['http://127.0.0.1:3080/', 'http://127.0.0.1:3080/', 'http://127.0.0.1:3080/'])
  assert.equal(reloaded, 1)
  assert.equal(panel.get().notice, 'restarting')
  assert.equal(panel.get().error, undefined)
})

test('a requirement can be ended from every state that still holds a slot', () => {
  // The host accepts `pool|open → closed`; the header used to hide the button
  // for those two, so an invalid or unwanted pool requirement could not be
  // dropped (user report, 2026-11-22).
  for (const state of ['pool', 'open', 'ready', 'in_progress', 'blocked', 'awaiting_acceptance']) {
    assert.equal(client.core.canCloseIssue({ state }), true, `${state} must offer "end requirement"`)
  }
  for (const state of ['closed', 'accepted', 'done']) {
    assert.equal(client.core.canCloseIssue({ state }), false, `${state} must not offer "end requirement"`)
  }
  assert.equal(client.core.canCloseIssue(undefined), false)
  assert.equal(client.core.canCloseIssue(null), false)
  assert.equal(client.core.canCloseIssue({}), false)
})
