import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { execGit, ensureWorktree } from '../../src/integrations/worktree.js'
import { inspectLocalMerge, mergeLocally, mergeCommitMessage } from '../../src/integrations/worktree-merge.js'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function makeRepo(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-worktree-merge-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '-q', '-b', 'master')
  git(root, 'config', 'user.name', 'Baton Loop')
  git(root, 'config', 'user.email', 'baton@example.invalid')
  git(root, 'config', 'core.hooksPath', '/dev/null')
  writeFileSync(join(root, 'README.md'), 'hello\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'init')
  return root
}

async function withBranch(t, changes = { 'work.txt': 'from worktree\n' }) {
  const root = makeRepo(t)
  const ensured = await ensureWorktree({ exec: execGit, workspace: root, issueId: 'issue-1' })
  assert.equal(ensured.status, 'created')
  const path = join(root, ensured.worktree.path)
  for (const [name, content] of Object.entries(changes)) writeFileSync(join(path, name), content)
  git(path, 'add', '-A')
  git(path, 'commit', '-q', '-m', 'requirement work')
  return { root, worktree: ensured.worktree, path }
}

const accepted = true

test('a clean worktree requirement reports ready and squash merges as one commit with markers', async t => {
  const { root, worktree, path } = await withBranch(t)
  const issue = { workspace: root, issueId: 'issue-1', worktree, accepted }
  const before = await inspectLocalMerge({ exec: execGit, ...issue })
  assert.equal(before.state, 'ready')
  assert.equal(before.method, 'squash')
  assert.equal(before.canMerge, true)
  assert.equal(before.target, 'master')
  const branchHead = git(path, 'rev-parse', 'HEAD')
  const masterBefore = git(root, 'rev-parse', 'HEAD')

  const merged = await mergeLocally({
    exec: execGit, workspace: root, issueId: 'issue-1', worktree,
    title: 'Add work', target: before.target, head: before.head, method: before.method,
  })
  assert.equal(merged.method, 'squash')
  assert.equal(git(root, 'rev-parse', 'HEAD'), merged.commit)
  assert.equal(git(root, 'rev-parse', `${merged.commit}^@`).includes(' '), false, 'squash makes one commit, not a merge commit')
  assert.equal(git(root, 'rev-parse', `${merged.commit}^`), masterBefore)
  assert.equal(git(root, 'rev-parse', worktree.branch), branchHead, 'the requirement branch is not rewritten')
  assert.match(git(root, 'log', '-1', '--format=%B'), /Baton-Loop-Issue: issue-1/)
  assert.match(git(root, 'log', '-1', '--format=%B'), new RegExp(`Baton-Loop-Head: ${branchHead}`))
  assert.equal(git(root, 'show', `${merged.commit}:work.txt`), 'from worktree')

  const after = await inspectLocalMerge({ exec: execGit, ...issue })
  assert.equal(after.state, 'merged')
  assert.equal(after.via, 'git')
  assert.equal(after.canMerge, false)

  // A new commit on the same branch is new work, not still "merged".
  writeFileSync(join(path, 'more.txt'), 'again\n')
  git(path, 'add', '-A')
  git(path, 'commit', '-q', '-m', 'more work')
  const again = await inspectLocalMerge({ exec: execGit, ...issue })
  assert.equal(again.state, 'ready')
  const mergedAgain = await mergeLocally({
    exec: execGit, workspace: root, issueId: 'issue-1', worktree,
    title: 'More work', target: again.target, head: again.head, method: again.method,
  })
  assert.equal(git(root, 'show', `${mergedAgain.commit}:more.txt`), 'again')
  assert.equal(git(root, 'show', `${mergedAgain.commit}:work.txt`), 'from worktree')
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue })).state, 'merged')
})

