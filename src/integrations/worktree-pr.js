/**
 * Pull-request / merge-request side of the manual worktree actions.
 *
 * Reuses the local `gh` / `glab` / `gt` CLIs that `mr-watch.js` already relies
 * on. All calls take the requirement's workspace as cwd; nothing here reads or
 * writes the bus, and the caller records links through the existing
 * `issue.linked` event. GitHub is shown as "PR", GitLab / Gitea as "MR".
 *
 * `gh` and `glab` repository settings decide whether squash is allowed; when
 * they disallow it the merge falls back to a merge commit (then rebase for
 * GitHub), exactly as the host repository configures. `gt` uses `--squash`
 * first and retries with its repository default when Gitea reports squash is
 * disabled. All errors become plain messages for the panel status.
 *
 * Design: docs/guides/WORKTREE.md.
 */
import { MR_WATCH_PROVIDERS, providerFromRemote } from './mr-watch.js'

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TEXT = 500

export const PR_TERMS = Object.freeze({ gh: 'PR', glab: 'MR', gt: 'MR' })

/** GitHub shows PR; GitLab and Gitea show MR. Unknown providers keep MR. */
export function prTerm(provider) {
  return PR_TERMS[provider] ?? 'MR'
}

/** Term for a provider that could not be detected but has a linked URL. */
export function termForUrl(url) {
  if (typeof url !== 'string') return 'MR'
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'github.com' || host.includes('github') ? 'PR' : 'MR'
  } catch { return 'MR' }
}

function errorText(error) {
  if (error === null || error === undefined) return 'unknown error'
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const message = typeof error.message === 'string' ? error.message.trim() : String(error)
  return (stderr !== '' ? stderr : message).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) || 'unknown error'
}

async function callCli(run, file, args, cwd, timeoutMs) {
  try {
    return String((await run(file, args, { cwd, timeoutMs }))?.stdout ?? '')
  } catch (error) {
    throw new Error(`${file}: ${errorText(error)}`)
  }
}

function parseJson(stdout, label) {
  const raw = String(stdout ?? '').trim()
  if (raw === '') throw new Error(`${label}: empty output`)
  try { return JSON.parse(raw) } catch (error) { throw new Error(`${label}: invalid JSON (${errorText(error)})`) }
}

function parseArray(stdout, label) {
  const value = parseJson(stdout, label)
  if (!Array.isArray(value)) throw new Error(`${label}: expected a JSON array`)
  return value
}

function objectRows(rows) {
  return rows.filter(row => row !== null && typeof row === 'object' && !Array.isArray(row))
}

