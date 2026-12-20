import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, callTool, fixture, fakeAgent, fakeWorkspaceRegistry } from '../helpers/plugin-fixture.js'
import { execGit } from '../../src/integrations/worktree.js'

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
  git(root, 'config', 'user.name', 'baton')
  git(root, 'config', 'user.email', 'baton@example.invalid')
  // Global git hooks in a developer environment may write build artifacts;
  // these fixture repositories should stay about the worktree merge itself.
  git(root, 'config', 'core.hooksPath', '/dev/null')
  // The test fixture puts its storage-domain lock in the workspace (production
  // does not); keep that harness artifact out of the local dirty check.
  writeFileSync(join(root, '.git', 'info', 'exclude'), 'domain-*.lock\n')
  writeFileSync(join(root, 'README.md'), 'hello\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'init')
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
  const { worktree, ...bootOptions } = options
  const plugin = await boot({ config: { cwd: fixture().root, agentLoadDefault: 1 }, ...bootOptions })
  const author = fakeAgent('session-author')
  plugin.agents.set('session-author', author)
  const input = typeof worktree === 'boolean' ? { title: 'isolate me', worktree } : { title: 'isolate me' }
  const created = await callTool(plugin.tools, 'baton_issue_create', input, author)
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

test('worktree: true on the issue tool creates a worktree even when the project setting is off', async () => {
  const root = fixture().root
  initRepo(root)
  const spy = spyExec()
  const { issue, worker } = await startOne({ exec: spy.exec, worktree: true })
  assert.equal(issue.useWorktree, true)
  assert.equal(issue.worktree.branch, `baton/${issue.id}`)
  assert.equal(issue.state, 'in_progress')
  assert.ok(wakeText(worker).includes(`baton/${issue.id}`))
})

test('worktree: false on the issue tool works on the current branch even when the setting is per-issue', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const branch = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
  const spy = spyExec()
  const { issue, worker } = await startOne({ exec: spy.exec, worktree: false })
  assert.equal(issue.useWorktree, false)
  assert.equal(Object.hasOwn(issue, 'worktree'), false)
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), branch, 'the workspace stays on its current branch')
  assert.equal(existsSync(join(root, '.baton', 'worktrees')), false)
  assert.deepEqual(spy.calls, [], 'working on the current branch runs no git worktree command')
  assert.doesNotMatch(wakeText(worker), /worktree/)
})

test('the panel createIssue choice is persisted and workspaceOptions reports the effective default', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const registry = fakeWorkspaceRegistry(root)
  const spy = spyExec()
  const plugin = await boot({
    config: { cwd: root, agentLoadDefault: 1 },
    workspaceRegistry: registry.registry,
    exec: spy.exec,
  })
  const options = plugin.api.workspaceOptions().items
  assert.equal(options.find(item => item.path === root)?.worktreeMode, 'per-issue')

  const off = await plugin.api.createIssue({ title: 'panel opt-out', useWorktree: false })
  assert.equal(off.useWorktree, false)
  await plugin.api.assignIssue({ issueId: off.id, assignee: 'steward', by: 'human' })
  const startedOff = plugin.api.getIssue(off.id)
  assert.equal(startedOff.state, 'in_progress')
  assert.equal(Object.hasOwn(startedOff, 'worktree'), false)
  assert.deepEqual(spy.calls, [])

  const on = await plugin.api.createIssue({ title: 'panel opt-in', useWorktree: true })
  assert.equal(on.useWorktree, true)
  await plugin.api.assignIssue({ issueId: on.id, assignee: 'steward', by: 'human' })
  const startedOn = plugin.api.getIssue(on.id)
  assert.equal(startedOn.state, 'in_progress')
  assert.equal(startedOn.worktree.branch, `baton/${on.id}`)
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


async function acceptWithWork(root, plugin, issue, worker, file = 'work.txt') {
  const path = join(root, '.baton', 'worktrees', issue.id)
  writeFileSync(join(path, file), 'from the worktree\n')
  git(path, 'add', '-A')
  git(path, 'commit', '-q', '-m', 'requirement change')
  await callTool(plugin.tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, worker)
  await settle()
  await plugin.api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  await waitFor(() => plugin.api.status().lastWorktreeCleanup !== undefined, 'cleanup')
  return git(root, 'rev-parse', `baton/${issue.id}`).trim()
}

test('after acceptance the detail actions merge the branch locally with squash', async () => {
  const root = fixture().root
  initRepo(root)
  perIssueProject(root)
  const plugin = await startOne()
  const { api, tools, issue, worker } = plugin
  const branchHead = await acceptWithWork(root, plugin, issue, worker)
  const status = await api.worktreeStatus(issue.id)
  assert.equal(status.available, true)
  assert.equal(status.accepted, true)
  assert.equal(status.local.state, 'ready')
  assert.equal(status.local.canMerge, true)
  assert.equal(status.local.method, 'squash')
  assert.equal(status.local.target, 'master')
  assert.equal(status.local.head, branchHead)
  assert.equal(status.pr.state, 'unavailable', 'the fixture has no remote, so the PR side explains why')

  const after = await api.worktreeAction(issue.id, 'merge')
  assert.equal(after.local.state, 'merged')
  assert.equal(after.local.canMerge, false)
  assert.equal(api.getIssue(issue.id).state, 'accepted')
  assert.equal(existsSync(join(root, 'work.txt')), true)
  assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'master')
  assert.match(git(root, 'log', '-1', '--format=%B'), new RegExp(`Baton-Loop-Issue: ${issue.id}`))
  assert.equal(git(root, 'rev-parse', `baton/${issue.id}`).trim(), branchHead, 'the requirement branch is kept')
  assert.equal(existsSync(join(root, '.baton', 'worktrees', issue.id)), false, 'acceptance cleanup still removed the worktree')
})

