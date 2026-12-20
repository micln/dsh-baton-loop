/**
 * Local git side of the manual worktree merge actions.
 *
 * `inspectLocalMerge` is read-only: it resolves the repository's main branch,
 * checks for conflicts with `git merge-tree --write-tree`, rejects a dirty main
 * workspace or worktree, and decides whether squash or a merge commit is
 * allowed. `mergeLocally` then performs that merge:
 *
 * - squash (default): `git merge --squash` + one commit carrying
 *   `Baton-Loop-Issue` / `Baton-Loop-Head` trailers, so a later status can tell
 *   that this exact branch head was merged even though it is not an ancestor;
 * - merge: `git merge --no-ff` (used when the repository does not allow squash).
 *
 * Every git call goes through an injected `exec(args, { cwd, timeoutMs })`.
 * Nothing here pushes or touches the remote. Design: docs/guides/WORKTREE.md.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const DEFAULT_TIMEOUT_MS = 30_000

function messageOf(error) {
  if (error === null || error === undefined) return 'unknown error'
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const text = stderr !== '' ? stderr : String(error.message ?? error)
  return text.replace(/\s+/g, ' ').trim().slice(0, 500) || 'unknown error'
}

async function runGit(exec, args, cwd, timeoutMs) {
  try {
    return (await exec(args, { cwd, timeoutMs }))?.stdout ?? ''
  } catch (error) {
    throw new Error(messageOf(error), { cause: error })
  }
}

async function refSha(exec, workspace, ref, timeoutMs) {
  try {
    const out = await exec(['rev-parse', '--verify', '--quiet', ref], { cwd: workspace, timeoutMs })
    const sha = String(out?.stdout ?? '').trim()
    return sha === '' ? undefined : sha
  } catch (error) {
    if (error?.code === 1) return undefined
    throw error
  }
}

async function isAncestor(exec, workspace, ancestor, descendant, timeoutMs) {
  try {
    await exec(['merge-base', '--is-ancestor', ancestor, descendant], { cwd: workspace, timeoutMs })
    return true
  } catch (error) {
    if (error?.code === 1) return false
    throw error
  }
}

async function hasMergeConflict(exec, workspace, targetSha, headSha, timeoutMs) {
  try {
    await exec(['merge-tree', '--write-tree', targetSha, headSha], { cwd: workspace, timeoutMs })
    return false
  } catch (error) {
    // `git merge-tree --write-tree` exits 1 when the merge has conflicts and
    // writes the tree object only when it is clean.
    if (error?.code === 1) return true
    throw error
  }
}

/** Untracked Baton project data (`.baton/`) is not dirty user work. */
function mainChanges(statusText) {
  return String(statusText).split('\n').map(line => line.trimEnd()).filter(line => {
    if (line === '') return false
    if (!line.startsWith('?? ')) return true
    const path = line.slice(3).replace(/^"|"$/g, '')
    return !(path === '.baton' || path.startsWith('.baton/'))
  })
}

/**
 * Resolve the repository main branch the same way a user would name it:
 * `origin/HEAD` when that local branch exists, then local `master` / `main`,
 * then the branch currently checked out in the main workspace.
 *
 * @returns the branch name.
 * @throws when the workspace is not a git repository or no branch resolves.
 */