function text(value, limit = MAX_TEXT) {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function integer(value) {
  if (Number.isInteger(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isInteger(Number(value))) return Number(value)
  return undefined
}

function normalizeState(value) {
  const word = String(value ?? '').trim().toLowerCase()
  if (word === 'open' || word === 'opened' || word === 'reopened' || word === 'draft') return 'open'
  if (word === 'merged') return 'merged'
  if (word === 'closed') return 'closed'
  return 'closed'
}

function normalizeGhRow(row) {
  return {
    number: integer(row.number),
    url: text(row.url, 1000),
    title: text(row.title),
    state: normalizeState(row.state),
    branch: text(row.headRefName, 255),
    sha: text(row.headRefOid, 64),
    base: text(row.baseRefName, 255),
    draft: row.isDraft === true,
    mergeable: typeof row.mergeable === 'string' ? row.mergeable.toLowerCase() : undefined,
    mergeState: typeof row.mergeStateStatus === 'string' ? row.mergeStateStatus.toLowerCase() : undefined,
  }
}

function normalizeGlabRow(row) {
  const url = text(row.web_url ?? row.webUrl ?? row.url ?? row.html_url, 1000)
  const source = text(row.source_branch ?? row.sourceBranch ?? row.branch, 255)
  const sha = text(row.sha ?? row.diff_refs?.head_sha ?? row.diffRefs?.headSha, 64)
  return {
    number: integer(row.iid ?? row.number),
    url,
    title: text(row.title),
    state: normalizeState(row.state),
    branch: source,
    sha,
    base: text(row.target_branch ?? row.targetBranch, 255),
    draft: row.draft === true || row.work_in_progress === true || /^draft\b/i.test(text(row.title)),
    mergeable: typeof row.mergeable === 'string' ? row.mergeable.toLowerCase() : undefined,
    mergeState: typeof (row.detailed_merge_status ?? row.detailedMergeStatus ?? row.merge_status ?? row.mergeStatus) === 'string'
      ? String(row.detailed_merge_status ?? row.detailedMergeStatus ?? row.merge_status ?? row.mergeStatus).toLowerCase()
      : undefined,
    hasConflicts: row.has_conflicts === true || row.hasConflicts === true,
  }
}

function normalizeGtRow(row) {
  const head = row.head
  const branch = typeof head === 'string'
    ? text(head, 255)
    : text(head?.ref ?? head?.name ?? row.headRefName ?? row.source_branch, 255)
  const sha = text(row.head_sha ?? row.sha ?? (head !== null && typeof head === 'object' ? head.sha : undefined) ?? row.headRefOid, 64)
  const state = normalizeState(row.merged === true ? 'merged' : row.state)
  return {
    number: integer(row.number ?? row.iid),
    url: text(row.url ?? row.html_url ?? row.web_url, 1000),
    title: text(row.title),
    state,
    branch,
    sha,
    base: text(row.base ?? row.base_branch ?? row.baseRefName, 255),
    draft: row.draft === true || String(row.state ?? '').trim().toLowerCase() === 'draft',
    mergeable: typeof row.mergeable === 'boolean' ? row.mergeable : undefined,
    mergeState: typeof row.mergeable_state === 'string' ? row.mergeable_state.toLowerCase() : undefined,
    hasConflicts: false,
  }
}

function normalizeRows(provider, rows) {
  const map = provider === 'gh' ? normalizeGhRow : provider === 'glab' ? normalizeGlabRow : normalizeGtRow
  return objectRows(rows).map(map).filter(pr => pr.url !== '' && pr.number !== undefined)
}

/** Read every remote from git, as `{ name, url }` rows. */
async function readRemotes(gitExec, workspace, timeoutMs) {
  let names
  try {
    names = String((await gitExec(['remote'], { cwd: workspace, timeoutMs }))?.stdout ?? '').split(/\s+/).filter(Boolean)
  } catch (error) {
    throw new Error(`无法读取 git remote：${errorText(error)}`)
  }
  const remotes = []
  for (const name of names) {
    try {
      const url = String((await gitExec(['remote', 'get-url', name], { cwd: workspace, timeoutMs }))?.stdout ?? '').trim()
      if (url !== '') remotes.push({ name, url })
    } catch { /* skip unreadable remote */ }
  }
  return remotes
}

/** List all PRs/MRs whose head is `branch` using the provider CLI. */
export async function listBranchPrs({ provider, branch, cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!MR_WATCH_PROVIDERS.includes(provider)) throw new Error(`unsupported provider: ${provider}`)
  if (typeof branch !== 'string' || branch === '') throw new Error('branch is required')
  let out
  if (provider === 'gh') {
    out = await callCli(run, 'gh', [
      'pr', 'list', '--head', branch, '--state', 'all', '--limit', '30',
      '--json', 'number,url,title,state,headRefName,headRefOid,mergeable,mergeStateStatus,isDraft,baseRefName',
    ], cwd, timeoutMs)
    return normalizeRows(provider, parseArray(out, 'gh pr list'))
  }
  if (provider === 'glab') {
    out = await callCli(run, 'glab', ['mr', 'list', '--source-branch', branch, '--all', '--output', 'json'], cwd, timeoutMs)
    return normalizeRows(provider, parseArray(out, 'glab mr list'))
  }
  out = await callCli(run, 'gt', [
    'pr', 'list', '--head', branch, '--state', 'all', '-L', '30', '--json', 'number,url,title,state,head,head_sha',
  ], cwd, timeoutMs)
  return normalizeRows(provider, parseArray(out, 'gt pr list'))
}

/** Fetch fresh state + mergeability of one PR/MR. */
export async function readPrView({ provider, pr, cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (pr === null || typeof pr !== 'object') throw new Error('PR/MR is required')
  let row
  if (provider === 'gh') {
    const out = await callCli(run, 'gh', [
      'pr', 'view', pr.url,
      '--json', 'state,url,number,title,isDraft,mergeable,mergeStateStatus,headRefName,headRefOid,baseRefName',
    ], cwd, timeoutMs)
    row = parseJson(out, 'gh pr view')
    return { ...pr, ...normalizeGhRow(row) }
  }
  if (provider === 'glab') {
    const selector = pr.number !== undefined ? String(pr.number) : pr.url
    const out = await callCli(run, 'glab', ['mr', 'view', selector, '--output', 'json'], cwd, timeoutMs)
    row = parseJson(out, 'glab mr view')
    return { ...pr, ...normalizeGlabRow(row) }
  }
  const selector = pr.number !== undefined ? String(pr.number) : pr.url
  const out = await callCli(run, 'gt', [
    'pr', 'view', selector,
    '--json', 'number,url,title,state,head,head_sha,base,mergeable,mergeable_state,draft,merged',
  ], cwd, timeoutMs)
  row = parseJson(out, 'gt pr view')
  return { ...pr, ...normalizeGtRow(row) }
}

/**
 * Which merge method the repository allows. `null` means unknown/unreadable
 * (the caller then defaults to squash). Local merges only understand squash
 * and merge commit.
 */
export async function readAllowedMethods({ provider, cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  try {
    if (provider === 'gh') {
      const out = await callCli(run, 'gh', [
        'repo', 'view', '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed',
      ], cwd, timeoutMs)
      const row = parseJson(out, 'gh repo view')
      return {
        squash: row.squashMergeAllowed === true,
        merge: row.mergeCommitAllowed === true,
        rebase: row.rebaseMergeAllowed === true,
      }
    }
    if (provider === 'glab') {
      const out = await callCli(run, 'glab', ['api', 'projects/:id'], cwd, timeoutMs)
      const row = parseJson(out, 'glab api projects/:id')
      const mergeMethod = String(row.merge_method ?? '').trim().toLowerCase()
      return {
        squash: row.squash_option !== 'never',
        merge: mergeMethod === 'merge' || mergeMethod === '',
        rebase: mergeMethod === 'rebase_merge',
      }
    }
    if (provider === 'gt') {
      const out = await callCli(run, 'gt', [
        'repo', 'view', '--json', 'allow_squash_merge,allow_merge_commits,allow_rebase,default_merge_style',
      ], cwd, timeoutMs)
      const row = parseJson(out, 'gt repo view')
      return {
        squash: row.allow_squash_merge === true,
        merge: row.allow_merge_commits === true,
        rebase: row.allow_rebase === true,
      }
    }
  } catch { return null }
  // Unknown settings fall back to squash; action-level fallback handles a
  // repository that reports `--squash` is disabled.
  return null
}

/** Merge methods we can request from the provider; `default` leaves it to the repo. */
export function choosePrMethod(provider, allowed) {
  if (allowed === null || allowed === undefined) return 'squash'
  if (provider === 'glab') return allowed.squash === true ? 'squash' : 'default'
  if (allowed.squash === true) return 'squash'
  if (allowed.merge === true) return 'merge'
  if (allowed.rebase === true) return 'rebase'
  return null
}

/** Can this open PR/MR actually be merged? */
export function prMergeability(provider, pr) {
  if (pr === null || typeof pr !== 'object') return { canMerge: false, reason: '状态未知' }
  if (pr.state !== 'open') return { canMerge: false, reason: null }
  if (pr.draft === true) return { canMerge: false, reason: '仍在草稿状态' }
  if (provider === 'gh') {
    const mergeable = pr.mergeable
    const state = pr.mergeState
    if (mergeable === 'conflicting' || state === 'dirty') return { canMerge: false, reason: '与目标分支有冲突' }
    if (mergeable === 'unknown' || state === 'unknown') return { canMerge: false, reason: '仍在检查是否可合并' }
    if (state === 'draft') return { canMerge: false, reason: '仍在草稿状态' }
    if (state === 'behind') return { canMerge: false, reason: '分支落后于目标分支，需要先更新' }
    if (state === 'blocked') return { canMerge: false, reason: '分支保护规则未满足（检查或评审未通过）' }
    if (mergeable !== 'mergeable') return { canMerge: false, reason: 'GitHub 尚未确认可合并' }
    return { canMerge: true, reason: null }
  }
  if (provider === 'glab') {
    const state = pr.mergeState
    if (pr.hasConflicts === true || state === 'conflict' || state === 'conflicting') return { canMerge: false, reason: '与目标分支有冲突' }
    if (state === 'draft_status') return { canMerge: false, reason: '仍在草稿状态' }
    if (state === 'need_rebase') return { canMerge: false, reason: '分支需要更新（rebase）' }
    if (state === 'checking' || state === 'unchecked' || state === 'preparing') return { canMerge: false, reason: '仍在检查是否可合并' }
    if (state === 'ci_must_pass' || state === 'ci_still_running' || String(state ?? '').startsWith('ci_')) return { canMerge: false, reason: 'CI 尚未通过' }
    if (state === 'not_approved' || state === 'missing_required_approvals' || state === 'requested_changes') return { canMerge: false, reason: '需要评审通过' }
    if (state === 'discussions_not_resolved' || state === 'blocked_status' || state === 'cannot_be_merged') return { canMerge: false, reason: '还有未满足的合并条件' }
    if (state === 'mergeable' || state === 'can_be_merged') return { canMerge: true, reason: null }
    return { canMerge: false, reason: state === undefined || state === '' ? 'GitLab 未报告合并状态' : `GitLab 报告合并状态：${state}` }
  }
  if (pr.mergeable === false || pr.mergeState === 'dirty') return { canMerge: false, reason: '与目标分支有冲突' }
  if (pr.mergeState === 'blocked') return { canMerge: false, reason: '分支保护规则未满足（检查或评审未通过）' }
  if (pr.mergeState === 'unknown') return { canMerge: false, reason: '仍在检查是否可合并' }
  if (pr.mergeable !== true) return { canMerge: false, reason: 'Gitea 尚未确认可合并' }
  return { canMerge: true, reason: null }
}

/**
 * Pick the relevant PR/MR for one branch: an open one first, then a merged one
 * whose head matches the branch's current head, then a closed one.
 *
 * @returns `{ state: 'none'|'open'|'merged'|'closed', pr, canMerge, reason }`.
 */
export async function inspectProviderPr({
  provider, branch, head, linked = [], cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  let listed
  try {
    listed = await listBranchPrs({ provider, branch, cwd, run, timeoutMs })
  } catch (error) {
    const linkedUrl = linked.find(pr => typeof pr?.url === 'string' && pr.url !== '')?.url ?? null
    return {
      state: 'unavailable', pr: linkedUrl === null ? null : { url: linkedUrl }, canMerge: false,
      reason: errorText(error),
    }
  }
  const onBranch = listed.filter(pr => pr.branch === '' || pr.branch === branch)
  const open = onBranch.find(pr => pr.state === 'open')
  if (open !== undefined) {
    let detail = open
    try {
      detail = await readPrView({ provider, pr: open, cwd, run, timeoutMs })
    } catch (error) {
      return { state: 'unavailable', pr: open, canMerge: false, reason: errorText(error) }
    }
    if (detail.state === 'merged') {
      const merged = head !== undefined && detail.sha !== '' && detail.sha !== head ? false : true
      if (merged) return { state: 'merged', pr: detail, canMerge: false, reason: `已通过 ${prTerm(provider)} 合并` }
      return { state: 'none', pr: null, canMerge: false, reason: null }
    }
    if (detail.state === 'closed') return { state: 'closed', pr: detail, canMerge: false, reason: null }
    const check = prMergeability(provider, detail)
    return { state: 'open', pr: detail, canMerge: check.canMerge, reason: check.reason }
  }
  const merged = onBranch.find(pr => pr.state === 'merged' && (head === undefined || pr.sha === '' || pr.sha === head))
  if (merged !== undefined) {
    return { state: 'merged', pr: merged, canMerge: false, reason: `已通过 ${prTerm(provider)} 合并` }
  }
  const closed = onBranch.find(pr => pr.state === 'closed')
  if (closed !== undefined) return { state: 'closed', pr: closed, canMerge: false, reason: null }
  return { state: 'none', pr: null, canMerge: false, reason: null }
}

/**
 * Identify the hosting provider from the workspace's git remotes, or probe the
 * CLIs in the same order as the MR watcher when a self-hosted host is unknown.
 *
 * @returns `{ provider }` or `{ provider: null, error }`.
 */
export async function resolveProvider({
  explicit, workspace, branch, gitExec, run, timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (MR_WATCH_PROVIDERS.includes(explicit)) return { provider: explicit }
  let remotes
  try {
    remotes = await readRemotes(gitExec, workspace, timeoutMs)
  } catch (error) {
    return { provider: null, error: errorText(error) }
  }
  if (remotes.length === 0) return { provider: null, error: '仓库没有配置 git remote，无法管理 PR/MR' }
  const known = new Set(remotes.map(remote => providerFromRemote(remote.url)).filter(Boolean))
  if (known.size > 1) return { provider: null, error: `多个 remote 指向不同平台：${[...known].sort().join(', ')}` }
  if (known.size === 1) return { provider: [...known][0] }
  const failures = []
  for (const provider of MR_WATCH_PROVIDERS) {
    try {
      await listBranchPrs({ provider, branch, cwd: workspace, run, timeoutMs })
      return { provider }
    } catch (error) { failures.push(`${provider}: ${errorText(error)}`) }
  }
  return { provider: null, error: `无法识别 git 托管平台（${failures.join('; ')}）` }
}

/** Extract a PR/MR URL from CLI output when the provider did not return JSON. */
function urlFromOutput(textValue) {
  const match = /https?:\/\/[^\s"'<>]+/.exec(String(textValue ?? ''))
  if (match === null) return ''
  return match[0].replace(/[),.;]+$/, '')
}

function numberFromUrl(url) {
  const match = /\/(?:pull|pulls|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url)
  return match === null ? undefined : Number(match[1])
}

/**
 * Run the provider's create command and return the identified PR/MR.
 * The caller is responsible for pushing the branch first.
 */
export async function createProviderPr({
  provider, branch, target, title, body, cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const safeTitle = text(title, 200) || branch
  const safeBody = text(body, 8000)
  let out
  if (provider === 'gh') {
    out = await callCli(run, 'gh', [
      'pr', 'create', '--base', target, '--head', branch, '--title', safeTitle, '--body', safeBody,
    ], cwd, timeoutMs)
  } else if (provider === 'glab') {
    out = await callCli(run, 'glab', [
      'mr', 'create', '--source-branch', branch, '--target-branch', target,
      '--title', safeTitle, '--description', safeBody, '--yes', '--push=false',
    ], cwd, timeoutMs)
  } else {
    out = await callCli(run, 'gt', [
      'pr', 'create', '--head', branch, '--base', target, '--title', safeTitle, '--body', safeBody, '--yes',
    ], cwd, timeoutMs)
  }
  const url = urlFromOutput(out)
  if (url !== '') {
    const number = numberFromUrl(url)
    return {
      provider, url, ...(number === undefined ? {} : { number }),
      state: 'open', branch, title: safeTitle,
    }
  }
  const listed = await listBranchPrs({ provider, branch, cwd, run, timeoutMs })
  const created = listed.find(pr => pr.state === 'open' && (pr.branch === '' || pr.branch === branch))
  if (created === undefined) throw new Error(`${prTerm(provider)} 已创建，但无法从 CLI 输出识别其链接`)
  return created
}

function mergeArgs(provider, pr, method) {
  const selector = pr.number !== undefined ? String(pr.number) : pr.url
  if (provider === 'gh') {
    const args = ['pr', 'merge', pr.url, '--delete-branch=false']
    if (method === 'squash') args.push('--squash')
    else if (method === 'merge') args.push('--merge')
    else if (method === 'rebase') args.push('--rebase')
    else throw new Error(`不支持的 GitHub 合并方式：${method}`)
    if (typeof pr.sha === 'string' && pr.sha !== '') args.push('--match-head-commit', pr.sha)
    return args
  }
  if (provider === 'glab') {
    const args = ['mr', 'merge', selector, '--yes', '--remove-source-branch=false']
    if (method === 'squash') args.push('--squash')
    else if (method === 'rebase') args.push('--rebase')
    if (typeof pr.sha === 'string' && pr.sha !== '') args.push('--sha', pr.sha)
    return args
  }
  const args = ['pr', 'merge', selector, '--yes', '--delete-branch=false']
  if (method === 'squash') args.push('--squash')
  else if (method === 'merge') args.push('--merge')
  else if (method === 'rebase') args.push('--rebase')
  else if (method !== 'default') args.push('--squash')
  if (typeof pr.sha === 'string' && pr.sha !== '') args.push('--match-head-commit', pr.sha)
  return args
}

function methodDisallowed(provider, error) {
  if (provider === 'gh') return false
  const message = errorText(error).toLowerCase()
  return /squash/.test(message) && /(disabled|not allowed|not permitted|not supported|不支持|不允许|禁止)/.test(message)
}

/** Merge an open PR/MR; falls back to the repository default when squash is disabled. */
export async function mergeProviderPr({
  provider, pr, method, cwd, run, timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const args = mergeArgs(provider, pr, method)
  try {
    await callCli(run, provider, args, cwd, timeoutMs)
    return { method }
  } catch (error) {
    if (method === 'squash' && methodDisallowed(provider, error)) {
      const fallback = mergeArgs(provider, pr, 'default')
      await callCli(run, provider, fallback, cwd, timeoutMs)
      return { method: 'default' }
    }
    throw error
  }
}
