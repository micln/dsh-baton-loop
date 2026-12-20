import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  choosePrMethod, createProviderPr, inspectProviderPr, listBranchPrs, mergeProviderPr,
  prMergeability, prTerm, readAllowedMethods, readPrView, resolveProvider, termForUrl,
} from '../../src/integrations/worktree-pr.js'

const json = value => JSON.stringify(value)
function fakeRun(handler) {
  const calls = []
  const run = async (file, args, options) => {
    calls.push({ file, args, options })
    const result = await handler(file, args, options)
    if (result instanceof Error) throw result
    return typeof result === 'string' ? { stdout: result, stderr: '' } : { stdout: json(result), stderr: '' }
  }
  return { run, calls }
}
function failing(stderr) { return Object.assign(new Error('command failed'), { stderr }) }

test('GitHub is called PR; GitLab and Gitea are called MR', () => {
  assert.equal(prTerm('gh'), 'PR')
  assert.equal(prTerm('glab'), 'MR')
  assert.equal(prTerm('gt'), 'MR')
  assert.equal(prTerm(undefined), 'MR')
  assert.equal(termForUrl('https://github.example/o/r/pull/1'), 'PR')
  assert.equal(termForUrl('https://gitlab.example/o/r/-/merge_requests/1'), 'MR')
})

test('gh list carries mergeability and list/view normalize fields', async () => {
  const { run, calls } = fakeRun(file => file === 'gh'
    ? [{ number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', state: 'OPEN', headRefName: 'baton/issue-1', headRefOid: 'abc', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', isDraft: false, baseRefName: 'master' }]
    : '[]')
  const list = await listBranchPrs({ provider: 'gh', branch: 'baton/issue-1', cwd: '/repo', run })
  assert.equal(calls[0].file, 'gh')
  assert.deepEqual(list[0], {
    number: 7, url: 'https://github.com/o/r/pull/7', title: 'T', state: 'open',
    branch: 'baton/issue-1', sha: 'abc', base: 'master', draft: false,
    mergeable: 'mergeable', mergeState: 'clean',
  })
  const viewFake = fakeRun(file => ({
    state: 'OPEN', url: 'https://github.com/o/r/pull/7', number: 7, title: 'T',
    isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY',
    headRefName: 'baton/issue-1', headRefOid: 'abc', baseRefName: 'master',
  }))
  const view = await readPrView({ provider: 'gh', pr: list[0], cwd: '/repo', run: viewFake.run })
  assert.equal(view.mergeable, 'conflicting')
  assert.equal(view.mergeState, 'dirty')
  assert.equal(prMergeability('gh', view).canMerge, false)
  assert.match(prMergeability('gh', view).reason, /冲突/)
})

test('mergeability mapping is conservative for GitHub, GitLab and Gitea states', () => {
  const gh = (mergeable, mergeState, extra = {}) => prMergeability('gh', { state: 'open', mergeable, mergeState, ...extra })
  assert.equal(gh('mergeable', 'clean').canMerge, true)
  assert.equal(gh('mergeable', 'unstable').canMerge, true)
  assert.equal(gh('conflicting', 'dirty').canMerge, false)
  assert.equal(gh('mergeable', 'blocked').canMerge, false)
  assert.equal(gh('mergeable', 'behind').canMerge, false)
  assert.equal(gh('unknown', 'unknown').canMerge, false)
  assert.equal(gh('mergeable', 'clean', { draft: true }).canMerge, false)
  const glab = (mergeState, extra = {}) => prMergeability('glab', { state: 'open', mergeState, ...extra })
  assert.equal(glab('mergeable').canMerge, true)
  assert.equal(glab('conflict').canMerge, false)
  assert.equal(glab('mergeable', { hasConflicts: true }).canMerge, false)
  assert.equal(glab('ci_must_pass').canMerge, false)
  assert.equal(glab('not_approved').canMerge, false)
  assert.equal(glab('need_rebase').canMerge, false)
  assert.equal(glab('draft_status').canMerge, false)
  assert.equal(prMergeability('gt', { state: 'open', mergeable: true, mergeState: 'clean' }).canMerge, true)
  assert.equal(prMergeability('gt', { state: 'open', mergeable: false, mergeState: 'dirty' }).canMerge, false)
  assert.equal(prMergeability('gt', { state: 'open', mergeable: true, mergeState: 'blocked' }).canMerge, false)
  assert.equal(prMergeability('gt', { state: 'open', mergeable: true, mergeState: 'unknown' }).canMerge, false)
})

