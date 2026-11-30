import assert from 'node:assert/strict'
import test from 'node:test'
import { createQueries } from './queries.js'
import { buildFlows } from './flows.js'

/**
 * `flows` is a model definition, not a query over the event log. The test's
 * store throws on every read on purpose: if the method ever starts counting
 * history again, this fails instead of quietly returning different shapes.
 */
function queriesOf() {
  return createQueries({
    ctx: { get: () => undefined, agents: { list: () => [] } },
    runtime: {
      store: {
        entries() { throw new Error('the model view must not read the event log') },
        get() { throw new Error('the model view must not read the event log') },
      },
    },
    refreshProjects: () => {},
    listRegistryWorkspaces: () => undefined,
    describeWorkspace: () => ({ id: null, path: null, title: null }),
    roleOf: () => null,
  })
}

test('the model view never reads project state or the event log', () => {
  const model = queriesOf().flows({})
  assert.deepEqual(model, buildFlows({ workspace: '' }))
  assert.equal(model.counts.events, 23)
  assert.equal(model.counts.triggers, 6)
  assert.equal(model.counts.consumers, 5)
  assert.equal(model.counts.issueStates, 7)
})

test('the workspace key is carried for a future project override', () => {
  const model = queriesOf().flows({ workspace: 'ws-a' })
  assert.equal(model.workspace, 'ws-a')
  assert.equal(model.source, 'builtin')
})
