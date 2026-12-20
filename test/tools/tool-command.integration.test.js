import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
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

async function boot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-tool-command-')))
  const disposers = []
  const tools = new Map()
  const registry = { list: () => [{ id: 'project', title: 'project', path: root }] }
  const ctx = {
    storageDomain: storage(), agents: { list: () => [], get() {} },
    tools: { register: definition => tools.set(definition.name, definition) },
    get: name => name === 'workspaceRegistry' ? registry : undefined,
    effect: callback => { disposers.push(callback()) }, provide() {}, set() {}, inject() {}, on() {}, logger: { error() {} },
  }
  const app = apply(ctx, { cwd: root, domainLockPath: join(root, 'domain.lock'), autoAssignRole: null, reliveSweepMs: 0 }, { storageDomain: ctx.storageDomain })
  t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.(); rmSync(root, { recursive: true, force: true }) })
  for (let i = 0; i < 200 && !app.runtime.status.ready && !app.runtime.status.bootError; i++) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(app.runtime.status.ready, true, app.runtime.status.bootError)
  const exec = { agent: { id: 'agent', session: { id: 'session', header: { cwd: root } } } }
  const run = (name, args) => tools.get(name).execute(args, exec)
  // The test host has no live agents; give the requirement the exec session as
  // its lead so the submit tool's lead-only guard can be exercised.
  const attachLead = async issueId => {
    await app.emit({
      source: 'tool',
      type: 'issue.started',
      partition: `issue:${issueId}`,
      subject: { kind: 'issue', id: issueId },
      payload: { issueId, sessionId: 'session', assignee: 'steward', phase: 'dev' },
    })
    await app.api.pumpNow()
  }
  return { app, run, attachLead, tools }
}

test('repeated tool unblock commands apply again with the same arguments', async t => {
  const { app, run } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'repeat' })
  const block = () => run('baton_issue_block', { issueId, reason: 'waiting' })
  const unblock = () => run('baton_issue_unblock', { issueId, note: 'resolved' })
  const firstBlock = await block()
  assert.equal(app.api.getIssue(issueId).state, 'blocked')
  const firstUnblock = await unblock()
  assert.equal(app.api.getIssue(issueId).state, 'ready')
  const secondBlock = await run('baton_issue_block', { issueId, reason: 'waiting again' })
  assert.equal(app.api.getIssue(issueId).state, 'blocked')
  assert.notEqual(secondBlock.eventId, firstBlock.eventId)
  const secondUnblock = await unblock()
  assert.equal(app.api.getIssue(issueId).state, 'ready')
  assert.notEqual(secondUnblock.eventId, firstUnblock.eventId)
})

test('the same tool block command applies again after unblocking', async t => {
  const { app, run } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'reblock' })
  const args = { issueId, reason: 'waiting' }
  const first = await run('baton_issue_block', args)
  assert.equal(app.api.getIssue(issueId).state, 'blocked')
  await run('baton_issue_unblock', { issueId })
  assert.equal(app.api.getIssue(issueId).state, 'ready')
  const second = await run('baton_issue_block', args)
  assert.equal(app.api.getIssue(issueId).state, 'blocked')
  assert.notEqual(second.eventId, first.eventId)
})

test('the same tool submit command applies again after rejection', async t => {
  const { app, run, attachLead } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'resubmit' })
  await attachLead(issueId)
  assert.equal(app.api.getIssue(issueId).state, 'in_progress')
  const args = { issueId, summary: 'finished' }
  const first = await run('baton_issue_submit', args)
  assert.equal(app.api.getIssue(issueId).state, 'awaiting_acceptance')
  await run('baton_issue_review', { issueId, verdict: 'reject' })
  assert.equal(app.api.getIssue(issueId).state, 'in_progress')
  const second = await run('baton_issue_submit', args)
  assert.equal(app.api.getIssue(issueId).state, 'awaiting_acceptance')
  assert.notEqual(second.eventId, first.eventId)
})

test('tool command events still obey invalid transition guards', async t => {
  const { app, run, attachLead } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'guard' })
  await assert.rejects(run('baton_issue_submit', { issueId, summary: 'too soon' }), /has no lead session/)
  assert.equal(app.api.getIssue(issueId).state, 'pool')
  await attachLead(issueId)
  await run('baton_issue_block', { issueId, reason: 'waiting' })
  await run('baton_issue_submit', { issueId, summary: 'still blocked' })
  assert.equal(app.api.getIssue(issueId).state, 'blocked')
  await run('baton_issue_unblock', { issueId })
  assert.equal(app.api.getIssue(issueId).state, 'in_progress')
  await run('baton_issue_unblock', { issueId })
  assert.equal(app.api.getIssue(issueId).state, 'in_progress')
  await assert.rejects(run('baton_issue_block', { issueId: 'missing', reason: 'invalid' }), /project unavailable or invalid|issue not found/)
})

test('raw tool emissions retain both fallback and explicit idempotency semantics', async t => {
  const { run } = await boot(t)
  const args = { type: 'external.received', partition: 'external:test', payload: { body: 'same' } }
  const first = await run('baton_bus_emit', args)
  const second = await run('baton_bus_emit', args)
  assert.equal(first.duplicate, false)
  assert.equal(second.duplicate, true)
  assert.equal(second.eventId, first.eventId)
  const keyed = { ...args, dedupeKey: 'caller-key' }
  const third = await run('baton_bus_emit', keyed)
  const fourth = await run('baton_bus_emit', keyed)
  assert.equal(third.duplicate, false)
  assert.equal(fourth.duplicate, true)
  assert.equal(fourth.eventId, third.eventId)
})

test('raw tool emissions cannot inject built-in lifecycle events', async t => {
  const { app, run } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'guarded' })
  for (const type of ['issue.state_changed', 'issue.reviewed', 'task.dispatched', 'issue.submitted']) {
    await assert.rejects(
      run('baton_bus_emit', { type, partition: `issue:${issueId}`, payload: { issueId, state: 'accepted', verdict: 'accept' } }),
      /raw entry cannot emit built-in lifecycle event/,
    )
  }
  assert.equal(app.api.getIssue(issueId).state, 'pool')
})

test('issue list and comment schemas expose the current states plus legacy aliases', async t => {
  const { app, run, tools } = await boot(t)
  const expected = ['pool', 'ready', 'in_progress', 'blocked', 'awaiting_acceptance', 'accepted', 'closed', 'open', 'done']
  for (const name of ['baton_issue_list', 'baton_issue_comment']) {
    const states = tools.get(name).parameters.properties.state.enum
    for (const state of expected) assert.ok(states.includes(state), `${name} accepts ${state}`)
  }
  const { issueId } = await run('baton_issue_create', { title: 'state filter' })
  assert.equal(app.api.getIssue(issueId).state, 'pool')
  const listed = await run('baton_issue_list', { state: 'pool' })
  assert.deepEqual(listed.items.map(item => item.id), [issueId])
})

test('tool unblock resets the spent wake budget like the panel path', async t => {
  const { app, run } = await boot(t)
  const { issueId } = await run('baton_issue_create', { title: 'budget reset' })
  await run('baton_issue_block', { issueId, reason: 'waiting' })
  app.runtime.store.put('meta', `budget:${issueId}`, { value: 99 })
  await run('baton_issue_unblock', { issueId, note: 'fixed' })
  assert.equal(app.runtime.store.get('meta', `budget:${issueId}`)?.value, 0)
})