test('repositories that disallow squash fall back to a merge commit', async t => {
  const { root, worktree } = await withBranch(t)
  const issue = { workspace: root, issueId: 'issue-1', worktree, accepted }
  const before = await inspectLocalMerge({ exec: execGit, ...issue, allowed: { squash: false, merge: true, rebase: false } })
  assert.equal(before.state, 'ready')
  assert.equal(before.method, 'merge')
  const merged = await mergeLocally({
    exec: execGit, workspace: root, issueId: 'issue-1', worktree,
    title: 'Add work', target: before.target, head: before.head, method: before.method,
  })
  assert.equal(merged.method, 'merge')
  assert.equal(git(root, 'rev-list', '--parents', '-n', '1', merged.commit).split(' ').length, 3, 'merge commit has two parents')
  const after = await inspectLocalMerge({ exec: execGit, ...issue, allowed: { squash: false, merge: true, rebase: false } })
  assert.equal(after.state, 'merged')
})

test('a conflicted branch is disabled and a direct merge failure restores the main branch', async t => {
  const { root, worktree } = await withBranch(t, { 'README.md': 'worktree side\n' })
  writeFileSync(join(root, 'README.md'), 'main side\n')
  git(root, 'add', 'README.md')
  git(root, 'commit', '-q', '-m', 'main changed same file')
  const issue = { workspace: root, issueId: 'issue-1', worktree, accepted }
  const status = await inspectLocalMerge({ exec: execGit, ...issue })
  assert.equal(status.state, 'conflict')
  assert.equal(status.canMerge, false)
  const masterBefore = git(root, 'rev-parse', 'HEAD')
  await assert.rejects(
    mergeLocally({
      exec: execGit, workspace: root, issueId: 'issue-1', worktree, title: 'Add work',
      target: status.target, head: status.head, method: status.method ?? 'squash',
    }),
    /本地合并失败/,
  )
  assert.equal(git(root, 'rev-parse', 'HEAD'), masterBefore)
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '', 'conflict leftovers are rolled back')
})

test('dirty worktree, dirty main and the wrong checked-out branch are separate disabled states', async t => {
  const { root, worktree, path } = await withBranch(t)
  const issue = { workspace: root, issueId: 'issue-1', worktree, accepted }
  writeFileSync(join(path, 'scratch.txt'), 'not committed\n')
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue })).state, 'dirty-worktree')
  rmSync(join(path, 'scratch.txt'))
  writeFileSync(join(root, 'scratch.txt'), 'main dirt\n')
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue })).state, 'dirty-main')
  rmSync(join(root, 'scratch.txt'))
  // Untracked Baton project data is not dirty user work.
  mkdirSync(join(root, '.baton', 'issues'), { recursive: true })
  writeFileSync(join(root, '.baton', 'issues', 'x.json'), '{}\n')
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue })).state, 'ready')
  git(root, 'checkout', '-q', '-b', 'feature')
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue })).state, 'not-on-target')
})

test('not accepted, missing branch and no allowed local method are reported without merging', async t => {
  const { root, worktree } = await withBranch(t)
  const issue = { workspace: root, issueId: 'issue-1', worktree }
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue, accepted: false })).state, 'not-accepted')
  const none = await inspectLocalMerge({ exec: execGit, ...issue, accepted: true, allowed: { squash: false, merge: false, rebase: true } })
  assert.equal(none.state, 'no-method')
  git(root, 'worktree', 'remove', join(root, worktree.path))
  git(root, 'branch', '-D', worktree.branch)
  assert.equal((await inspectLocalMerge({ exec: execGit, ...issue, accepted: true })).state, 'missing-branch')
})

test('the merge commit message carries the branch and method trailers', () => {
  const message = mergeCommitMessage({ title: 'Fix login\nsecond line', issueId: 'issue-1', branch: 'baton/issue-1', head: 'abc1234', method: 'squash' })
  assert.match(message, /^Fix login second line\n\nBaton-Loop-Issue: issue-1\nBaton-Loop-Head: abc1234\nBaton-Loop-Branch: baton\/issue-1\nBaton-Loop-Method: squash\n$/)
})