test('repository settings choose squash first, then merge commit, then rebase', async () => {
  assert.equal(choosePrMethod('gh', { squash: true, merge: true, rebase: true }), 'squash')
  assert.equal(choosePrMethod('gh', { squash: false, merge: true, rebase: true }), 'merge')
  assert.equal(choosePrMethod('gh', { squash: false, merge: false, rebase: true }), 'rebase')
  assert.equal(choosePrMethod('gh', { squash: false, merge: false, rebase: false }), null)
  assert.equal(choosePrMethod('gh', null), 'squash')
  assert.equal(choosePrMethod('glab', { squash: false, merge: true, rebase: false }), 'default')
  assert.equal(choosePrMethod('glab', { squash: true, merge: true, rebase: false }), 'squash')
  const ghSettings = fakeRun(() => ({ squashMergeAllowed: false, mergeCommitAllowed: true, rebaseMergeAllowed: false }))
  assert.deepEqual(
    await readAllowedMethods({ provider: 'gh', cwd: '/repo', run: ghSettings.run }),
    { squash: false, merge: true, rebase: false },
  )
  const glabSettings = fakeRun(() => ({ merge_method: 'ff', squash_option: 'never' }))
  assert.deepEqual(
    await readAllowedMethods({ provider: 'glab', cwd: '/repo', run: glabSettings.run }),
    { squash: false, merge: false, rebase: false },
  )
  assert.equal(await readAllowedMethods({ provider: 'gh', cwd: '/repo', run: fakeRun(() => failing('offline')).run }), null)
})

test('inspectProviderPr picks open first, then matching merged, closed or none', async () => {
  const base = { number: 1, url: 'https://github.com/o/r/pull/1', title: 'T', branch: 'baton/issue-1', sha: 'abc', base: 'master', draft: false }
  const openHandler = (file, args) => args[1] === 'list'
    ? [{ ...base, state: 'OPEN', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: 'abc', headRefName: 'baton/issue-1' }]
    : { ...base, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefName: 'baton/issue-1', headRefOid: 'abc', baseRefName: 'master' }
  const open = await inspectProviderPr({ provider: 'gh', branch: 'baton/issue-1', head: 'abc', cwd: '/repo', run: fakeRun(openHandler).run })
  assert.equal(open.state, 'open')
  assert.equal(open.canMerge, true)

  const listOnly = await inspectProviderPr({ provider: 'glab', branch: 'baton/issue-1', head: 'abc', cwd: '/repo', run: fakeRun(() => [{ iid: 3, web_url: 'https://gitlab/x/-/merge_requests/3', title: 'x', state: 'merged', source_branch: 'baton/issue-1', sha: 'abc' }]).run })
  assert.equal(listOnly.state, 'merged')
  assert.equal(listOnly.canMerge, false)

  const mismatched = await inspectProviderPr({ provider: 'glab', branch: 'baton/issue-1', head: 'new', cwd: '/repo', run: fakeRun(() => [{ iid: 3, web_url: 'https://gitlab/x/-/merge_requests/3', title: 'x', state: 'merged', source_branch: 'baton/issue-1', sha: 'old' }]).run })
  assert.equal(mismatched.state, 'none')

  const closed = await inspectProviderPr({ provider: 'glab', branch: 'baton/issue-1', head: 'new', cwd: '/repo', run: fakeRun(() => [{ iid: 3, web_url: 'https://gitlab/x/-/merge_requests/3', title: 'x', state: 'closed', source_branch: 'baton/issue-1', sha: 'abc' }]).run })
  assert.equal(closed.state, 'closed')

  const none = await inspectProviderPr({ provider: 'glab', branch: 'baton/issue-1', head: 'abc', cwd: '/repo', run: fakeRun(() => []).run })
  assert.equal(none.state, 'none')
})

