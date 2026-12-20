import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture } from '../helpers/plugin-fixture.js'

test('project settings live in the workspace directory and store only overrides', async () => {
  const dir = join(fixture().root, 'settings-project')
  mkdirSync(dir)
  const file = join(dir, '.baton', 'settings.json')
  try {
    const { api } = await boot({ workspaces: [{ id: 'settings-project', path: dir, title: 'settings-project' }] })
    await api.saveSettings({ scope: 'global', values: JSON.stringify({ agentLoadDefault: '2', autoAssignRole: 'none' }) })
    assert.equal(api.config.agentLoadDefault, 2)
    assert.equal(api.config.autoAssignRole, null)

    const saved = await api.saveSettings({
      scope: 'project',
      workspace: dir,
      values: JSON.stringify({ agentLoadDefault: '5', maxDepth: '9' }),
      revision: (await api.settings({ workspace: dir })).project.revision,
    })
    assert.equal(saved.project.values.agentLoadDefault, 5)
    assert.equal(saved.project.values.maxDepth, undefined, 'global-only fields never land in a project file')
    assert.equal(saved.project.file, file)
    // Only the value that differs from the global layer is written.
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).settings, { agentLoadDefault: 5 })

    const view = await api.settings({ workspace: dir })
    assert.equal(view.project.exists, true)
    assert.equal(view.project.values.agentLoadDefault, 5)

    // Saving the inherited value clears overrides while retaining the settings file.
    await api.saveSettings({ scope: 'project', workspace: dir, values: JSON.stringify({ agentLoadDefault: '2' }), revision: view.project.revision })
    assert.equal(existsSync(file), true)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).settings, {})

    // Live config comes back with the global layer, not the project one.
    await api.saveSettings({ scope: 'global', values: JSON.stringify({ autoAssignRole: 'auto' }) })
    assert.equal(api.config.autoAssignRole, undefined)
  } finally {
    // The fixture owns this directory until all plugin instances are disposed.
  }
})

test('the settings tab turns development mode on without a restart', async () => {
  const { api } = await boot()
  assert.equal(api.status().dev, false, 'a fresh install never shows the restart button')

  await api.saveSettings({ scope: 'global', values: JSON.stringify({ devMode: 'true' }) })
  assert.equal(api.config.devMode, true)
  assert.equal(api.status().dev, true)

  // The switch is what the restart gate reads: with it on, only an in-flight
  // restart may refuse, and that refusal must not spawn a second process.
  api.runtime.restarting = true
  assert.deepEqual(api.restartHost(0), { restarted: false, reason: 'already-restarting' })

  await api.saveSettings({ scope: 'global', values: JSON.stringify({ devMode: 'false' }) })
  assert.equal(api.status().dev, false)
  assert.deepEqual(api.restartHost(0), { restarted: false, reason: 'not-dev' })
})

test('the settings tab reads the host preset roster for its single-choice field', async () => {
  const { api } = await boot()
  const view = await api.settings({})
  assert.deepEqual(view.presets.map(preset => preset.id), ['standard', 'mini'], 'the preset field must offer real presets, not free text')
  assert.equal(view.presets[0].name, 'Standard')
})

test('a project can opt out of auto-assignment without changing the global default', async () => {
  const dir = join(fixture().root, 'settings-scope')
  mkdirSync(dir)
  try {
    const workspaces = [{ id: 'ws-scope', path: dir, title: 'scope' }, { id: 'ws-here', path: fixture().root, title: 'here' }]
    const { api } = await boot({
      workspaces,
      config: { cwd: fixture().root, autoAssignRole: 'steward', agentLoadDefault: 1 },
    })
    await api.saveSettings({ scope: 'project', workspace: dir, values: JSON.stringify({ autoAssignRole: 'none' }), revision: (await api.settings({ workspace: dir })).project.revision })
    assert.equal((await api.settings({ workspace: dir })).project.values.autoAssignRole, 'none')

    const parked = await api.createIssue({ title: 'project parked', workspace: dir })
    assert.equal(parked.state, 'pool')
    assert.equal(parked.assignee, null)

    // The same board still claims requirements outside that project.
    const claimed = await api.createIssue({ title: 'global claimed', workspace: fixture().root })
    assert.notEqual(claimed.state, 'pool')
    assert.equal(api.getIssue(parked.id).assignee, null, 'the project opt-out keeps its own requirement parked')
  } finally {
    // The fixture owns this directory until all plugin instances are disposed.
  }
})

test('a host that is not a linked checkout refuses to restart itself', async () => {
  const { api } = await boot({ config: { devMode: false } })
  assert.equal(api.status().dev, false)
  // The guard has to answer, not spawn: a test process must never relaunch.
  assert.deepEqual(api.restartHost(0), { restarted: false, reason: 'not-dev' })
})

test('a restart already in flight is never queued twice', async () => {
  const { api } = await boot({ config: { devMode: true } })
  assert.equal(api.status().dev, true)
  api.runtime.restarting = true
  assert.deepEqual(api.restartHost(3080), { restarted: false, reason: 'already-restarting' })
})

test('a development host reports the toggle the panel draws the button from', async () => {
  const off = await boot({ config: { devMode: false } })
  assert.equal(off.api.status().dev, false)
  await off.dispose()
  const on = await boot({ config: { devMode: true } })
  assert.equal(on.api.status().dev, true)
})

test('the settings RPC lists the review, CI and worktree knobs with their control data', async () => {
  const { api } = await boot({ config: { autoReviewer: 'verifier' } })
  const view = await api.settings({})
  const fields = Object.fromEntries(view.fields.map(field => [field.key, field]))
  for (const key of ['autoReviewer', 'humanFinalAcceptance', 'reviewerDifferentModel', 'requireCiPass', 'worktreeMode']) assert.ok(fields[key], key)
  assert.deepEqual(fields.worktreeMode.options, ['off', 'per-issue'])
  assert.equal(fields.requireCiPass.kind, 'bool')
  assert.equal(view.global.autoReviewer, 'verifier')
  // A save from a panel that does not send the field yet keeps it; "none" turns it off.
  await api.saveSettings({ scope: 'global', values: JSON.stringify({ requireCiPass: 'true' }) })
  await api.saveSettings({ scope: 'global', values: JSON.stringify({ reliveLimit: '4' }) })
  assert.equal(api.config.requireCiPass, true)
  await api.saveSettings({ scope: 'global', values: JSON.stringify({ autoReviewer: 'none', requireCiPass: 'false' }) })
  assert.equal(api.config.autoReviewer, 'none')
  assert.equal(api.config.requireCiPass, false)
})

test('clearing a stored global setting restores the profile/default value immediately', async () => {
  const { api } = await boot({ config: { reliveLimit: 3 } })
  await api.saveSettings({ scope: 'global', values: JSON.stringify({ reliveLimit: '4' }) })
  assert.equal(api.config.reliveLimit, 4)
  const cleared = await api.saveSettings({ scope: 'global', values: JSON.stringify({ reliveLimit: '' }) })
  assert.equal(api.config.reliveLimit, 3, 'the live value falls back at once')
  assert.equal(cleared.global.reliveLimit, 3)
  assert.equal((await api.settings({})).global.reliveLimit, 3)
})
