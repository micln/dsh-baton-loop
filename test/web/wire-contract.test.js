import assert from 'node:assert/strict'
import test from 'node:test'
import { WORKBENCH_INVOCATIONS, WORKBENCH_REMOTE, WORKBENCH_SPEC } from '../../src/host/wire.js'
import { client, memoryStorage } from '../helpers/wire-fixture.js'

test('the client bundle registers the package id and exposes core', () => {
  assert.equal(client.name, 'workbench')
  assert.deepEqual(client.inject, ['slots', 'locale', 'remote'])
  assert.equal(typeof client.apply, 'function')
  assert.equal(typeof client.core.reduceUi, 'function')
})

test('the client spec mirror matches the host spec field for field', () => {
  assert.deepEqual(client.core.SPEC, WORKBENCH_SPEC, 'client.js mirrors wire.js; edit both')
  assert.equal(client.core.REMOTE.package, WORKBENCH_REMOTE.package)
})

test('bot RPCs retain legacy descriptors for hot-reloaded clients', () => {
  const methods = new Map(WORKBENCH_INVOCATIONS.map(item => [item.method, item]))
  for (const name of ['bots', 'botSave', 'botDelete', 'botBind', 'roles', 'roleSave', 'roleDelete', 'roleBind']) {
    assert.ok(methods.has(name), `${name} is available`)
  }
  assert.deepEqual(methods.get('botBind').parameters.map(item => item.name), ['sessionId', 'botId'])
  assert.deepEqual(methods.get('roleBind').parameters.map(item => item.name), ['sessionId', 'roleId'])
  for (const name of ['botSave', 'roleSave']) {
    assert.deepEqual(methods.get(name).parameters.map(item => item.name).slice(-5), ['mcp', 'skills', 'disabled', 'scope', 'workspace'])
  }
  assert.deepEqual(methods.get('mcpServers').parameters.map(item => item.name), [])
})

test('bot RPC falls back only when the gateway rejects before invocation', async () => {
  const calls = []
  const remote = {
    botSave: (...args) => { calls.push(['bot', ...args]); return { ok: true, value: { bot: { id: 'x' } } } },
    roleSave: (...args) => { calls.push(['role', ...args]); return { ok: true, value: { role: { id: 'x' } } } },
  }
  assert.deepEqual(await client.core.botRpc(remote, 'botSave', 'roleSave', 'x'), { bot: { id: 'x' } })
  assert.deepEqual(calls, [['bot', 'x']])
  calls.length = 0
  remote.botSave = () => ({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'typert gateway: workbench/botSave: no active Remote method exports this endpoint' } })
  assert.deepEqual(await client.core.botRpc(remote, 'botSave', 'roleSave', 'x'), { role: { id: 'x' } })
  assert.deepEqual(calls, [['role', 'x']])
  calls.length = 0
  remote.botSave = () => { throw new Error('network failure') }
  await assert.rejects(client.core.botRpc(remote, 'botSave', 'roleSave', 'x'), /network failure/)
  assert.deepEqual(calls, [], 'uncertain write outcomes must not retry')
  remote.botSave = () => ({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'an unrelated failure' } })
  await assert.rejects(client.core.botRpc(remote, 'botSave', 'roleSave', 'x'), /unrelated failure/)
  assert.deepEqual(calls, [], 'only a verified gateway missing-endpoint error is safe to retry')
  delete remote.botSave
  await client.core.botRpc(remote, 'botSave', 'roleSave', 'x')
  assert.deepEqual(calls, [['role', 'x']])
})

