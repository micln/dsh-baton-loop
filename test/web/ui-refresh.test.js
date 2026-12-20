import assert from 'node:assert/strict'
import test from 'node:test'
import { chunk } from '../helpers/client-chunks.mjs'
import { client, memoryStorage } from '../helpers/wire-fixture.js'

const SEED_IDS = ['steward', 'pm', 'architect', 'developer', 'tester', 'verifier']
const T = value => value

function remoteWithRoles(roles) {
  return {
    listIssues: async () => ({ items: [] }),
    workspaces: async () => ({ items: [] }),
    workspaceOptions: async () => ({ items: [] }),
    agents: async () => ({ items: [] }),
    status: async () => ({}),
    roles: async () => ({ items: roles }),
  }
}

test('the bot tab opens on a real, enabled bot instead of a blank new draft', async () => {
  const { panel, refresh, newRoleDraft } = client.core
  globalThis.window.localStorage = memoryStorage()
  const roster = SEED_IDS.map(id => ({ id, name: id, prompt: 'p' }))
  roster[0] = { ...roster[0], disabled: true }
  panel.set({ roleId: '', roleDraft: newRoleDraft([], []), tab: 'roles', catalog: true })
  assert.equal(await refresh(remoteWithRoles(roster), T), true)
  assert.equal(panel.get().roleId, 'pm', 'the first enabled bot is selected')
  assert.equal(panel.get().roleDraft.id, 'pm')
  assert.equal(panel.get().roleDraft.name, 'pm')
  assert.equal(panel.get().roleDraft.originalPolicy.id, 'pm')
})

test('a draft the human already typed is never replaced by the auto-selection', async () => {
  const { panel, refresh, newRoleDraft } = client.core
  globalThis.window.localStorage = memoryStorage()
  const roster = SEED_IDS.map(id => ({ id, name: id, prompt: 'p' }))
  const draft = { ...newRoleDraft([], []), name: 'My new bot' }
  panel.set({ roleId: '', roleDraft: draft, tab: 'roles', catalog: true })
  assert.equal(await refresh(remoteWithRoles(roster), T), true)
  assert.equal(panel.get().roleId, '')
  assert.equal(panel.get().roleDraft.name, 'My new bot')
})

test('the visual refresh layer carries its design tokens, focus rings and selected states', () => {
  const tokens = Object.fromEntries(['BORDER', 'SURFACE', 'RAISED', 'HOVER', 'SELECTED', 'MUTED', 'TEXT', 'ACCENT'].map(name => [name, 'VAR']))
  const css = chunk('client.styles.js').stylesheet(tokens)
  assert.ok(css.includes('--wb-wash:color-mix(in srgb,VAR 6%,VAR)'), 'ink-derived wash for both themes')
  assert.ok(css.includes('.wb-tabs{gap:2px;padding:3px;border-radius:11px;background:var(--wb-wash)}'), 'tabs sit in a pill track')
  assert.match(css, /\.wb-tab\[data-on="true"\]\{[^}]*box-shadow:0 1px 2px/, 'the active tab is a raised pill')
  assert.ok(css.includes('.wb-head h2::before{'), 'the brand mark is a token-coloured tile')
  assert.ok(css.includes('-webkit-mask:url("data:image/svg+xml'), 'the brand mark uses the baton bolt mask')
  assert.ok(css.includes('.wb-row[data-active=true]{background:var(--wb-accent-soft);border-color:color-mix(in srgb,VAR 22%,transparent);box-shadow:inset 3px 0 0 VAR}'), 'the selected row has one accent edge')
  assert.ok(css.includes('.wb-field input:focus,.wb-field select:focus,.wb-field textarea:focus{outline:none;border-color:VAR;box-shadow:0 0 0 3px var(--wb-ring)}'), 'fields use the shared focus ring')
  assert.ok(css.includes('.wb-role-attrs .wb-role-disabled input[type=checkbox]{appearance:none;'), 'disabled is a switch, not a browser checkbox')
  assert.ok(css.includes('.wb-settings>.wb-card{max-width:900px;margin:0 auto 16px;'), 'settings cards are centred with a reading width')
  assert.ok(css.includes('@media (prefers-reduced-motion:reduce){.wb-btn,.wb-tab'), 'transitions respect reduced motion')
})
