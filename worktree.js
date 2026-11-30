/**
 * Optional per-requirement git worktree (`worktreeMode: 'per-issue'`).
 *
 * Off by default. When a project turns it on, starting a requirement first
 * creates `<workspace>/.baton/worktrees/<issueId>` on branch `baton/<issueId>`
 * (from `config.worktreeBase`, default HEAD) and hides that directory through
 * the repository's `info/exclude`, so no tracked file changes. Settling the
 * requirement (accepted or closed, after its session retired) removes a clean
 * worktree with a plain `git worktree remove` and keeps the branch.
 *
 * Every git call goes through an injected `exec(args, { cwd, timeoutMs })`, so
 * the module is tested offline; the default runs `execFile('git', …)` with a
 * timeout. Design and boundaries: docs/WORKTREE.md.
 */
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Values the `worktreeMode` setting accepts; the first is the default. */
export const WORKTREE_MODES = Object.freeze(['off', 'per-issue'])
/** Worktree directory relative to the workspace root (POSIX separators, persisted). */
export const WORKTREE_DIR = '.baton/worktrees'
/** Line kept in `<git-common-dir>/info/exclude`. */
export const EXCLUDE_LINE = '.baton/worktrees/'
/** Default bound on one git command. */
export const WORKTREE_TIMEOUT_MS = 30_000

const ISSUE_ID = /^[A-Za-z0-9_-]{1,200}$/
const SETTLED = new Set(['accepted', 'closed'])

/** Branch a requirement's worktree is checked out on. */
export function worktreeBranch(issueId) {
  return `baton/${issueId}`
}

