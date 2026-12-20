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
 * timeout. Design and boundaries: docs/guides/WORKTREE.md.
 */
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execCli } from './mr-watch.js'
import { inspectLocalMerge, mergeLocally, readBranchHead } from './worktree-merge.js'
import {
  choosePrMethod, createProviderPr, inspectProviderPr, mergeProviderPr, prTerm,
  readAllowedMethods, resolveProvider, termForUrl,
} from './worktree-pr.js'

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
      // Pin git's messages to the C locale. `notARepository` matches stderr
      // text, and a localized git (zh_CN prints "致命错误：不是 Git 仓库…")
      // would otherwise make a non-git workspace look like a git failure.
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        LANG: 'C',
        LC_ALL: 'C',
        LC_MESSAGES: 'C',
      },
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

// English (from the pinned C locale) plus the zh_CN wording, for callers that
// inject their own `exec` without going through `execGit`'s environment.
const NOT_A_REPOSITORY = /not a git repository|不是\s*git\s*仓库/i

function notARepository(error) {
  return typeof error?.code === 'number' && NOT_A_REPOSITORY.test(String(error?.stderr ?? ''))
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
 * @param deps.cliExec optional host CLI runner (tests).
 * @param deps.linkIssue record a created/merged PR on the requirement.
 */
export function createWorktrees({
  runtime, config, knob, readIssue, tracked = () => [], trace = () => {},
  exec, cliExec, linkIssue,
}) {
  const run = exec ?? execGit
  const runCli = cliExec ?? execCli
  const inflight = new Set()
  const actionLocks = new Map()
  const timeoutMs = () => config.worktreeTimeoutMs ?? WORKTREE_TIMEOUT_MS

  function errorText(error) {
    return String(error?.stderr || error?.message || error || 'unknown error').replace(/\s+/g, ' ').trim().slice(0, 500)
  }

  async function serialize(issueId, fn) {
    const previous = actionLocks.get(issueId) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(fn)
    actionLocks.set(issueId, current)
    try { return await current } finally {
      if (actionLocks.get(issueId) === current) actionLocks.delete(issueId)
    }
  }

  async function prepare(issue) {
    // The requirement's own choice wins over the project/global default. It is
    // only recorded when the human/caller picked explicitly; without it the
    // historical `worktreeMode: 'per-issue'` behaviour is unchanged.
    const wanted = typeof issue?.useWorktree === 'boolean'
      ? issue.useWorktree
      : knob(issue, 'worktreeMode') === 'per-issue'
    if (!wanted) return undefined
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

  function worktreeOf(issue) {
    return issue?.worktree !== null && typeof issue?.worktree === 'object'
      && typeof issue.worktree.branch === 'string' && issue.worktree.branch !== ''
      && typeof issue.worktree.path === 'string'
      ? issue.worktree
      : null
  }

  function emptyPr(term) {
    return {
      state: 'unavailable', provider: null, term, url: null, number: null, title: null,
      sha: null, branch: null, base: null, mergeable: null, mergeState: null,
      canCreate: false, canMerge: false, action: 'none', method: null, reason: null,
    }
  }

  function prFields(pr, provider, term) {
    return {
      provider, term,
      url: typeof pr?.url === 'string' && pr.url !== '' ? pr.url : null,
      number: Number.isInteger(pr?.number) ? pr.number : null,
      title: typeof pr?.title === 'string' ? pr.title : null,
      sha: typeof pr?.sha === 'string' && pr.sha !== '' ? pr.sha : null,
      branch: typeof pr?.branch === 'string' ? pr.branch : null,
      base: typeof pr?.base === 'string' && pr.base !== '' ? pr.base : null,
      draft: pr?.draft === true,
      mergeable: typeof pr?.mergeable === 'string' ? pr.mergeable : null,
      mergeState: typeof pr?.mergeState === 'string' ? pr.mergeState : null,
    }
  }

  async function readStatus(issueId) {
    const issue = readIssue(issueId)
    if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
    const worktree = worktreeOf(issue)
    if (worktree === null) {
      return { available: false, issueId, reason: '这条需求没有 worktree' }
    }
    const timeout = timeoutMs()
    const workspace = issue.workspacePath
    const accepted = issue.state === 'accepted'
    const base = { available: true, issueId, accepted, branch: worktree.branch, path: worktree.path }
    if (!accepted) {
      return {
        ...base,
        local: {
          state: 'not-accepted', canMerge: false, reason: '验收通过后才能合并到主分支',
          branch: worktree.branch, target: null, head: null, method: null,
        },
        pr: { ...emptyPr('MR'), state: 'not-accepted', reason: '验收通过后可操作' },
      }
    }
    if (typeof workspace !== 'string' || workspace === '') {
      return {
        ...base,
        local: {
          state: 'unavailable', canMerge: false, reason: '需求没有工作区路径',
          branch: worktree.branch, target: null, head: null, method: null,
        },
        pr: { ...emptyPr('MR'), reason: '需求没有工作区路径' },
      }
    }
    let branchHead
    try {
      branchHead = await readBranchHead({ exec: run, workspace, branch: worktree.branch, timeoutMs: timeout })
    } catch { /* reported through local stderr */ }
    const linked = Array.isArray(issue.links?.prs) ? issue.links.prs : []
    const linkedUrl = linked.find(row => typeof row?.url === 'string' && row.url !== '')?.url ?? null
    let providerInfo
    try {
      const explicit = knob(issue, 'mrWatch')
      providerInfo = await resolveProvider({
        explicit: ['gh', 'glab', 'gt'].includes(explicit) ? explicit : undefined,
        workspace, branch: worktree.branch, gitExec: run, run: runCli, timeoutMs: timeout,
      })
    } catch (error) {
      providerInfo = { provider: null, error: errorText(error) }
    }
    const provider = providerInfo.provider ?? null
    const term = provider !== null ? prTerm(provider) : termForUrl(linkedUrl)
    let allowed = null
    if (provider !== null) {
      try {
        allowed = await readAllowedMethods({ provider, cwd: workspace, run: runCli, timeoutMs: timeout })
      } catch { allowed = null }
    }
    const [localRaw, prRaw] = await Promise.all([
      inspectLocalMerge({
        exec: run, workspace, issueId, worktree, accepted: true, allowed, term, timeoutMs: timeout,
      }),
      provider === null
        ? Promise.resolve(null)
        : inspectProviderPr({
          provider, branch: worktree.branch, head: branchHead, linked, cwd: workspace,
          run: runCli, timeoutMs: timeout,
        }).catch(error => ({ state: 'unavailable', pr: null, canMerge: false, reason: errorText(error) })),
    ])
    let local = localRaw
    const mergedPrHeadMatches = prRaw?.state === 'merged'
      && (typeof prRaw.pr?.sha !== 'string' || prRaw.pr.sha === '' || prRaw.pr.sha === branchHead)
    if (local.state !== 'merged' && mergedPrHeadMatches && branchHead !== undefined) {
      local = {
        ...local, state: 'merged', canMerge: false, via: 'pr',
        reason: `已通过 ${term} 合并到 ${local.target ?? '主分支'}（本地主分支可能需要 pull）`,
      }
    }
    const basePr = prRaw === null ? emptyPr(term) : prFields(prRaw.pr, provider, term)
    let pr
    if (provider === null) {
      pr = {
        ...basePr, state: 'unavailable', provider: null, term,
        url: linkedUrl, canCreate: false, canMerge: false, action: 'none',
        reason: providerInfo.error ?? '无法识别 git 托管平台',
      }
    } else if (prRaw === null || prRaw.state === 'unavailable') {
      pr = {
        ...basePr, state: 'unavailable', canCreate: false, canMerge: false, action: 'none',
        url: basePr.url ?? linkedUrl,
        reason: prRaw?.reason ?? `无法读取 ${term} 状态`,
      }
    } else if (prRaw.state === 'open') {
      const method = choosePrMethod(provider, allowed)
      let canMerge = prRaw.canMerge && method !== null
      let reason = prRaw.canMerge ? null : prRaw.reason
      if (method === null) {
        canMerge = false
        reason = '仓库不允许 squash、merge commit 或 rebase 合并'
      }
      if (prRaw.pr?.sha && branchHead && prRaw.pr.sha !== branchHead) {
        canMerge = false
        reason = `本地分支与 ${term} 的 head 不一致，请先 push 或 pull`
      }
      pr = {
        ...basePr, state: 'open', canCreate: false, canMerge, method, action: canMerge ? 'merge' : 'none',
        reason: canMerge ? null : reason,
      }
    } else if (prRaw.state === 'merged') {
      pr = {
        ...basePr, state: 'merged', canCreate: false, canMerge: false, method: null, action: 'none',
        reason: prRaw.reason ?? `已通过 ${term} 合并（本地主分支可能需要 pull）`,
      }
    } else if (prRaw.state === 'closed') {
      const canCreate = branchHead !== undefined && local.state !== 'merged'
      pr = {
        ...basePr, state: 'closed', canCreate, canMerge: false, method: null,
        action: canCreate ? 'create' : 'none',
        reason: canCreate ? `上一个 ${term} 已关闭，可重新创建` : (local.state === 'merged' ? `分支已合并到 ${local.target}` : `找不到分支 ${worktree.branch}`),
      }
    } else {
      const canCreate = branchHead !== undefined && local.state !== 'merged'
      pr = {
        ...emptyPr(term), provider, term, state: 'none', canCreate, canMerge: false,
        method: null, action: canCreate ? 'create' : 'none',
        reason: canCreate ? null : (local.state === 'merged' ? `分支已合并到 ${local.target}` : `找不到分支 ${worktree.branch}`),
      }
    }
    return { ...base, local, pr }
  }

  async function status(issueId) {
    try {
      return await readStatus(issueId)
    } catch (error) {
      runtime.status.lastWorktreeError = `status ${issueId}: ${errorText(error)}`
      throw error
    }
  }

  async function recordLink(issueId, pr) {
    if (typeof linkIssue !== 'function' || typeof pr?.url !== 'string' || pr.url === '') return
    try {
      await linkIssue({
        issueId, kind: 'pr', url: pr.url, branch: pr.branch, number: pr.number,
        state: pr.state, sha: pr.sha,
      })
    } catch (error) {
      runtime.status.lastWorktreeLinkError = `link ${issueId}: ${errorText(error)}`
      trace(`worktree:link-failed ${issueId} ${errorText(error)}`)
    }
  }

  async function action(issueId, name) {
    return serialize(issueId, async () => {
      const issue = readIssue(issueId)
      if (issue === undefined) throw new Error(`no such requirement: ${issueId}`)
      const worktree = worktreeOf(issue)
      if (worktree === null) throw new Error('这条需求没有 worktree')
      if (issue.state !== 'accepted') throw new Error('验收通过后才能执行合并操作')
      try {
        if (name === 'merge') {
          const current = await readStatus(issueId)
          if (current.local?.canMerge !== true || current.local.state !== 'ready') {
            throw new Error(`现在不能合并到主分支：${current.local?.reason ?? current.local?.state ?? '状态未知'}`)
          }
          await mergeLocally({
            exec: run, workspace: issue.workspacePath, issueId, worktree, title: issue.title,
            target: current.local.target, head: current.local.head, method: current.local.method,
            timeoutMs: timeoutMs(),
          })
          // A requirement accepted with a dirty worktree keeps it for later
          // commits; once it has merged cleanly, finish the cleanup that the
          // acceptance pass had to skip.
          await cleanup(issueId)
        } else if (name === 'create-pr') {
          const current = await readStatus(issueId)
          if (current.pr?.action !== 'create' || current.pr.canCreate !== true) {
            throw new Error(`现在不能创建 ${current.pr?.term ?? 'PR/MR'}：${current.pr?.reason ?? current.pr?.state ?? '状态未知'}`)
          }
          if (current.pr.provider === null) throw new Error('无法识别 git 托管平台')
          let remoteNames
          try {
            remoteNames = String((await run(['remote'], { cwd: issue.workspacePath, timeoutMs: timeoutMs() }))?.stdout ?? '').split(/\s+/).filter(Boolean)
          } catch (error) { throw new Error(`读取 git remote 失败：${errorText(error)}`) }
          if (remoteNames.length === 0) throw new Error('仓库没有配置 git remote')
          const remote = remoteNames.includes('origin') ? 'origin' : remoteNames[0]
          try {
            await run(['push', '--set-upstream', remote, worktree.branch], { cwd: issue.workspacePath, timeoutMs: timeoutMs() })
          } catch (error) { throw new Error(`push 分支失败：${errorText(error)}`) }
          const targetBranch = current.local?.target
          if (typeof targetBranch !== 'string' || targetBranch === '') throw new Error('无法确定 PR/MR 的目标分支')
          const created = await createProviderPr({
            provider: current.pr.provider, branch: worktree.branch, target: targetBranch,
            title: issue.title, body: `Baton Loop requirement: ${issueId}\n\n${issue.title}`,
            cwd: issue.workspacePath, run: runCli, timeoutMs: timeoutMs(),
          })
          await recordLink(issueId, {
            ...created, state: 'open', branch: worktree.branch,
            sha: created.sha ?? current.local?.head,
          })
        } else if (name === 'merge-pr') {
          const current = await readStatus(issueId)
          if (current.pr?.action !== 'merge' || current.pr.canMerge !== true) {
            throw new Error(`现在不能合并 ${current.pr?.term ?? 'PR/MR'}：${current.pr?.reason ?? current.pr?.state ?? '状态未知'}`)
          }
          const provider = current.pr.provider
          if (provider === null) throw new Error('无法识别 git 托管平台')
          await mergeProviderPr({
            provider,
            pr: { url: current.pr.url, number: current.pr.number ?? undefined, sha: current.pr.sha ?? undefined },
            method: current.pr.method, cwd: issue.workspacePath, run: runCli, timeoutMs: timeoutMs(),
          })
          const after = await readStatus(issueId)
          await recordLink(issueId, {
            url: after.pr?.url ?? current.pr.url,
            number: after.pr?.number ?? current.pr.number,
            state: after.pr?.state === 'merged' ? 'merged' : 'open',
            branch: worktree.branch, sha: after.pr?.sha ?? current.pr.sha,
          })
        } else {
          throw new Error(`unknown worktree action: ${name}`)
        }
        const result = await readStatus(issueId)
        runtime.status.lastWorktreeAction = { issueId, action: name, ok: true, at: Date.now() }
        trace(`worktree:action ${issueId} ${name} ok`)
        return result
      } catch (error) {
        runtime.status.lastWorktreeAction = { issueId, action: name, ok: false, at: Date.now(), error: errorText(error) }
        trace(`worktree:action ${issueId} ${name} failed ${errorText(error)}`)
        throw error
      }
    })
  }

  return { prepare, cleanup, settle, status, action }
}
