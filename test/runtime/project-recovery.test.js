import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture } from '../helpers/plugin-fixture.js'

test('a malformed issue.created is refused before any project intent is written', async () => {
  const { api } = await boot()
  const root = fixture().root
  const project = api.runtime.projects.get(root)
  assert.ok(project?.files)
  const intentKey = `projectWrite-${createHash('sha256').update(root).digest('hex')}`
  const before = api.runtime.store.get('meta', intentKey)

  for (const payload of [
    { issueId: '../bad', title: 'bad id', body: '', cwd: root, by: 'tool', bySessionId: 'session' },
    { issueId: 'issue-missing-title', body: '', cwd: root, by: 'tool', bySessionId: 'session' },
  ]) {
    await assert.rejects(api.emit({
      source: 'tool',
      type: 'issue.created',
      partition: `issue:${payload.issueId}`,
      subject: { kind: 'issue', id: payload.issueId },
      payload,
    }))
  }
  assert.equal(existsSync(join(root, '.baton', 'intent.json')), false, 'no project write intent was created')
  assert.equal(api.runtime.store.get('meta', intentKey), before, 'no local write intent was created')
  assert.equal(project.partialError, undefined)
  assert.equal(project.error, undefined)

  const created = await api.createIssue({ title: 'still writable', body: '' })
  assert.equal(created.state, 'pool')
  assert.equal(api.getIssue(created.id)?.title, 'still writable')
})

test('a healthy project write clears its local intent and quarantine without manual state edits', async () => {
  const { api } = await boot()
  const root = fixture().root
  const project = api.runtime.projects.get(root)
  const intentKey = `projectWrite-${createHash('sha256').update(root).digest('hex')}`

  // A leftover local intent with no project intent (the process died between
  // the two writes) must be cleared by the next clean refresh.
  api.runtime.store.put('meta', intentKey, { value: { kind: 'projectWrite', version: 1, root } })
  assert.equal(await api.runtime.store.flush(), true)
  project.partialError = 'stale failure from an earlier write'
  project.error = project.partialError
  assert.equal(api.getIssue('nonexistent'), undefined) // getIssue refreshes projects
  assert.equal(project.error, undefined)
  assert.equal(project.partialError, undefined)
  assert.equal(api.runtime.store.get('meta', intentKey), undefined)
  assert.equal(await api.runtime.store.flush(), true)
  assert.equal(api.runtime.store.get('meta', intentKey), undefined, 'the stale intent stays removed after a flush')
  rmSync(join(root, '.baton', 'intent.json'), { force: true })
})