test('project settings save uses its loaded revision and fails closed with an old host', async () => {
  const core = client.core
  const t = key => key
  const saveArgs = []
  const remote = {
    settings: () => ({ global: {}, project: { values: {}, revision: 'r1' } }),
    saveSettings: (...args) => { saveArgs.push(args); return { global: {}, project: { values: {}, revision: 'r2' } } },
  }
  await core.loadSettings(remote, t, '/project')
  core.panel.set({ settingsDraft: { agentLoadDefault: 4 } })
  // Save's post-save refresh is best-effort and irrelevant to this contract.
  await core.saveSettings(remote, t)
  assert.deepEqual(saveArgs[0], ['project', '/project', '{"agentLoadDefault":4}', 'r1'])
  assert.equal(core.panel.get().settings.project.revision, 'r2')
  remote.settings = () => ({ global: {}, project: { values: {} } })
  await core.loadSettings(remote, t, '/project')
  assert.equal(await core.saveSettings(remote, t), false)
  assert.equal(saveArgs.length, 1)
  assert.equal(core.panel.get().settingsError, 'settingsNeedsRestart')
  remote.settings = () => ({ global: {}, project: { values: {}, revision: 'r3' } })
  remote.saveSettings = (...args) => { saveArgs.push(args); return { ok: false, error: { code: 'gateway/arguments-invalid', message: 'unexpected "revision"' } } }
  await core.loadSettings(remote, t, '/project')
  assert.equal(await core.saveSettings(remote, t), false)
  assert.equal(saveArgs.length, 2, 'do not retry a legacy write')
  assert.equal(core.panel.get().settingsError, 'settingsNeedsRestart')
  remote.settings = () => ({ global: { autoAssignRole: 'none' }, project: { values: {}, revision: 'project-and-global-r1' } })
  remote.saveSettings = (...args) => { saveArgs.push(args); throw new Error('settings changed; reload settings') }
  await core.loadSettings(remote, t, '/project')
  core.panel.set({ settingsDraft: { autoAssignRole: 'none', agentLoadDefault: 4 } })
  assert.equal(await core.saveSettings(remote, t), false)
  assert.equal(saveArgs.at(-1)[3], 'project-and-global-r1')
  assert.deepEqual(core.panel.get().settingsDraft, { autoAssignRole: 'none', agentLoadDefault: 4 }, 'conflict retains the draft for review')
  assert.match(core.panel.get().settingsError, /reload settings/)
})

test('legacy bot tool policies remain selected and unknown denies survive edits', () => {
  const tools = ['baton_bot_list', 'baton_bot_save', 'bash']
  assert.deepEqual(client.core.selectedTools({ deny: ['wb_role_save'] }, tools), ['baton_bot_list', 'bash'])
  assert.deepEqual(client.core.selectedTools({ allow: ['wb_role_list'] }, tools), ['baton_bot_list'])
  assert.deepEqual(client.core.deniedTools({ allow: ['baton_bot_list', 'bash'], deny: ['wb_role_save', 'future_tool'] }, tools), ['future_tool', 'baton_bot_save'])
  assert.deepEqual(client.core.selectedTools({ deny: ['__proto__'] }, ['constructor', '__proto__']), ['constructor'])
})

