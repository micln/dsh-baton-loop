import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, callTool, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

/**
 * `baton_issue_get`: everything a resuming session needs (worktree, lead
 * session, workspace, project stage definitions) plus id-cursor comment
 * pagination that walks the whole thread without gaps or duplicates.
 */

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function initRepo(root) {
  git(root, 'init', '-q')
  git(root, 'config', 'user.name', 'baton')
  git(root, 'config', 'user.email', 'baton@example.invalid')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  writeFileSync(join(root, '.git', 'info', 'exclude'), 'domain-*.lock\n')
  writeFileSync(join(root, 'README.md'), 'hello\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'init')
}

function writeStages(stages, root = fixture().root) {
  writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({ version: 1, stages }))
}

async function started(options = {}) {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1, ...(options.config ?? {}) }, ...options })
  const created = await plugin.api.createIssue({ title: 'carry context over', body: 'body' })
  const assigned = await plugin.api.assignIssue({ issueId: created.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  return { ...plugin, issue: assigned }
}

test('issue_get returns worktree, lead session, workspace and stage definitions', async () => {
  const root = fixture().root
  initRepo(root)
  writeFileSync(join(root, '.baton', 'settings.json'), `${JSON.stringify({ version: 1, settings: { worktreeMode: 'per-issue' } })}\n`)
  writeStages([
    {
      id: 'dev', label: '技术开发', gate: 'reviewer', reviewer: 'code-reviewer', maxRounds: 2, timeoutMs: 60_000,
      criteria: [{ text: 'suite passes', command: 'npm test' }, { text: 'manual check' }],
    },
    { id: 'qa', label: '功能测试', bot: 'tester' },
  ])
  const { api, tools, issue } = await started()
  const lead = issue.leadSessionId
  assert.ok(typeof lead === 'string' && lead !== '')
  assert.equal(issue.stage, 'dev')
  assert.deepEqual(issue.worktree, { path: `.baton/worktrees/${issue.id}`, branch: `baton/${issue.id}`, base: git(root, 'rev-parse', 'HEAD').trim() })

  const read = await callTool(tools, 'baton_issue_get', { issueId: issue.id }, fakeAgent('session-reader'))
  assert.equal(read.issue.id, issue.id)
  assert.equal(read.issue.title, 'carry context over')
  assert.equal(read.issue.state, 'in_progress')
  assert.equal(read.issue.leadSessionId, lead)
  assert.equal(read.issue.mainSessionId, issue.mainSessionId ?? null)
  assert.equal(read.issue.workspacePath, root)
  assert.equal(read.issue.workspaceId, issue.workspaceId ?? null)
  assert.equal(read.issue.workspaceTitle, issue.workspaceTitle ?? null)
  assert.ok(read.issue.workspacePath && read.issue.leadSessionId, 'a fresh session can find the project and the owner')
  assert.deepEqual(read.issue.worktree, issue.worktree)
  assert.equal(read.issue.stage, 'dev')
  assert.deepEqual(read.issue.stageDefs, [
    {
      id: 'dev', label: '技术开发', gate: 'reviewer', bot: null, reviewer: 'code-reviewer',
      criteria: [{ id: 'dev.1', text: 'suite passes', command: 'npm test' }, { id: 'dev.2', text: 'manual check' }],
      maxRounds: 2, timeoutMs: 60_000,
    },
    {
      id: 'qa', label: '功能测试', gate: 'none', bot: 'tester', reviewer: null,
      criteria: [], maxRounds: null, timeoutMs: null,
    },
  ])

  // An unreadable/broken stages file degrades to [] like the panel's stageDefsView.
  writeFileSync(join(root, '.baton', 'stages.json'), '{"version":1,"stages":[{"id":"a","label":"A","maxRound":3}]}')
  const broken = await callTool(tools, 'baton_issue_get', { issueId: issue.id }, fakeAgent('session-reader'))
  assert.deepEqual(broken.issue.stageDefs, [])
  assert.equal(broken.issue.stage, 'dev', 'the requirement keeps its recorded stage')

  // Existing fields keep their meaning.
  assert.deepEqual(read.issue.criteria, [])
  assert.deepEqual(read.issue.evidence, [])
  assert.equal(read.issue.progress, null)
  assert.equal(read.issue.acceptedNote, null)
  assert.deepEqual(read.issue.tasks, [])
  assert.equal(api.getIssue(issue.id).state, 'in_progress')
})

test('without stages or a worktree the extra fields are null or absent', async () => {
  const root = fixture().root
  const { tools, issue } = await started()
  const read = await callTool(tools, 'baton_issue_get', { issueId: issue.id }, fakeAgent('session-reader'))
  assert.equal(read.issue.worktree, null)
  assert.equal(read.issue.leadSessionId, issue.leadSessionId)
  assert.equal(read.issue.workspacePath, root)
  assert.equal(read.issue.workspaceId, issue.workspaceId ?? null)
  assert.equal(read.issue.workspaceTitle, issue.workspaceTitle ?? null)
  assert.equal(Object.hasOwn(read.issue, 'stageDefs'), false, 'no stage means no stage definitions')
  assert.equal(Object.hasOwn(read.issue, 'stage'), false)

  // The parameter schema advertises the pagination API and stays closed.
  const definition = tools.get('baton_issue_get')
  assert.equal(definition.parameters.additionalProperties, false)
  assert.equal(definition.parameters.properties.commentLimit.type, 'integer')
  assert.equal(definition.parameters.properties.beforeCommentId.type, 'string')
  assert.equal(definition.parameters.properties.afterCommentId.type, 'string')
  assert.match(definition.description, /beforeCommentId/)
  assert.match(definition.description, /afterCommentId/)
  assert.match(definition.description, /hasMoreComments/)
})

test('comment pagination walks older and newer pages by comment id without gaps or duplicates', async () => {
  const { api, tools, issue } = await started()
  const writer = fakeAgent('session-writer')
  const ids = []
  for (let n = 1; n <= 5; n += 1) {
    const added = await callTool(tools, 'baton_issue_comment', { issueId: issue.id, body: `c${n}` }, writer)
    ids.push(added.commentId)
  }
  assert.equal(new Set(ids).size, 5)
  const get = (args = {}) => callTool(tools, 'baton_issue_get', { issueId: issue.id, ...args }, fakeAgent('session-reader'))
  const bodies = page => page.comments.map(comment => comment.body)

  // No cursor: legacy behaviour, the trailing N comments oldest first.
  const latest = await get({ commentLimit: 2 })
  assert.deepEqual(bodies(latest), ['c4', 'c5'])
  assert.equal(latest.commentCount, 5)
  assert.equal(latest.hasMoreComments, true)
  assert.equal(latest.hasOlderComments, true)
  assert.equal(latest.hasNewerComments, false)
  assert.deepEqual(latest.comments.map(comment => comment.id), ids.slice(3))
  assert.equal(latest.comments[0].actor, 'session-writer')
  assert.deepEqual(Object.keys(latest.comments[0]).sort(), ['actor', 'body', 'id', 'ts'])
  assert.equal(typeof latest.comments[0].ts, 'number')
  assert.deepEqual(latest.comments, api.getIssue(issue.id).comments.slice(3), 'page elements are the stored comment objects')

  // Cursor page shape: elements are the same comment objects as issue.comments.
  assert.equal(latest.comments[0].id, ids[3])
  assert.equal(latest.comments[0].body, 'c4')

  // Walk older from the oldest comment of the latest page.
  const older = await get({ commentLimit: 2, beforeCommentId: ids[3] })
  assert.deepEqual(bodies(older), ['c2', 'c3'])
  assert.equal(older.commentCount, 5)
  assert.equal(older.hasMoreComments, true)
  assert.equal(older.hasOlderComments, true)
  assert.equal(older.hasNewerComments, true)

  const oldest = await get({ commentLimit: 2, beforeCommentId: ids[1] })
  assert.deepEqual(bodies(oldest), ['c1'])
  assert.equal(oldest.commentCount, 5)
  assert.equal(oldest.hasMoreComments, false)
  assert.equal(oldest.hasOlderComments, false)
  assert.equal(oldest.hasNewerComments, true)

  const beforeStart = await get({ commentLimit: 2, beforeCommentId: ids[0] })
  assert.deepEqual(beforeStart.comments, [])
  assert.equal(beforeStart.commentCount, 5)
  assert.equal(beforeStart.hasMoreComments, false)
  assert.equal(beforeStart.hasOlderComments, false)
  assert.equal(beforeStart.hasNewerComments, true)

  // Walk newer from c1, then from c5.
  const newer = await get({ commentLimit: 2, afterCommentId: ids[0] })
  assert.deepEqual(bodies(newer), ['c2', 'c3'])
  assert.equal(newer.commentCount, 5)
  assert.equal(newer.hasMoreComments, true)
  assert.equal(newer.hasOlderComments, true)
  assert.equal(newer.hasNewerComments, true)

  const newest = await get({ commentLimit: 2, afterCommentId: ids[2] })
  assert.deepEqual(bodies(newest), ['c4', 'c5'])
  assert.equal(newest.commentCount, 5)
  assert.equal(newest.hasMoreComments, false)
  assert.equal(newest.hasOlderComments, true)
  assert.equal(newest.hasNewerComments, false)

  const afterEnd = await get({ commentLimit: 2, afterCommentId: ids[4] })
  assert.deepEqual(afterEnd.comments, [])
  assert.equal(afterEnd.commentCount, 5)
  assert.equal(afterEnd.hasMoreComments, false)
  assert.equal(afterEnd.hasOlderComments, true)
  assert.equal(afterEnd.hasNewerComments, false)

  // Full walk backwards reassembles the thread in order with every id once.
  const collected = []
  let cursor
  for (let guard = 0; guard < 10; guard += 1) {
    const page = cursor === undefined ? await get({ commentLimit: 2 }) : await get({ commentLimit: 2, beforeCommentId: cursor })
    collected.unshift(...page.comments)
    if (!page.hasOlderComments) break
    cursor = page.comments[0].id
  }
  assert.deepEqual(collected.map(comment => comment.id), ids)
  assert.deepEqual(bodies({ comments: collected }), ['c1', 'c2', 'c3', 'c4', 'c5'])

  // A page larger than the thread returns everything; default limit keeps 20.
  const all = await get({ commentLimit: 50 })
  assert.deepEqual(bodies(all), ['c1', 'c2', 'c3', 'c4', 'c5'])
  assert.equal(all.hasMoreComments, false)
  assert.equal(all.hasOlderComments, false)
  assert.equal(all.hasNewerComments, false)
  const byDefault = await get()
  assert.deepEqual(bodies(byDefault), ['c1', 'c2', 'c3', 'c4', 'c5'])

  // Bad cursors and conflicting directions are explicit errors, not silent pages.
  await assert.rejects(get({ beforeCommentId: 'c-missing' }), /comment cursor not found: beforeCommentId=c-missing/)
  await assert.rejects(get({ afterCommentId: 'c-missing' }), /comment cursor not found: afterCommentId=c-missing/)
  await assert.rejects(get({ beforeCommentId: ids[0], afterCommentId: ids[4] }), /at most one of beforeCommentId and afterCommentId/)
  await assert.rejects(get({ beforeCommentId: 42 }), /beforeCommentId must be a non-empty string/)
  await assert.rejects(get({ afterCommentId: '' }), /afterCommentId must be a non-empty string/)
})
