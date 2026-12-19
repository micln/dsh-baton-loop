import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, callTool, fixture, fakeAgent } from './plugin-fixture.js'
import { execGit } from './worktree.js'

/**
 * Optional per-requirement worktree, end to end through the plugin with a real
 * git binary in the fixture directory. A spy wraps the git runner so "mode off"
 * can assert that git is never called at all.
 */

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function initRepo(root) {
  git(root, 'init', '-q')
  writeFileSync(join(root, 'README.md'), 'hello\n')
  git(root, 'add', 'README.md')
  git(root, '-c', 'user.name=baton', '-c', 'user.email=baton@example.invalid', 'commit', '-q', '-m', 'init')
}

function spyExec() {
  const calls = []
  const exec = (args, options) => { calls.push(args); return execGit(args, options) }
  return { exec, calls }
}

function perIssueProject(root) {
  writeFileSync(join(root, '.baton', 'settings.json'), `${JSON.stringify({ version: 1, settings: { worktreeMode: 'per-issue' } })}\n`)
}

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

/** Create, assign and start one requirement; returns it with its session. */
async function startOne(options = {}) {
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 }, ...options })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)
  const created = await callTool(plugin.tools, 'baton_issue_create', { title: 'isolate me' }, author)
  await plugin.api.assignIssue({ issueId: created.issueId, assignee: 'steward', by: 'human' })
  const issue = plugin.api.getIssue(created.issueId)
  assert.equal(issue.state, 'in_progress')
  const worker = plugin.agents.get(issue.leadSessionId)
  return { ...plugin, issue, worker }
}

const wakeText = worker => worker.received.map(message => message.content[0].text).join('\n')

test('worktree mode off (the default) never calls git and leaves the record unchanged', async () => {
  initRepo(fixture().root)
  const spy = spyExec()
  const { issue, worker } = await startOne({ exec: spy.exec })
  assert.deepEqual(spy.calls, [])
  assert.equal(Object.hasOwn(issue, 'worktree'), false)
  assert.equal(existsSync(join(fixture().root, '.baton', 'worktrees')), false)
  assert.doesNotMatch(wakeText(worker), /worktree/)
})

test('per-issue creates a hidden worktree, persists it and names it in the wake', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const spy = spyExec()
  const { api, issue, worker } = await startOne({ exec: spy.exec })
  const head = git(root, 'rev-parse', 'HEAD').trim()
  assert.deepEqual(issue.worktree, { path: `.baton/worktrees/${issue.id}`, branch: `baton/${issue.id}`, base: head })
  const onDisk = JSON.parse(readFileSync(join(root, '.baton', 'issues', `${issue.id}.json`), 'utf8'))
  assert.deepEqual(onDisk.record.worktree, issue.worktree, 'persisted through the event fold into the project file')
  const path = join(root, '.baton', 'worktrees', issue.id)
  assert.equal(existsSync(join(path, 'README.md')), true)
  assert.equal(git(path, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), `baton/${issue.id}`)
  assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.baton\/worktrees\/$/m)
  assert.doesNotMatch(git(root, 'status', '--porcelain', '--untracked-files=all'), /worktrees/)
  const text = wakeText(worker)
  assert.ok(text.includes(path) && text.includes(`baton/${issue.id}`), 'the wake names the worktree path and branch')
  assert.equal(api.status().lastWorktree.status, 'created')
})

test('per-issue on a workspace that is not a git repository starts without a worktree', async () => {
  perIssueProject(fixture().root)
  const { api, issue, worker } = await startOne()
  assert.equal(Object.hasOwn(issue, 'worktree'), false)
  assert.equal(api.status().lastWorktree.status, 'skipped-not-git')
  assert.doesNotMatch(wakeText(worker), /worktree/)
})

test('accepting removes a clean worktree and keeps its branch', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const { api, tools, issue, worker } = await startOne()
  const path = join(root, '.baton', 'worktrees', issue.id)
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  await settle()
  assert.equal(existsSync(path), true, 'submitting keeps the worktree: a rejection continues there')
  await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  await waitFor(() => api.status().lastWorktreeCleanup !== undefined, 'cleanup')
  assert.equal(api.status().lastWorktreeCleanup.status, 'removed')
  assert.equal(existsSync(path), false)
  assert.equal(git(root, 'branch', '--list', `baton/${issue.id}`).trim().endsWith(`baton/${issue.id}`), true, 'the branch is kept')
})

test('a dirty worktree is kept on acceptance and the reason is recorded', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const { api, tools, issue, worker } = await startOne()
  const path = join(root, '.baton', 'worktrees', issue.id)
  writeFileSync(join(path, 'scratch.txt'), 'unfinished\n')
  await callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  await settle()
  await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  await waitFor(() => api.status().lastWorktreeCleanup !== undefined, 'cleanup')
  assert.equal(api.status().lastWorktreeCleanup.status, 'dirty')
  assert.match(api.status().lastWorktreeCleanup.detail, /scratch\.txt/)
  assert.equal(existsSync(join(path, 'scratch.txt')), true)
})

test('closing a running requirement removes its worktree after the session retires', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const { api, issue } = await startOne()
  await api.closeIssue(issue.id, 'done elsewhere', 'human')
  await waitFor(() => api.status().lastWorktreeCleanup !== undefined, 'cleanup')
  assert.equal(api.status().lastRetire.sessionId, issue.leadSessionId)
  assert.equal(api.status().lastWorktreeCleanup.status, 'removed')
})

test('a git failure on start takes the start-retry path and opens no session', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const failing = (args, options) => args[0] === 'worktree' && args[1] === 'add'
    ? Promise.reject(Object.assign(new Error('git failed'), { code: 128, stderr: 'fatal: simulated' }))
    : execGit(args, options)
  const plugin = await boot({ exec: failing, config: { cwd: root, agentLoadDefault: 1 } })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)
  const created = await callTool(plugin.tools, 'baton_issue_create', { title: 'cannot isolate' }, author)
  await plugin.api.assignIssue({ issueId: created.issueId, assignee: 'steward', by: 'human' })
  const issue = plugin.api.getIssue(created.issueId)
  assert.equal(issue.state, 'ready', 'the requirement waits instead of starting in the workspace')
  assert.equal(issue.leadSessionId, null)
  assert.deepEqual([...plugin.agents.keys()], ['session-author'], 'no session was opened')
  assert.match(plugin.api.runtime.status.lastStartError.error, /worktree add failed: fatal: simulated/)
})