test('provider resolution follows known remotes and probes unknown hosts', async () => {
  const fakeGit = (remotes) => async args => {
    if (args[0] === 'remote' && args.length === 1) return { stdout: remotes.map(r => r.name).join('\n') }
    if (args[0] === 'remote' && args[1] === 'get-url') return { stdout: remotes.find(r => r.name === args[2]).url }
    throw new Error('unexpected git call')
  }
  const noop = fakeRun(() => []).run
  assert.deepEqual(await resolveProvider({ explicit: 'glab', workspace: '/repo', branch: 'b', gitExec: fakeGit([]), run: noop }), { provider: 'glab' })
  assert.deepEqual(await resolveProvider({ workspace: '/repo', branch: 'b', gitExec: fakeGit([{ name: 'origin', url: 'git@github.com:o/r.git' }]), run: noop }), { provider: 'gh' })
  const ambiguous = await resolveProvider({
    workspace: '/repo', branch: 'b',
    gitExec: fakeGit([{ name: 'origin', url: 'https://github.com/o/r.git' }, { name: 'upstream', url: 'https://gitlab.com/o/r.git' }]), run: noop,
  })
  assert.equal(ambiguous.provider, null)
  assert.match(ambiguous.error, /不同平台/)
  const unknown = await resolveProvider({
    workspace: '/repo', branch: 'b',
    gitExec: fakeGit([{ name: 'origin', url: 'https://code.example/o/r.git' }]),
    run: fakeRun(file => file === 'gh' ? failing('not found') : []).run,
  })
  assert.equal(unknown.provider, 'glab')
})

test('creating a PR parses its URL and the provider-specific commands carry the right flags', async () => {
  const gh = fakeRun(file => {
    assert.equal(file, 'gh')
    return 'https://github.com/o/r/pull/42\n'
  })
  const created = await createProviderPr({ provider: 'gh', branch: 'baton/issue-1', target: 'master', title: 'T', body: 'B', cwd: '/repo', run: gh.run })
  assert.equal(created.url, 'https://github.com/o/r/pull/42')
  assert.equal(created.number, 42)
  assert.deepEqual(gh.calls[0].args.slice(0, 5), ['pr', 'create', '--base', 'master', '--head'])
  const glab = fakeRun(() => 'https://gitlab.example/o/r/-/merge_requests/9\n')
  const createdGlab = await createProviderPr({ provider: 'glab', branch: 'b', target: 'main', title: 'T', body: 'B', cwd: '/repo', run: glab.run })
  assert.equal(createdGlab.number, 9)
  assert.ok(glab.calls[0].args.includes('--push=false'))
  const gt = fakeRun(() => 'https://gitea.example/o/r/pulls/5\n')
  const createdGt = await createProviderPr({ provider: 'gt', branch: 'b', target: 'main', title: 'T', body: 'B', cwd: '/repo', run: gt.run })
  assert.equal(createdGt.number, 5)
  assert.ok(gt.calls[0].args.includes('--yes'))
})

test('merging uses squash by default, keeps branches and respects fallback', async () => {
  const pr = { url: 'https://github.com/o/r/pull/1', number: 1, sha: 'abc' }
  const gh = fakeRun(() => '')
  assert.deepEqual(await mergeProviderPr({ provider: 'gh', pr, method: 'squash', cwd: '/repo', run: gh.run }), { method: 'squash' })
  const args = gh.calls[0].args
  assert.ok(args.includes('--squash') && args.includes('--delete-branch=false'))
  assert.deepEqual(args.slice(-2), ['--match-head-commit', 'abc'])
  const ghMerge = fakeRun(() => '')
  await mergeProviderPr({ provider: 'gh', pr, method: 'merge', cwd: '/repo', run: ghMerge.run })
  assert.ok(ghMerge.calls[0].args.includes('--merge'))
  const glab = fakeRun(() => '')
  await mergeProviderPr({ provider: 'glab', pr: { number: 2, sha: 'abc' }, method: 'squash', cwd: '/repo', run: glab.run })
  assert.ok(glab.calls[0].args.includes('--squash') && glab.calls[0].args.includes('--remove-source-branch=false'))
  const gtFallback = fakeRun((file, args) => args.some(a => a === '--squash') ? failing('squash merges are disabled in o/r') : '')
  assert.deepEqual(await mergeProviderPr({ provider: 'gt', pr: { number: 2, sha: 'abc' }, method: 'squash', cwd: '/repo', run: gtFallback.run }), { method: 'default' })
  assert.equal(gtFallback.calls.length, 2)
  assert.ok(!gtFallback.calls[1].args.includes('--squash'))
})