test('bot editor preserves untouched allow and deny policies through drafts and unavailable catalogs', () => {
  const { roleDraftPolicy, changeRoleTools, roleSavePolicy, persistRoleDraft, readRoleDraft } = client.core
  const role = { id: 'bot', allow: ['wb_role_save'], deny: ['legacy_unknown'] }
  const draft = { id: 'bot', name: 'Before', ...roleDraftPolicy(role, ['baton_bot_save', 'bash']) }
  assert.deepEqual(roleSavePolicy({ ...draft, name: 'After' }, [], [role]), { allow: ['wb_role_save'], deny: ['legacy_unknown'] })
  assert.deepEqual(roleSavePolicy(draft, ['baton_bot_save', 'bash', 'future'], [role]), { allow: ['wb_role_save'], deny: ['legacy_unknown'] })
  const storage = memoryStorage()
  persistRoleDraft(storage, draft)
  const restored = readRoleDraft(storage)
  assert.deepEqual(roleSavePolicy(restored, [], [role]), { allow: ['wb_role_save'], deny: ['legacy_unknown'] })
  const changed = changeRoleTools(draft, ['baton_bot_save', 'bash'], ['baton_bot_save', 'bash'])
  assert.deepEqual(roleSavePolicy(changed, ['baton_bot_save', 'bash'], [role]), { allow: ['wb_role_save', 'bash'], deny: ['legacy_unknown'] })
  const empty = changeRoleTools(draft, [], ['baton_bot_save', 'bash'])
  assert.deepEqual(roleSavePolicy(empty, ['baton_bot_save', 'bash'], [role]), { error: 'rolePolicyEmptyAllow' })
  const unknownRole = { id: 'bot', allow: ['wb_role_save', 'future_tool'], deny: [] }
  const unknownDraft = { id: 'bot', ...roleDraftPolicy(unknownRole, ['baton_bot_save', 'bash']) }
  const unknownChanged = changeRoleTools(unknownDraft, ['bash'], ['baton_bot_save', 'bash'])
  assert.deepEqual(roleSavePolicy(unknownChanged, ['baton_bot_save', 'bash'], [unknownRole]), { allow: ['future_tool', 'bash'], deny: [] })
  const saved = { id: 'bot', allow: ['wb_role_save', 'bash'], deny: ['legacy_unknown'] }
  const rebased = client.core.rebaseSavedRoleDraft(changed, saved, ['baton_bot_save', 'bash'])
  assert.deepEqual(roleSavePolicy(rebased, ['baton_bot_save', 'bash'], [saved]), { allow: saved.allow, deny: saved.deny }, 'a second save uses the successful response as its baseline')
  assert.equal(client.core.rebaseSavedRoleDraft(changed, { id: 'other', allow: [], deny: [] }, []), changed)
  assert.deepEqual(roleSavePolicy(changed, [], [role]), { error: 'rolePolicyReload' })
  assert.deepEqual(roleSavePolicy(changed, ['baton_bot_save', 'bash', 'future'], [role]), { error: 'rolePolicyReload' }, 'catalog changes must not implicitly change policy')
  persistRoleDraft(storage, changed)
  assert.deepEqual(roleSavePolicy(readRoleDraft(storage), [], [role]), { error: 'rolePolicyReload' })
  assert.deepEqual(roleSavePolicy({ id: 'bot', allow: [], deny: [] }, [], [role]), { error: 'rolePolicyExisting' })
  assert.deepEqual(roleSavePolicy({ ...draft, id: 'other' }, [], [role]), { error: 'rolePolicyReload' })
  assert.deepEqual(roleSavePolicy(draft, [], []), { error: 'rolePolicyReload' }, 'deleted or not yet loaded bots are never recreated silently')
  assert.deepEqual(roleSavePolicy(draft, [], [{ ...role, deny: ['new_policy'] }]), { error: 'rolePolicyReload' })
  const unrestricted = { id: 'new', ...roleDraftPolicy(null, []) }
  assert.deepEqual(roleSavePolicy(unrestricted, [], []), { allow: [], deny: [] })
  const newChanged = changeRoleTools({ id: 'new', ...roleDraftPolicy(null, ['bash', 'read']) }, ['read'], ['bash', 'read'])
  assert.deepEqual(roleSavePolicy(newChanged, ['bash', 'read'], []), { allow: [], deny: ['bash'] })
  assert.deepEqual(roleSavePolicy(newChanged, [], []), { error: 'rolePolicyReload' })
  assert.equal(changeRoleTools(draft, [...draft.allow]), draft, 'a no-op selection preserves the original policy')
})

