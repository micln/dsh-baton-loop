import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../../src/index.js'

function storage() {
  const tables = new Map()
  return { async open(spec) {
    for (const name of Object.keys(spec.tables)) if (!tables.has(name)) {
      const rows = new Map()
      tables.set(name, { get: key => rows.get(key), put: async (key, value) => rows.set(key, value), delete: async key => rows.delete(key), entries: () => rows.entries(), keys: () => rows.keys() })
    }
    return { table: name => tables.get(name), close: async () => {} }
  } }
}

test('inconsistent task references quarantine project and retain issue for inspection', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-reference-')))
  const disposers = []
  const registry = { list: () => [{ id: 'project', title: 'project', path: root }] }
  const ctx = { storageDomain: storage(), agents: { list: () => [], get() {} }, tools: { register() {} }, get: n => n === 'workspaceRegistry' ? registry : undefined, effect: fn => disposers.push(fn()), provide() {}, set() {}, inject() {}, on() {}, logger: { error() {} } }
  const app = apply(ctx, { cwd: root, domainLockPath: join(root, 'domain.lock'), autoAssignRole: null, reliveSweepMs: 0 }, { storageDomain: ctx.storageDomain })
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.(); rmSync(root, { recursive: true, force: true }) })
  for (let i = 0; i < 200 && !app.runtime.status.ready && !app.runtime.status.bootError; i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(app.runtime.status.ready, true, app.runtime.status.bootError)
  const issue = await app.api.createIssue({ title: 'issue', workspace: 'project', autoAssign: false })
  const dir = join(root, '.baton', 'tasks')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'task-orphan.json'), JSON.stringify({ version: 1, record: { id: 'task-orphan', issueId: 'other-issue', mode: 'reuse', prompt: 'x', state: 'queued' } }))
  assert.equal(app.api.getIssue(issue.id).title, 'issue')
  await assert.rejects(app.api.assignIssue({ issueId: issue.id, assignee: 'steward' }), /project unavailable or invalid/)
  assert.match(app.runtime.status.lastProjectError, /issue other-issue missing/)
})
