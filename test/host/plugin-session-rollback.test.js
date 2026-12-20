import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, boot, MAIN, fakeAgent, fakeWorkspaceRegistry, fixture } from '../helpers/plugin-fixture.js'

test('a preset failure rolls the session back and leaves the requirement ready', async t => {
  // Regression: mounting the preset happened before the Workspace attach, so a
  // failing preset left a session that was neither grouped nor able to work.
  const main = fakeAgent(MAIN)
  const agents = new Map([[MAIN, main]])
  // A workspace of its own: the fixture's main session lives in the fixture root
  // and must not be swept into the workspace under test.
  const project = join(fixture().root, 'project')
  const workspaces = fakeWorkspaceRegistry(project)
  let fail = true
  // Retrying a failed start is a queue concern (plugin-start-retry.test.js); drive
  // its cooldown with a fixed clock instead of sleeping 30 s.
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const { api } = await boot({
    agents,
    workspaces: [{ id: 'rollback', path: project, title: 'rollback' }],
    workspaceRegistry: workspaces.registry,
    mountPreset: async (_ctx, preset) => {
      if (fail) throw new Error(`Unknown agent preset: ${preset}`)
    },
  })

  const issueId = 'issue-preset-rollback'
  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, title: 'preset fails', body: '', by: 'human', bySessionId: 'human', cwd: project },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: `issue:${issueId}`,
    subject: { kind: 'issue', id: issueId },
    payload: { issueId, assignee: 'dev', by: 'human', bySessionId: 'human' },
  })
  await api.pumpNow()

  // Grouped first (attach), then rolled back: no member, no leftover agent.
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'ready', 'the requirement is not marked in progress on a dead session')
  assert.equal(issue.leadSessionId, null)
  assert.deepEqual(workspaces.workspace.sessionIds, [])
  assert.deepEqual(workspaces.detached, workspaces.attached)
  assert.ok(workspaces.detached.length >= 1, 'each attempt was attached before its preset failed')
  assert.equal(api.runtime.ownedAgents.size, 0)
  assert.deepEqual([...agents.keys()], [MAIN], 'the half-made session is disposed')
  assert.match(
    api.runtime.status.lastPresetError,
    /^dev@session-wb-[^ ]+ \(issue-preset-rollback\): Unknown agent preset: dev$/,
  )
  assert.match(api.runtime.status.lastError, /queue: Unknown agent preset: dev/)

  // A later success mounts normally and clears the stale failure from the panel.
  // The queue waits out its cooldown first: that is what bounds the retries.
  fail = false
  clock += 31_000
  await api.pumpNow()
  const started = api.getIssue(issueId)
  assert.equal(started.state, 'in_progress')
  assert.ok(typeof started.leadSessionId === 'string' && started.leadSessionId !== '')
  assert.deepEqual(workspaces.workspace.sessionIds, [started.leadSessionId])
  assert.equal(api.runtime.ownedAgents.size, 1)
  assert.equal(api.runtime.status.lastPresetError, undefined)
  assert.ok(fixture().root.length > 0)
})