test('delayed bot deletion preserves later edits, selection and HMR drafts', async () => {
  const { panel, removeRoleDraft, readRoleDraft, ROLE_DRAFT_KEY } = client.core
  const storage = memoryStorage()
  globalThis.window.localStorage = storage
  const t = key => key
  try {
    for (const kind of ['edit', 'switch', 'hmr', 'unchanged']) {
      const original = { id: 'bot', name: 'Original', prompt: '', ...client.core.roleDraftPolicy({ id: 'bot' }, []) }
      panel.set({ roleId: 'bot', roleDraft: original })
      let resolve
      const remote = { botDelete: () => new Promise(done => { resolve = done }) }
      const pending = removeRoleDraft(remote, t, original)
      if (kind === 'edit') panel.set({ roleDraft: { ...original, name: 'New text' } })
      if (kind === 'switch') panel.set({ roleId: 'other', roleDraft: { ...original, id: 'other', name: 'Other bot' } })
      if (kind === 'hmr') client.core.persistRoleDraft(storage, { ...original, name: 'New HMR copy' })
      resolve({ removed: true })
      await pending
      if (kind === 'edit') assert.equal(panel.get().roleDraft.name, 'New text')
      if (kind === 'switch') assert.equal(panel.get().roleId, 'other')
      if (kind === 'edit' || kind === 'switch') assert.equal(readRoleDraft(storage).name, panel.get().roleDraft.name)
      if (kind === 'hmr') assert.equal(readRoleDraft(storage).name, 'New HMR copy')
      if (kind === 'unchanged') {
        assert.equal(panel.get().roleId, '')
        assert.equal(storage.getItem(ROLE_DRAFT_KEY), null)
      }
    }
  } finally {
    delete globalThis.window.localStorage
  }
})

test('unavailable sessions show their origin without inventing one', () => {
  const t = key => ({ sessionOrigin: 'Origin: {origin}', sessionOriginUnknown: 'unknown' })[key]
  assert.equal(client.core.unavailableSessionOrigin(t, { leadSessionId: 's', sessionOrigin: 'alice@host#dsh' }, undefined), 'Origin: alice@host#dsh')
  assert.equal(client.core.unavailableSessionOrigin(t, { leadSessionId: 's' }, undefined), 'Origin: unknown')
  assert.equal(client.core.unavailableSessionOrigin(t, { leadSessionId: 's' }, 'idle'), null)
  assert.equal(client.core.unavailableSessionOrigin(t, {}, undefined), null)
})

test('every invocation takes positional arguments, one per declared parameter', () => {
  for (const descriptor of WORKBENCH_INVOCATIONS) {
    assert.equal(descriptor.invocation.kind, 'direct')
    for (const parameter of descriptor.parameters) {
      assert.equal(parameter.source, 'json')
      assert.equal(parameter.wire, parameter.name)
      assert.ok(parameter.codec.typeSymbol.startsWith(`dsh-baton-loop/types#${descriptor.method}.`),
        `${descriptor.method}/${parameter.name} needs a unique type symbol`)
    }
    assert.equal(descriptor.result.typeSymbol, `dsh-baton-loop/types#${descriptor.method}.result`)
  }
  const symbols = WORKBENCH_INVOCATIONS.flatMap(descriptor => [
    ...descriptor.parameters.map(parameter => parameter.codec.typeSymbol),
    descriptor.result.typeSymbol,
  ])
  assert.equal(new Set(symbols).size, symbols.length, 'type symbols must be unique')
})

test('descriptor drift is reported, not silently ignored', () => {
  assert.equal(client.core.descriptorDrift(WORKBENCH_INVOCATIONS), null)
  const drifted = WORKBENCH_INVOCATIONS.slice(0, 2)
  const report = client.core.descriptorDrift(drifted)
  assert.notEqual(report, null)
  assert.equal(report.theirs.length, 2)
  assert.equal(client.core.descriptorDrift([]), null, 'an unpublished list is not drift')
  assert.equal(client.core.descriptorDrift(undefined), null)
})

