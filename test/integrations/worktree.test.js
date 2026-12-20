import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { EXCLUDE_LINE, createWorktrees, ensureExcluded, ensureWorktree, execGit, parseWorktreeList, removeWorktree, worktreeBranch } from '../../src/integrations/worktree.js'

/** Fresh workspace with a fake `.git` common dir. */
function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-worktree-')))
  mkdirSync(join(root, '.git'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function gitError(code, stderr) {
  return Object.assign(new Error(`git failed: ${stderr}`), { code, stderr })
}

/**
 * Fake `exec`: `routes` maps the joined args (prefix match) to a result or an
 * error; every call is recorded.
 */
function fakeExec(routes) {
  const calls = []
  const exec = async (args, options) => {
    calls.push({ args, cwd: options?.cwd, timeoutMs: options?.timeoutMs })
    const key = args.join(' ')
    const route = Object.keys(routes).find(prefix => key.startsWith(prefix))
    if (route === undefined) throw new Error(`unexpected git ${key}`)
    const value = typeof routes[route] === 'function' ? routes[route](args, options) : routes[route]
    if (value instanceof Error) throw value
    return { stdout: value ?? '', stderr: '' }
  }
  return { exec, calls }
}

const SHA = '0123456789abcdef0123456789abcdef01234567'

function repoRoutes(root, extra = {}) {
  return {
    'rev-parse --show-toplevel': `${root}\n`,
    'rev-parse --git-common-dir': '.git\n',
    'rev-parse --verify HEAD^{commit}': `${SHA}\n`,
    'worktree list --porcelain': `worktree ${root}\nHEAD ${SHA}\nbranch refs/heads/main\n\n`,
    'rev-parse --verify --quiet refs/heads/': gitError(1, ''),
    'worktree add': '',
    ...extra,
  }
}

test('a workspace that is not a git repository degrades without further git calls', async t => {
  const root = workspace(t)
  const { exec, calls } = fakeExec({ 'rev-parse --show-toplevel': gitError(128, 'fatal: not a git repository (or any of the parent directories): .git') })
  const result = await ensureWorktree({ exec, workspace: root, issueId: 'issue-1' })
  assert.equal(result.status, 'not-git')
  assert.match(result.reason, /not a git repository/)
  assert.equal(calls.length, 1)
})

test('a zh_CN localized not-a-repository error still degrades', async t => {
  const root = workspace(t)
  const { exec, calls } = fakeExec({ 'rev-parse --show-toplevel': gitError(128, '致命错误：不是 Git 仓库（或者任何父目录）：.git') })
  const result = await ensureWorktree({ exec, workspace: root, issueId: 'issue-1' })
  assert.equal(result.status, 'not-git')
  assert.match(result.reason, /不是 Git 仓库/)
  assert.equal(calls.length, 1)
})

test('execGit forces the C locale so git stderr is not localized', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-nogit-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const previous = process.env.LC_ALL
  process.env.LC_ALL = 'zh_CN.UTF-8'
  try {
    await assert.rejects(execGit(['rev-parse', '--show-toplevel'], { cwd: root }), error => {
      assert.equal(error.code, 128)
      assert.match(error.stderr, /not a git repository/i)
      return true
    })
  } finally {
    if (previous === undefined) delete process.env.LC_ALL
    else process.env.LC_ALL = previous
  }
})

test('a missing git binary is a failure, not a silent degrade', async t => {
  const root = workspace(t)
  const { exec } = fakeExec({ 'rev-parse --show-toplevel': gitError('ENOENT', '') })
  await assert.rejects(ensureWorktree({ exec, workspace: root, issueId: 'issue-1' }), /git unavailable/)
})

test('a new worktree is created on baton/<id> from HEAD and hidden through info/exclude', async t => {
  const root = workspace(t)
  const { exec, calls } = fakeExec(repoRoutes(root))
  const result = await ensureWorktree({ exec, workspace: root, issueId: 'issue-1', timeoutMs: 1234 })
  assert.equal(result.status, 'created')
  assert.deepEqual(result.worktree, { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1', base: SHA })
  const add = calls.find(call => call.args[0] === 'worktree' && call.args[1] === 'add')
  assert.deepEqual(add.args, ['worktree', 'add', '-b', 'baton/issue-1', join(root, '.baton', 'worktrees', 'issue-1'), SHA])
  assert.ok(calls.every(call => call.cwd === root && call.timeoutMs === 1234))
  const exclude = readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8')
  assert.equal(exclude.split('\n').filter(line => line === EXCLUDE_LINE).length, 1)
})

test('a configured base ref is resolved to a commit', async t => {
  const root = workspace(t)
  const { exec, calls } = fakeExec(repoRoutes(root, { 'rev-parse --verify origin/main^{commit}': `${SHA}\n` }))
  await ensureWorktree({ exec, workspace: root, issueId: 'issue-1', base: 'origin/main' })
  assert.ok(calls.some(call => call.args.join(' ') === 'rev-parse --verify origin/main^{commit}'))
})

test('info/exclude is appended once, after existing content', t => {
  const root = workspace(t)
  mkdirSync(join(root, '.git', 'info'))
  writeFileSync(join(root, '.git', 'info', 'exclude'), '*.log')
  assert.equal(ensureExcluded(join(root, '.git')), true)
  assert.equal(ensureExcluded(join(root, '.git')), false)
  const text = readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8')
  assert.ok(text.startsWith('*.log\n'))
  assert.equal(text.split('\n').filter(line => line === EXCLUDE_LINE).length, 1)
})

test('an already registered worktree is reused instead of added again', async t => {
  const root = workspace(t)
  const target = join(root, '.baton', 'worktrees', 'issue-1')
  const { exec, calls } = fakeExec(repoRoutes(root, {
    'worktree list --porcelain': `worktree ${root}\nbranch refs/heads/main\n\nworktree ${target}\nbranch refs/heads/baton/issue-1\n`,
    'merge-base': `${SHA}\n`,
  }))
  const result = await ensureWorktree({ exec, workspace: root, issueId: 'issue-1' })
  assert.equal(result.status, 'reused')
  assert.equal(calls.some(call => call.args[1] === 'add'), false)
})

test('a kept branch is checked out again without -b', async t => {
  const root = workspace(t)
  const { exec, calls } = fakeExec(repoRoutes(root, { 'rev-parse --verify --quiet refs/heads/': `${SHA}\n`, 'merge-base': 'feedface\n' }))
  const result = await ensureWorktree({ exec, workspace: root, issueId: 'issue-1' })
  assert.equal(result.worktree.base, 'feedface')
  const add = calls.find(call => call.args[1] === 'add')
  assert.deepEqual(add.args, ['worktree', 'add', join(root, '.baton', 'worktrees', 'issue-1'), 'baton/issue-1'])
})

test('an unregistered directory in the way is never overwritten', async t => {
  const root = workspace(t)
  mkdirSync(join(root, '.baton', 'worktrees', 'issue-1'), { recursive: true })
  const { exec } = fakeExec(repoRoutes(root))
  await assert.rejects(ensureWorktree({ exec, workspace: root, issueId: 'issue-1' }), /not a registered worktree/)
})

test('a failing git step surfaces its stderr', async t => {
  const root = workspace(t)
  const { exec } = fakeExec(repoRoutes(root, { 'worktree add': gitError(128, 'fatal: invalid reference') }))
  await assert.rejects(ensureWorktree({ exec, workspace: root, issueId: 'issue-1' }), /worktree add failed: fatal: invalid reference/)
})

test('removal runs only on a clean worktree and never forces', async t => {
  const root = workspace(t)
  const worktree = { path: '.baton/worktrees/issue-1', branch: worktreeBranch('issue-1'), base: SHA }
  assert.deepEqual(await removeWorktree({ exec: fakeExec({}).exec, workspace: root, worktree }), { status: 'missing' })
  mkdirSync(join(root, '.baton', 'worktrees', 'issue-1'), { recursive: true })
  const dirty = fakeExec({ 'status --porcelain': '?? scratch.txt\n' })
  assert.equal((await removeWorktree({ exec: dirty.exec, workspace: root, worktree })).status, 'dirty')
  assert.equal(dirty.calls.some(call => call.args[1] === 'remove'), false)
  const clean = fakeExec({ 'status --porcelain': '', 'worktree remove': '' })
  assert.equal((await removeWorktree({ exec: clean.exec, workspace: root, worktree })).status, 'removed')
  const remove = clean.calls.find(call => call.args[1] === 'remove')
  assert.deepEqual(remove.args, ['worktree', 'remove', join(root, '.baton', 'worktrees', 'issue-1')])
  assert.equal(clean.calls.some(call => call.args.includes('--force') || call.args.includes('branch')), false)
})

test('the porcelain list keeps detached entries without a branch', () => {
  assert.deepEqual(parseWorktreeList('worktree /a\nbranch refs/heads/main\n\nworktree /b\ndetached\n'), [
    { path: '/a', branch: 'refs/heads/main' },
    { path: '/b', branch: null },
  ])
})

function wiring(t, { mode = 'off', routes = {}, issue, tracked = [] } = {}) {
  const root = workspace(t)
  const runtime = { status: {} }
  const { exec, calls } = fakeExec(typeof routes === 'function' ? routes(root) : routes)
  const record = issue?.(root)
  const worktrees = createWorktrees({
    runtime, config: { worktreeTimeoutMs: 50 }, knob: (_issue, key) => (key === 'worktreeMode' ? mode : undefined),
    readIssue: () => record, tracked: () => tracked, exec,
  })
  return { root, runtime, calls, worktrees }
}

test('mode off never calls git', async t => {
  const { root, calls, worktrees } = wiring(t)
  assert.equal(await worktrees.prepare({ id: 'issue-1', workspacePath: root }), undefined)
  assert.equal(calls.length, 0)
})

test('an explicit useWorktree true creates a worktree even when the setting is off', async t => {
  const { root, runtime, worktrees } = wiring(t, { mode: 'off', routes: root => repoRoutes(root) })
  const worktree = await worktrees.prepare({ id: 'issue-1', workspacePath: root, useWorktree: true })
  assert.deepEqual(worktree, { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1', base: SHA })
  assert.equal(runtime.status.lastWorktree.status, 'created')
})

test('an explicit useWorktree false stays on the current branch even under per-issue mode', async t => {
  const { root, runtime, calls, worktrees } = wiring(t, { mode: 'per-issue', routes: root => repoRoutes(root) })
  assert.equal(await worktrees.prepare({ id: 'issue-1', workspacePath: root, useWorktree: false }), undefined)
  assert.equal(calls.length, 0)
  assert.equal(runtime.status.lastWorktree, undefined)
})

test('per-issue on a non-git workspace records a diagnostic and starts without a worktree', async t => {
  const { root, runtime, worktrees } = wiring(t, { mode: 'per-issue', routes: { 'rev-parse --show-toplevel': gitError(128, 'fatal: not a git repository') } })
  assert.equal(await worktrees.prepare({ id: 'issue-1', workspacePath: root }), undefined)
  assert.equal(runtime.status.lastWorktree.status, 'skipped-not-git')
})

test('cleanup failures are recorded, never thrown', async t => {
  const { runtime, worktrees } = wiring(t, {
    routes: { 'status --porcelain': gitError(128, 'fatal: boom') },
    issue: root => {
      mkdirSync(join(root, '.baton', 'worktrees', 'issue-1'), { recursive: true })
      return { id: 'issue-1', state: 'accepted', workspacePath: root, worktree: { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1', base: SHA } }
    },
  })
  await worktrees.cleanup('issue-1')
  assert.match(runtime.status.lastWorktreeError, /cleanup issue-1: fatal: boom/)
})

test('settle leaves a still-tracked session to the retirement, and ignores other events', async t => {
  const issue = root => ({ id: 'issue-1', state: 'closed', leadSessionId: 's1', workspacePath: root, worktree: { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1', base: SHA } })
  const waiting = wiring(t, { issue, tracked: ['s1'] })
  waiting.worktrees.settle({ type: 'issue.closed', payload: { issueId: 'issue-1' } })
  waiting.worktrees.settle({ type: 'issue.reviewed', payload: { issueId: 'issue-1', verdict: 'reject' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(waiting.runtime.status.lastWorktreeCleanup, undefined)
  const now = wiring(t, { issue })
  now.worktrees.settle({ type: 'issue.closed', payload: { issueId: 'issue-1' } })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(now.runtime.status.lastWorktreeCleanup.status, 'missing')
})