export async function resolveTargetBranch({ exec, workspace, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  try {
    await runGit(exec, ['rev-parse', '--show-toplevel'], workspace, timeoutMs)
  } catch (error) {
    throw new Error(`not a git repository: ${messageOf(error)}`, { cause: error })
  }
  let originHead = ''
  try {
    originHead = String(await runGit(exec, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], workspace, timeoutMs)).trim()
  } catch { /* optional */ }
  let current = ''
  try {
    current = String(await runGit(exec, ['symbolic-ref', '--quiet', '--short', 'HEAD'], workspace, timeoutMs)).trim()
  } catch { /* detached HEAD */ }
  const candidates = []
  if (originHead !== '') candidates.push(originHead.replace(/^[^/]+\//, ''))
  candidates.push('master', 'main')
  if (current !== '') candidates.push(current)
  for (const name of [...new Set(candidates)]) {
    if (name === '' || name === undefined) continue
    if (await refSha(exec, workspace, `refs/heads/${name}`, timeoutMs) !== undefined) return name
  }
  throw new Error('cannot determine the main branch (no resolved local branch)')
}

/** The commit at `refs/heads/<branch>`, or undefined when the branch is missing. */
export async function readBranchHead({ exec, workspace, branch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (typeof branch !== 'string' || branch === '') throw new Error('branch name is required')
  return refSha(exec, workspace, `refs/heads/${branch}`, timeoutMs)
}

/** Read a commit trailer we wrote on an earlier squash merge of this branch head. */
async function findSquashMerge({ exec, workspace, issueId, head, target, timeoutMs }) {
  const marker = `Baton-Loop-Issue: ${issueId}`
  const stdout = await runGit(exec, [
    'log', target, '--fixed-strings', `--grep=${marker}`, '--format=%H%x00%B%x1e',
  ], workspace, timeoutMs)
  for (const record of String(stdout).split('\x1e')) {
    const [commitRaw, bodyRaw] = record.split('\0')
    const commit = String(commitRaw ?? '').trim()
    if (commit === '') continue
    const found = /^Baton-Loop-Head:\s*([0-9a-fA-F]{7,64})\s*$/m.exec(String(bodyRaw ?? ''))
    if (found !== null && found[1].toLowerCase() === head.toLowerCase()) return { commit }
  }
  return undefined
}

/** Which local merge method the repository settings allow; squash is the default. */
export function chooseLocalMethod(allowed) {
  if (allowed === null || allowed === undefined) return 'squash'
  if (allowed.squash === true) return 'squash'
  if (allowed.merge === true) return 'merge'
  return null
}

/**
 * Read-only local merge status.
 *
 * @returns `{ state, canMerge, reason, branch, target, head, method, via?, commit? }`.
 *   states: not-accepted | unavailable | missing-branch | merged | conflict |
 *   dirty-worktree | dirty-main | not-on-target | no-method | ready.
 */
export async function inspectLocalMerge({
  exec, workspace, issueId, worktree, accepted, allowed = null, term = 'PR/MR', timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const base = {
    state: 'unavailable', canMerge: false, reason: null,
    branch: typeof worktree?.branch === 'string' ? worktree.branch : null,
    target: null, head: null, method: null,
  }
  if (accepted !== true) return { ...base, state: 'not-accepted', reason: '验收通过后才能合并到主分支' }
  if (typeof issueId !== 'string' || issueId === '') return { ...base, state: 'unavailable', reason: '需求 id 缺失' }
  if (typeof workspace !== 'string' || workspace === '' || !existsSync(workspace)) {
    return { ...base, state: 'unavailable', reason: '工作区目录不存在' }
  }
  if (typeof worktree?.branch !== 'string' || worktree.branch === '' || typeof worktree?.path !== 'string') {
    return { ...base, state: 'unavailable', reason: 'worktree 记录不完整' }
  }
  try {
    let target
    try {
      target = await resolveTargetBranch({ exec, workspace, timeoutMs })
    } catch (error) {
      return { ...base, state: 'unavailable', reason: `无法确定主分支：${messageOf(error)}` }
    }
    base.target = target
    let head
    let targetSha
    try {
      head = await readBranchHead({ exec, workspace, branch: worktree.branch, timeoutMs })
      targetSha = await refSha(exec, workspace, `refs/heads/${target}`, timeoutMs)
    } catch (error) {
      return { ...base, state: 'unavailable', reason: `读取 git 分支失败：${messageOf(error)}` }
    }
    if (head === undefined) {
      return { ...base, state: 'missing-branch', reason: `找不到分支 ${worktree.branch}（可能已被删除）` }
    }
    base.head = head
    if (targetSha === undefined) {
      return { ...base, state: 'unavailable', reason: `找不到本地主分支 ${target}` }
    }
    if (await isAncestor(exec, workspace, head, targetSha, timeoutMs)) {
      return { ...base, state: 'merged', reason: `分支已合并到 ${target}`, via: 'git' }
    }
    const squash = await findSquashMerge({ exec, workspace, issueId, head, target, timeoutMs })
    if (squash !== undefined) {
      return { ...base, state: 'merged', reason: `已通过 squash 提交 ${squash.commit.slice(0, 7)} 合并到 ${target}`, via: 'git', commit: squash.commit }
    }
    if (await hasMergeConflict(exec, workspace, targetSha, head, timeoutMs)) {
      return { ...base, state: 'conflict', reason: `与 ${target} 有冲突，需要先解决冲突` }
    }
    const treePath = resolve(workspace, worktree.path)
    if (existsSync(treePath)) {
      let statusText
      try {
        statusText = (await exec(['status', '--porcelain', '--untracked-files=all'], { cwd: treePath, timeoutMs }))?.stdout ?? ''
      } catch (error) {
        return { ...base, state: 'unavailable', reason: `无法读取 worktree 状态：${messageOf(error)}` }
      }
      if (String(statusText).trim() !== '') {
        return { ...base, state: 'dirty-worktree', reason: 'worktree 里还有未提交改动，请先提交' }
      }
    }
    let statusText
    try {
      statusText = (await exec(['status', '--porcelain', '--untracked-files=all'], { cwd: workspace, timeoutMs }))?.stdout ?? ''
    } catch (error) {
      return { ...base, state: 'unavailable', reason: `无法读取主工作区状态：${messageOf(error)}` }
    }
    const changes = mainChanges(statusText)
    if (changes.length > 0) {
      return { ...base, state: 'dirty-main', reason: `主工作区有未提交改动（${changes[0].slice(3).slice(0, 80)}）` }
    }
    let current = ''
    try {
      current = String((await exec(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: workspace, timeoutMs }))?.stdout ?? '').trim()
    } catch { /* detached HEAD */ }
    if (current === '') {
      return { ...base, state: 'not-on-target', reason: `主工作区处于 detached HEAD，请先切到 ${target}` }
    }
    if (current !== target) {
      return { ...base, state: 'not-on-target', reason: `主工作区当前在 ${current}，请先切回 ${target}` }
    }
    const method = chooseLocalMethod(allowed)
    if (method === null) {
      return { ...base, state: 'no-method', reason: `仓库不允许 squash 或 merge commit 合并，请走 ${term}` }
    }
    return { ...base, state: 'ready', canMerge: true, method }
  } catch (error) {
    return { ...base, state: 'unavailable', reason: `无法检查本地合并状态：${messageOf(error)}` }
  }
}

/** Commit message of a local merge, with trailers that let status recognise squash. */
export function mergeCommitMessage({ title, issueId, branch, head, method }) {
  const subject = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || branch
  return [
    subject,
    '',
    `Baton-Loop-Issue: ${issueId}`,
    `Baton-Loop-Head: ${head}`,
    `Baton-Loop-Branch: ${branch}`,
    `Baton-Loop-Method: ${method}`,
    '',
  ].join('\n')
}

async function rollback(exec, workspace, oldSha, timeoutMs) {
  try { await exec(['merge', '--abort'], { cwd: workspace, timeoutMs }) } catch { /* squash has no merge state */ }
  try { await exec(['reset', '--hard', oldSha], { cwd: workspace, timeoutMs }) } catch { /* report original failure */ }
}

/**
 * Merge the requirement branch into the main workspace locally.
 *
 * @returns `{ commit, method }`.
 * @throws after restoring the main workspace when the merge or commit fails.
 */
export async function mergeLocally({
  exec, workspace, issueId, worktree, title, target, head, method, timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (typeof target !== 'string' || target === '' || typeof head !== 'string' || head === '') {
    throw new Error('本地合并缺少目标分支或提交')
  }
  if (method !== 'squash' && method !== 'merge') throw new Error(`不支持的本地合并方式：${method}`)
  let oldSha
  try {
    oldSha = String((await runGit(exec, ['rev-parse', target], workspace, timeoutMs)).trim())
  } catch (error) {
    throw new Error(`本地合并失败：${messageOf(error)}`, { cause: error })
  }
  const message = mergeCommitMessage({ title, issueId, branch: worktree.branch, head, method })
  try {
    if (method === 'squash') {
      await runGit(exec, ['merge', '--squash', head], workspace, timeoutMs)
      await runGit(exec, ['commit', '-m', message], workspace, timeoutMs)
    } else {
      await runGit(exec, ['merge', '--no-ff', '--no-edit', '-m', message, head], workspace, timeoutMs)
    }
    const commit = String((await runGit(exec, ['rev-parse', 'HEAD'], workspace, timeoutMs))).trim()
    return { commit, method }
  } catch (error) {
    await rollback(exec, workspace, oldSha, timeoutMs)
    throw new Error(`本地合并失败：${messageOf(error)}`, { cause: error })
  }
}