/** Run `git <args>`; a failure rejects with `code` (exit code or errno) and `stderr`. */
export function execGit(args, { cwd, timeoutMs = WORKTREE_TIMEOUT_MS } = {}) {
  return new Promise((done, fail) => {
    execFile('git', args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }, (error, stdout, stderr) => {
      if (error) {
        fail(Object.assign(error, { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }))
        return
      }
      done({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

function gitMessage(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
  return stderr !== '' ? stderr : String(error?.message ?? error)
}

function notARepository(error) {
  return typeof error?.code === 'number' && /not a git repository/i.test(String(error?.stderr ?? ''))
}

function real(path) {
  try { return realpathSync(path) } catch { return resolve(path) }
}

/** Add `.baton/worktrees/` to the repository's info/exclude once. */
export function ensureExcluded(commonDir) {
  const file = join(commonDir, 'info', 'exclude')
  const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const lines = current.split(/\r?\n/).map(line => line.trim())
  if (lines.includes(EXCLUDE_LINE) || lines.includes(`/${EXCLUDE_LINE}`)) return false
  mkdirSync(join(commonDir, 'info'), { recursive: true })
  const prefix = current === '' || current.endsWith('\n') ? '' : '\n'
  appendFileSync(file, `${prefix}# Baton Loop per-requirement worktrees\n${EXCLUDE_LINE}\n`)
  return true
}

/** Parse `git worktree list --porcelain` into `{ path, branch }` rows. */
export function parseWorktreeList(text) {
  const rows = []
  let row
  for (const line of String(text).split('\n')) {
    if (line.startsWith('worktree ')) { row = { path: line.slice(9), branch: null }; rows.push(row) }
    else if (row && line.startsWith('branch ')) row.branch = line.slice(7)
  }
  return rows
}

/**
 * Create (or reuse) the worktree of one requirement.
 *
 * @returns `{ status: 'not-git', reason }` when the workspace is not inside a
 *   git repository; otherwise `{ status: 'created'|'reused', worktree }` where
 *   `worktree = { path, branch, base }` (`path` relative to the workspace).
 * @throws when git is unavailable or any git step fails.
 */
export async function ensureWorktree({ exec = execGit, workspace, issueId, base, timeoutMs = WORKTREE_TIMEOUT_MS }) {
  if (typeof issueId !== 'string' || !ISSUE_ID.test(issueId)) throw new Error(`invalid requirement id for a worktree: ${issueId}`)
  if (typeof workspace !== 'string' || workspace === '' || !existsSync(workspace)) throw new Error(`worktree: workspace missing: ${workspace}`)
  const git = (args, cwd = workspace) => exec(args, { cwd, timeoutMs })
  try {
    await git(['rev-parse', '--show-toplevel'])
  } catch (error) {
    if (notARepository(error)) return { status: 'not-git', reason: gitMessage(error) }
    throw new Error(`worktree: git unavailable: ${gitMessage(error)}`, { cause: error })
  }
  const step = async (label, args) => {
    try { return (await git(args)).stdout.trim() } catch (error) {
      throw new Error(`worktree: ${label} failed: ${gitMessage(error)}`, { cause: error })
    }
  }
  const commonDir = resolve(workspace, await step('git-common-dir', ['rev-parse', '--git-common-dir']))
  ensureExcluded(commonDir)
  const branch = worktreeBranch(issueId)
  const relative = `${WORKTREE_DIR}/${issueId}`
  const target = join(workspace, '.baton', 'worktrees', issueId)
  const baseRef = typeof base === 'string' && base.trim() !== '' ? base.trim() : 'HEAD'
  const baseSha = await step('resolve base', ['rev-parse', '--verify', `${baseRef}^{commit}`])
  const forkPoint = async () => {
    try { return (await git(['merge-base', baseSha, branch])).stdout.trim() || baseSha } catch { return baseSha }
  }
  const listed = parseWorktreeList(await step('worktree list', ['worktree', 'list', '--porcelain']))
  const registered = listed.find(row => real(row.path) === real(target))
  if (registered !== undefined) {
    if (registered.branch !== `refs/heads/${branch}`) {
      throw new Error(`worktree: ${relative} is registered on ${registered.branch ?? 'a detached HEAD'}, not ${branch}`)
    }
    return { status: 'reused', worktree: { path: relative, branch, base: await forkPoint() } }
  }
  if (existsSync(target)) throw new Error(`worktree: ${relative} exists but is not a registered worktree; inspect it by hand`)
  let branchExists = true
  try { await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) } catch (error) {
    if (error?.code !== 1) throw new Error(`worktree: branch lookup failed: ${gitMessage(error)}`, { cause: error })
    branchExists = false
  }
  if (branchExists) {
    await step('worktree add', ['worktree', 'add', target, branch])
    return { status: 'created', worktree: { path: relative, branch, base: await forkPoint() } }
  }
  await step('worktree add', ['worktree', 'add', '-b', branch, target, baseSha])
  return { status: 'created', worktree: { path: relative, branch, base: baseSha } }
}

/**
 * Remove a requirement's worktree only when it is clean; never `--force`, and
 * the branch is kept.
 *
 * @returns `{ status: 'removed' | 'dirty' | 'missing', detail? }`.
 * @throws when a git step fails.
 */
export async function removeWorktree({ exec = execGit, workspace, worktree, timeoutMs = WORKTREE_TIMEOUT_MS }) {
  const target = resolve(workspace, worktree.path)
  if (!existsSync(target)) return { status: 'missing' }
  const status = await exec(['status', '--porcelain'], { cwd: target, timeoutMs })
  const dirty = status.stdout.trim()
  if (dirty !== '') return { status: 'dirty', detail: dirty.split('\n').slice(0, 5).join('; ') }
  await exec(['worktree', 'remove', target], { cwd: workspace, timeoutMs })
  return { status: 'removed' }
}

/**
 * Plugin wiring: `prepare(issue)` before a requirement's session is created,
 * `settle(event)` after a dispatched event, `cleanup(issueId)` when its session
 * retired. `cleanup` and `settle` never throw: the host does not catch plugin
 * errors, so failures land in `runtime.status.lastWorktreeError`.
 *
 * @param deps.runtime plugin runtime (`status`).
 * @param deps.config live config (`worktreeBase`, `worktreeTimeoutMs`).
 * @param deps.knob per-project setting lookup.
 * @param deps.readIssue `(issueId) => issue | undefined`.
 * @param deps.tracked `() => sessionIds` the retirement still owns.
 * @param deps.trace debug sink.
 * @param deps.exec optional git runner (tests).
 */
export function createWorktrees({ runtime, config, knob, readIssue, tracked = () => [], trace = () => {}, exec }) {
  const run = exec ?? execGit
  const inflight = new Set()
  const timeoutMs = () => config.worktreeTimeoutMs ?? WORKTREE_TIMEOUT_MS

  async function prepare(issue) {
    if (knob(issue, 'worktreeMode') !== 'per-issue') return undefined
    const result = await ensureWorktree({
      exec: run, workspace: issue.workspacePath, issueId: issue.id, base: config.worktreeBase, timeoutMs: timeoutMs(),
    })
    if (result.status === 'not-git') {
      runtime.status.lastWorktree = { issueId: issue.id, status: 'skipped-not-git', reason: result.reason, at: Date.now() }
      trace(`worktree:skip ${issue.id} not a git repository`)
      return undefined
    }
    runtime.status.lastWorktree = { issueId: issue.id, status: result.status, ...result.worktree, at: Date.now() }
    trace(`worktree:${result.status} ${issue.id} ${result.worktree.path}`)
    return result.worktree
  }

  async function cleanup(issueId) {
    if (inflight.has(issueId)) return
    inflight.add(issueId)
    try {
      const issue = readIssue(issueId)
      const worktree = issue?.worktree
      if (!SETTLED.has(issue?.state) || typeof worktree?.path !== 'string' || typeof issue.workspacePath !== 'string') return
      const result = await removeWorktree({ exec: run, workspace: issue.workspacePath, worktree, timeoutMs: timeoutMs() })
      runtime.status.lastWorktreeCleanup = { issueId, ...result, path: worktree.path, branch: worktree.branch, at: Date.now() }
      trace(`worktree:cleanup ${issueId} ${result.status}`)
    } catch (error) {
      runtime.status.lastWorktreeError = `cleanup ${issueId}: ${gitMessage(error)}`
      trace(`worktree:cleanup-failed ${issueId} ${gitMessage(error)}`)
    } finally {
      inflight.delete(issueId)
    }
  }

  function settle(event) {
    try {
      const settles = event.type === 'issue.closed' || (event.type === 'issue.reviewed' && event.payload?.verdict === 'accept')
      if (!settles) return
      const issueId = event.payload?.issueId ?? event.subject?.id
      const issue = typeof issueId === 'string' ? readIssue(issueId) : undefined
      if (issue?.worktree === undefined || issue.worktree === null) return
      // A still-tracked session is retired first; its onRetire runs cleanup.
      if (typeof issue.leadSessionId === 'string' && tracked().includes(issue.leadSessionId)) return
      void cleanup(issueId)
    } catch (error) {
      runtime.status.lastWorktreeError = `settle: ${String(error?.message ?? error)}`
    }
  }

  return { prepare, cleanup, settle }
}
