import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../../src/index.js'

function storage() {
  const tables = new Map()
  return { async open(spec) {
    for (const name of Object.keys(spec.tables)) if (!tables.has(name)) {
      const rows = new Map()
      tables.set(name, { get: key => rows.get(key), put: async (key, value) => { rows.set(key, value) }, delete: async key => rows.delete(key), entries: () => rows.entries(), keys: () => rows.keys() })
    }
    return { table: name => tables.get(name), close: async () => {} }
  } }
}

async function boot(root, domain = storage(), options = {}) {
  const disposers = []
  const tools = new Map()
  const registry = { list: () => options.workspaces ?? [{ id: 'project', title: 'project', path: root }] }
  const ctx = {
    storageDomain: domain, agents: { list: () => [], get: id => options.agents?.get(id) },
    tools: { register: definition => tools.set(definition.name, definition) },
    get: name => name === 'workspaceRegistry' ? registry : undefined,
    effect: callback => { disposers.push(callback()) }, provide() {}, set() {},
    inject() {}, on() {}, logger: { error() {} },
  }
  const instance = apply(ctx, { cwd: root, domainLockPath: options.lockPath ?? join(realpathSync(root), `domain-${Math.random().toString(16).slice(2)}.lock`), autoAssignRole: null, reliveSweepMs: 0 }, { storageDomain: ctx.storageDomain })
  for (let i = 0; i < 200 && !instance.runtime.status.ready && !instance.runtime.status.bootError; i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(instance.runtime.status.ready, true, instance.runtime.status.bootError)
  return { ...instance, tools, async dispose() { for (const fn of disposers.reverse()) await fn?.() } }
}

test('project snapshots remain authoritative, external edits and invalid files are handled', async t => {
  const root = mkdtempSync(join(tmpdir(), 'baton-integration-'))
  const app = await boot(root)
  t.after(async () => { await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  const tool = app.tools.get('baton_issue_create')
  const created = await tool.execute({ title: 'one' }, { agent: { id: 'human', session: { id: 'human', header: { cwd: root } } } })
  assert.match(created.issueId, /^issue-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  const file = join(root, '.baton', 'issues', `${created.issueId}.json`)
  const doc = JSON.parse(readFileSync(file, 'utf8'))
  doc.record.title = 'edited externally'
  writeFileSync(file, JSON.stringify(doc))
  assert.equal(app.api.getIssue(created.issueId).title, 'edited externally')
  writeFileSync(file, '{invalid')
  assert.equal(app.api.getIssue(created.issueId).title, 'edited externally')
  await assert.rejects(app.api.assignIssue({ issueId: created.issueId, assignee: 'steward' }), /project unavailable or invalid/)
  unlinkSync(file)
  assert.equal(app.api.getIssue(created.issueId), undefined)
  await app.api.saveSettings({ scope: 'global', values: { autoAssignRole: 'auto' } })
  const settings = await app.api.settings({ workspace: 'project' })
  await app.api.saveSettings({ scope: 'global', values: { autoAssignRole: 'none' } })
  await assert.rejects(app.api.saveSettings({ scope: 'project', workspace: 'project', values: { autoAssignRole: 'auto' }, revision: settings.project.revision }), /settings changed; reload/)
  assert.equal((await app.api.settings({ workspace: 'project' })).project.exists, false)
})

test('unused registered workspaces remain untouched until their first write', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-lazy-')))
  const first = join(root, 'first'), second = join(root, 'second')
  mkdirSync(first); mkdirSync(second)
  const app = await boot(first, storage(), { lockPath: join(root, 'domain.lock'), workspaces: [{ id: 'first', path: first }, { id: 'second', path: second }] })
  t.after(async () => { await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  assert.deepEqual(app.api.listIssues(), [])
  const settings = await app.api.settings({ workspace: 'first' })
  assert.equal(settings.project.exists, false)
  await app.api.pumpNow()
  assert.equal(existsSync(join(first, '.baton')), false)
  assert.equal(existsSync(join(second, '.baton')), false)
  const issue = await app.api.createIssue({ title: 'first write', workspace: 'first', autoAssign: false })
  assert.equal(issue.title, 'first write')
  assert.ok(existsSync(join(first, '.baton', 'owner.lock')))
  assert.equal(existsSync(join(second, '.baton')), false)
  const otherSettings = await app.api.settings({ workspace: 'second' })
  await app.api.saveSettings({ scope: 'project', workspace: 'second', values: { agentLoadDefault: 4 }, revision: otherSettings.project.revision })
  assert.ok(existsSync(join(second, '.baton', 'owner.lock')))
  assert.equal(JSON.parse(readFileSync(join(second, '.baton', 'settings.json'), 'utf8')).settings.agentLoadDefault, 4)
})

test('another process owner prevents project access until it exits', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-owner-')))
  const app = await boot(root)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { ProjectFiles } from ${JSON.stringify(new URL('../../src/storage/project-files.js', import.meta.url).href)}
    const files = new ProjectFiles(process.argv[1]); files.acquireProjectOwner()
    console.log('locked'); process.stdin.resume(); process.stdin.on('end', () => { files.releaseProjectOwner() })
  `, root], { stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(async () => { if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit') }; await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  const [chunk] = await once(child.stdout, 'data')
  assert.match(chunk.toString(), /locked/)
  await assert.rejects(app.api.createIssue({ title: 'not allowed', workspace: 'project' }), /project unavailable or invalid/)
  assert.match(app.runtime.status.lastProjectError, /owned/)
  child.stdin.end()
  const [code] = await once(child, 'exit')
  assert.equal(code, 0)
  const issue = await app.api.createIssue({ title: 'allowed', workspace: 'project', autoAssign: false })
  assert.equal(issue.title, 'allowed')
})

test('external projects are discovered under lifecycle ownership and invalid intent blocks writes', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-external-')))
  const app = await boot(root)
  t.after(async () => { await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  assert.equal(existsSync(join(root, '.baton')), false)
  mkdirSync(join(root, '.baton', 'issues'), { recursive: true })
  const record = { id: 'external', state: 'pool', title: 'external', body: '', labels: [], tasks: [], comments: [], wakeCount: 0, assignee: null, autoAssign: false }
  writeFileSync(join(root, '.baton', 'issues', 'external.json'), JSON.stringify({ version: 1, record }))
  writeFileSync(join(root, '.baton', 'settings.json'), JSON.stringify({ version: 1, settings: { agentLoadDefault: 7 } }))
  assert.equal(app.api.getIssue('external').title, 'external')
  assert.ok(existsSync(join(root, '.baton', 'owner.lock')))
  const settings = await app.api.settings({ workspace: 'project' })
  assert.equal(settings.project.values.agentLoadDefault, 7)
  writeFileSync(join(root, '.baton', 'intent.json'), '{broken')
  await assert.rejects(app.api.createIssue({ title: 'blocked', workspace: 'project' }), /project unavailable or invalid/)
  await assert.rejects(app.api.saveSettings({ scope: 'project', workspace: 'project', values: {}, revision: settings.project.revision }), /project unavailable or invalid/)
})

test('bot policies map legacy names and reapply after changes, failing closed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'baton-role-'))
  const seen = []
  const active = new Set()
  const agent = { id: 'agent', ctx: { tools: { restrict(filter) { seen.push(filter); if (filter.deny?.includes('bad')) throw new Error('bad policy'); active.add(filter); return () => active.delete(filter) } } } }
  const app = await boot(root, storage(), { agents: new Map([['agent', agent]]) })
  t.after(async () => { await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  app.api.saveRole({ id: 'a', allow: ['wb_role_list', 'baton_bot_list'] })
  app.api.bindRole('agent', 'a')
  assert.equal(app.api.applyRolePolicy('agent'), 'applied')
  assert.deepEqual(seen.at(-1), { allow: ['baton_bot_list'] })
  app.api.saveRole({ id: 'a', deny: ['wb_role_save', 'wb_role_bind'] })
  assert.equal(app.api.applyRolePolicy('agent'), 'applied')
  assert.deepEqual(seen.at(-1), { deny: ['baton_bot_save', 'baton_bot_bind'] })
  assert.equal(active.size, 1)
  app.api.saveRole({ id: 'b', deny: ['bad'] })
  assert.throws(() => app.api.bindRole('agent', 'b'), /policy application failed/)
  assert.equal(app.api.applyRolePolicy('agent'), 'failed')
  assert.equal(active.size, 1)
  app.api.bindRole('agent', null)
  assert.equal(app.api.applyRolePolicy('agent'), 'unbound')
  assert.equal(active.size, 0)
  app.api.bindRole('agent', 'a')
  assert.equal(active.size, 1)
  app.api.deleteRole('a')
  assert.equal(active.size, 0)
})

test('uncertain restriction disposal prevents later Baton policy approval', async t => {
  const root = mkdtempSync(join(tmpdir(), 'baton-role-dispose-'))
  const agent = { id: 'agent', ctx: { tools: { restrict() { return () => { throw new Error('dispose uncertain') } } } } }
  const app = await boot(root, storage(), { agents: new Map([['agent', agent]]) })
  t.after(async () => { await app.dispose(); rmSync(root, { recursive: true, force: true }) })
  app.api.saveRole({ id: 'a', deny: ['foo'] })
  app.api.bindRole('agent', 'a')
  assert.throws(() => app.api.bindRole('agent', null), /policy removal failed/)
  assert.equal(app.api.applyRolePolicy('agent'), 'failed')
})