test('GitHub PR actions are named PR, create and merge through gh, and update links', async () => {
  const root = fixture().root
  initRepo(root)
  git(root, 'remote', 'add', 'origin', 'https://github.com/o/r.git')
  perIssueProject(root)
  let created = false
  let merged = false
  let branchHead
  const prUrl = 'https://github.com/o/r/pull/7'
  const row = () => ({
    number: 7, url: prUrl, title: 'isolate me', state: merged ? 'MERGED' : 'OPEN',
    headRefName: `baton/${currentId}`, headRefOid: branchHead,
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', isDraft: false, baseRefName: 'master',
  })
  let currentId = ''
  const cliCalls = []
  const cliExec = async (file, args) => {
    cliCalls.push([file, [...args]])
    assert.equal(file, 'gh')
    if (args[0] === 'repo' && args[1] === 'view') {
      return { stdout: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true }), stderr: '' }
    }
    if (args[0] === 'pr' && args[1] === 'list') return { stdout: JSON.stringify(created ? [row()] : []), stderr: '' }
    if (args[0] === 'pr' && args[1] === 'view') return { stdout: JSON.stringify(row()), stderr: '' }
    if (args[0] === 'pr' && args[1] === 'create') { created = true; return { stdout: `${prUrl}\n`, stderr: '' } }
    if (args[0] === 'pr' && args[1] === 'merge') { merged = true; return { stdout: '', stderr: '' } }
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  }
  const pushes = []
  const gitExec = (args, options) => {
    if (args[0] === 'push') { pushes.push(args); return Promise.resolve({ stdout: '', stderr: '' }) }
    return execGit(args, options)
  }
  const plugin = await startOne({ exec: gitExec, cliExec })
  const { api, issue, worker } = plugin
  currentId = issue.id
  branchHead = await acceptWithWork(root, plugin, issue, worker)

  const before = await api.worktreeStatus(issue.id)
  assert.equal(before.pr.provider, 'gh')
  assert.equal(before.pr.term, 'PR')
  assert.equal(before.pr.state, 'none')
  assert.equal(before.pr.action, 'create')
  assert.equal(before.pr.canCreate, true)

  const createdStatus = await api.worktreeAction(issue.id, 'create-pr')
  assert.equal(createdStatus.pr.term, 'PR')
  assert.equal(createdStatus.pr.state, 'open')
  assert.equal(createdStatus.pr.canMerge, true)
  assert.equal(createdStatus.pr.method, 'squash')
  assert.equal(createdStatus.pr.url, prUrl)
  assert.deepEqual(pushes[0].slice(0, 3), ['push', '--set-upstream', 'origin'])
  const createCall = cliCalls.find(call => call[1][0] === 'pr' && call[1][1] === 'create')
  assert.deepEqual(createCall[1].slice(0, 5), ['pr', 'create', '--base', 'master', '--head'])
  assert.ok(createCall[1].includes('--head') && createCall[1].includes(`baton/${issue.id}`))
  let links = api.getIssue(issue.id).links.prs
  assert.equal(links.length, 1)
  assert.equal(links[0].url, prUrl)
  assert.equal(links[0].state, 'open')

  const mergedStatus = await api.worktreeAction(issue.id, 'merge-pr')
  assert.equal(mergedStatus.pr.state, 'merged')
  assert.equal(mergedStatus.local.state, 'merged')
  assert.equal(mergedStatus.local.via, 'pr')
  links = api.getIssue(issue.id).links.prs
  assert.equal(links[0].state, 'merged')
  const mergeCall = cliCalls.find(call => call[1][0] === 'pr' && call[1][1] === 'merge')
  assert.ok(mergeCall[1].includes('--squash'))
  assert.ok(mergeCall[1].includes('--delete-branch=false'))
  assert.deepEqual(mergeCall[1].slice(-2), ['--match-head-commit', branchHead])
  assert.equal(api.getIssue(issue.id).state, 'accepted')
})