test('bot MCP and skills selections use null for all and an array for a whitelist', () => {
  const { roleDraftPolicy, selectedAccess, roleAccessNext, roleAccessChanged, sameAccess, staleAccessSignature, persistRoleDraft, readRoleDraft } = client.core
  const catalog = ['alpha', 'beta', 'gamma']
  assert.deepEqual(selectedAccess(null, catalog), catalog, 'null ticks every item')
  assert.deepEqual(selectedAccess(['gamma', 'unknown'], catalog), ['gamma'])
  assert.deepEqual(roleAccessNext({ mcp: null }, 'mcp', catalog, ['alpha']), ['alpha'])
  assert.equal(roleAccessNext({ mcp: null }, 'mcp', catalog, [...catalog]), null, 'all visible ticked with no hidden names means unrestricted')
  assert.deepEqual(roleAccessNext({ mcp: ['legacy'] }, 'mcp', catalog, []), ['legacy'], 'names outside the catalog are preserved')
  assert.deepEqual(roleAccessNext({ mcp: ['alpha'] }, 'mcp', catalog, ['alpha', 'beta', 'gamma']), null)
  assert.deepEqual(roleAccessNext({ mcp: ['alpha'] }, 'mcp', catalog, ['alpha']), ['alpha'])
  assert.deepEqual(roleAccessNext({ skills: null }, 'skills', catalog, []), [], 'unticking everything is an explicit empty whitelist')

  const role = { id: 'dev', mcp: ['alpha'], skills: null }
  const draft = { id: 'dev', ...roleDraftPolicy(role, []) }
  assert.deepEqual(draft.mcp, ['alpha'])
  assert.equal(draft.skills, null)
  assert.equal(roleAccessChanged(draft), false)
  assert.equal(roleAccessChanged({ ...draft, mcp: ['beta'] }), true)
  assert.equal(roleAccessChanged({ ...draft, skills: [] }), true, 'null to empty is a real change')
  assert.equal(roleAccessChanged({ id: 'new', mcp: undefined, skills: undefined }), false)
  assert.equal(sameAccess(['b', 'a'], ['a', 'b']), true)
  assert.equal(sameAccess(null, []), false)
  assert.equal(staleAccessSignature(new Error('gateway/arguments-invalid: unexpected "mcp"')), true)
  assert.equal(staleAccessSignature(new Error('gateway/arguments-invalid: unexpected "skills"')), true)
  assert.equal(staleAccessSignature(new Error('gateway/arguments-invalid: unexpected "autoAssign"')), false)
  assert.equal(client.core.staleScopeSignature(new Error('gateway/arguments-invalid: unexpected "disabled"')), true)
  assert.equal(client.core.staleScopeSignature(new Error('gateway/arguments-invalid: unexpected "scope"')), true)
  assert.equal(client.core.staleScopeSignature(new Error('gateway/arguments-invalid: unexpected "workspace"')), true)
  assert.equal(client.core.staleScopeSignature(new Error('gateway/arguments-invalid: unexpected "mcp"')), false)
  assert.equal(client.core.roleScopeChanged({ scope: 'global', workspace: '', disabled: false }), false)
  assert.equal(client.core.roleScopeChanged({ scope: 'global', workspace: '', disabled: true }), true)
  assert.equal(client.core.roleScopeChanged({ scope: 'project', workspace: 'ws', disabled: false }), true)

  const storage = memoryStorage()
  persistRoleDraft(storage, draft)
  const restored = readRoleDraft(storage)
  assert.deepEqual(restored.mcp, ['alpha'])
  assert.equal(restored.skills, null)
  assert.deepEqual(restored.originalAccess, { mcp: ['alpha'], skills: null })
  assert.equal(roleAccessChanged(restored), false)
})

test('a role draft remembers its scope and disabled state across a bundle reload', () => {
  const { persistRoleDraft, readRoleDraft } = client.core
  const storage = memoryStorage()
  persistRoleDraft(storage, { id: 'bot-a', name: 'A', prompt: 'x', scope: 'project', workspace: 'ws-a', disabled: true })
  const restored = readRoleDraft(storage)
  assert.equal(restored.scope, 'project')
  assert.equal(restored.workspace, 'ws-a')
  assert.equal(restored.disabled, true)
  // A draft from before these fields existed still reads as a global, enabled bot.
  persistRoleDraft(storage, { id: 'bot-b', name: 'B', prompt: 'x' })
  const legacy = readRoleDraft(storage)
  assert.equal(legacy.scope, 'global')
  assert.equal(legacy.workspace, '')
  assert.equal(legacy.disabled, false)
  // A blank new draft with only a chosen project still survives (scope is a choice).
  const onlyScope = { id: 'bot-c', name: '', prompt: '', scope: 'project', workspace: 'ws-a', disabled: false }
  persistRoleDraft(storage, onlyScope)
  assert.equal(readRoleDraft(storage).workspace, 'ws-a')
})
