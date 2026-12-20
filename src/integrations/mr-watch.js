/**
 * MR auto-discovery: poll the locally logged-in `gh` / `glab` / `gt` CLI instead
 * of requiring a public webhook. The watcher only appends `external.received`
 * events and never wakes a session or writes requirement events itself.
 *
 * The first scan of a PR records a baseline of its existing comment ids; only
 * comments seen after that baseline are emitted. PR observations (state, sha,
 * generation) live in the meta table so a state/sha change emits once, while
 * an unchanged PR stays quiet. In `auto` mode all git remotes are inspected:
 * one known provider picks the CLI, conflicting providers skip the workspace.
 *
 * @module dsh-baton-loop/mr-watch
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'

/** Values `mrWatch` accepts; the first is the default (off). */
export const MR_WATCH_MODES = Object.freeze(['off', 'auto', 'gh', 'glab', 'gt'])
/** Default bound on one CLI command. */
export const MR_WATCH_TIMEOUT_MS = 15_000
/** CLI providers in the order `auto` probes an unknown self-hosted remote. */
export const MR_WATCH_PROVIDERS = Object.freeze(['gh', 'glab', 'gt'])
/** Comments/reviews fetched per API page. */
export const MR_WATCH_PAGE_SIZE = 100
/** Hard cap on pages fetched for one comment category / PR. */
export const MR_WATCH_MAX_PAGES = 20
/** Pull-request / merge-request list limit per branch. */
export const MR_WATCH_LIST_LIMIT = 30

const MAX_BUFFER = 4 * 1024 * 1024
const MAX_BODY = 4_000
const MAX_ERROR = 300

const textOf = (value, limit = 500) => (typeof value === 'string' ? value.slice(0, limit) : '')
const objectRow = row => row !== null && typeof row === 'object' && !Array.isArray(row)

/** Parse a CLI JSON array; empty stdout is an error, `[]` is a valid empty list. */
function parseArray(stdout, label) {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') throw new Error(`${label}: expected JSON array, got empty output`)
  let parsed
  try { parsed = JSON.parse(raw) } catch (error) { throw new Error(`${label}: malformed JSON (${error?.message ?? error})`) }
  if (!Array.isArray(parsed)) throw new Error(`${label}: expected a JSON array`)
  return parsed
}

function integerOf(value) {
  if (Number.isInteger(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value)
    if (Number.isInteger(number)) return number
  }
  return undefined
}

function providerState(value, opened = ['opened']) {
  const word = textOf(value).trim().toLowerCase()
  if (word === 'open' || opened.includes(word)) return 'open'
  if (word === 'merged') return 'merged'
  return 'closed'
}

/** Author may be a string (gt) or an object (`login` / `username`). */
function authorOf(author, limit = 200) {
  if (typeof author === 'string') return author.slice(0, limit)
  if (objectRow(author)) return textOf(author.login ?? author.username ?? author.name, limit)
  return ''
}

/** gh pr list --json number,url,title,headRefName,headRefOid,state */
export function normalizeGithubPrs(stdout) {
  return parseArray(stdout, 'gh pr list').filter(objectRow).map(row => {
    const url = textOf(row.url, 1000)
    if (url === '') return undefined
    return {
      number: integerOf(row.number), url, state: providerState(row.state),
      branch: textOf(row.headRefName, 255), sha: textOf(row.headRefOid, 64), title: textOf(row.title, 500),
    }
  }).filter(Boolean)
}

/** glab mr list --output json (iid / web_url / source_branch / opened) */
export function normalizeGitlabMrs(stdout) {
  return parseArray(stdout, 'glab mr list').filter(objectRow).map(row => {
    const url = textOf(row.web_url ?? row.webUrl ?? row.url ?? row.html_url, 1000)
    if (url === '') return undefined
    return {
      number: integerOf(row.iid ?? row.number), url, state: providerState(row.state, ['opened', 'reopened']),
      branch: textOf(row.source_branch ?? row.sourceBranch ?? row.branch ?? row.headRefName, 255),
      sha: textOf(row.sha ?? row.diff_refs?.head_sha ?? row.diffRefs?.headSha ?? row.headRefOid, 64),
      title: textOf(row.title, 500),
    }
  }).filter(Boolean)
}

/** gt pr list --json number,url,title,state,head,head_sha (`head` = branch string) */
export function normalizeGiteaPrs(stdout) {
  return parseArray(stdout, 'gt pr list').filter(objectRow).map(row => {
    const url = textOf(row.url ?? row.html_url ?? row.web_url, 1000)
    if (url === '') return undefined
    const head = row.head
    const branch = typeof head === 'string'
      ? textOf(head, 255)
      : textOf(head?.ref ?? head?.name ?? row.headRefName ?? row.source_branch, 255)
    const sha = textOf(row.head_sha ?? row.sha ?? (objectRow(head) ? head.sha : undefined) ?? row.headRefOid, 64)
    return {
      number: integerOf(row.number ?? row.iid), url, state: providerState(row.state),
      branch, sha, title: textOf(row.title, 500),
    }
  }).filter(Boolean)
}

/** One GitHub comments/reviews API array (issue, inline or review). */
export function normalizeGithubComments(kind, stdout) {
  return parseArray(stdout, `gh ${kind} comments`).filter(objectRow).map(row => {
    const comment = {
      id: String(row.id ?? '').slice(0, 200),
      body: textOf(row.body, MAX_BODY),
      author: textOf(row.user?.login, 200),
    }
    const authorType = textOf(row.user?.type, 64)
    if (authorType !== '') comment.authorType = authorType
    return comment
  })
}

/** GitLab MR notes, skipping system notes; empty bodies are skipped by scan. */
export function normalizeGitlabNotes(stdout) {
  return parseArray(stdout, 'glab notes')
    .filter(row => objectRow(row) && row.system !== true)
    .map(row => ({
      id: String(row.id ?? '').slice(0, 200),
      body: textOf(row.body, MAX_BODY),
      author: authorOf(row.author),
    }))
}

/** Gitea comment / inline review-comment / review arrays share one shape here. */
export function normalizeGiteaComments(kind, stdout) {
  return parseArray(stdout, `gt ${kind}`).filter(objectRow).map(row => ({
    id: String(row.id ?? '').slice(0, 200),
    body: textOf(row.body, MAX_BODY),
    author: authorOf(row.author),
  }))
}

/** Default CLI runner: no prompts, no colours, bounded output and timeout. */
export function execCli(file, args, { cwd, timeoutMs = MR_WATCH_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      cwd, timeout: timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' },
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }))
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function errorText(error) {
  if (error === null || error === undefined) return 'unknown error'
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const message = typeof error.message === 'string' ? error.message.trim() : String(error)
  const detail = (stderr !== '' ? stderr : message).replace(/\s+/g, ' ').trim()
  return detail.slice(0, MAX_ERROR) || 'unknown error'
}

/** Parse any http(s) host's /<owner>/<repo>/pull/<n> (or /pull/<n>) URL. */
function parseGithubPullUrl(value) {
  if (typeof value !== 'string') return undefined
  let url
  try { url = new URL(value.trim()) } catch { return undefined }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const parts = url.pathname.split('/').filter(Boolean).map(part => {
    try { return decodeURIComponent(part) } catch { return part }
  })
  const pullIndex = parts.findIndex((part, index) => part === 'pull' && /^\d+$/.test(parts[index + 1] ?? ''))
  if (pullIndex === -1) return undefined
  return {
    host: url.hostname,
    owner: pullIndex >= 2 ? parts[pullIndex - 2] : undefined,
    repo: pullIndex >= 2 ? parts[pullIndex - 1] : undefined,
    number: Number(parts[pullIndex + 1]),
  }
}

/** Host of an https / ssh / scp-like git remote, or undefined. */
function remoteHost(remote) {
  if (typeof remote !== 'string') return undefined
  const value = remote.trim()
  if (value === '') return undefined
  if (value.includes('://')) {
    try { return new URL(value).hostname.toLowerCase() } catch { /* fall through */ }
  }
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(value)
  return scp === null ? undefined : scp[1].toLowerCase()
}

/** Map a git remote URL to gh / glab / gt, or undefined for an unknown host. */
export function providerFromRemote(remote) {
  const host = remoteHost(remote)
  if (host === undefined || host === '') return undefined
  if (host === 'github.com' || host.includes('github')) return 'gh'
  if (host === 'gitlab.com' || host.includes('gitlab')) return 'glab'
  if (host === 'gitea.com' || host === 'codeberg.org' || host.includes('gitea') || host.includes('codeberg')) return 'gt'
  return undefined
}

/** Hide credentials in a remote URL before tracing it. */
function redactRemote(remote) {
  return String(remote).replace(/(\/\/)[^/@\s]+@/g, '$1***@').replace(/^([^@/:]+)@/, '***@')
}

/** All remote URLs in git remote -v / get-url / config output. */
function remoteUrlsFromText(stdout) {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') return []
  const urls = []
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const found = line.match(/(?:https?|ssh|git):\/\/[^\s)]+|[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:[^\s)]+|[A-Za-z0-9._-]+:[^\s)]+/g)
    if (found !== null) { for (const url of found) urls.push(url); continue }
    if (!line.includes('\t') && !/^\S+\s+\(/.test(line)) urls.push(line)
  }
  return [...new Set(urls)]
}

/** Read every remote with git; returns { remotes } or { error }. */
async function readGitRemotes(cwd, run, timeoutMs) {
  if (typeof cwd !== 'string' || cwd === '') return { error: 'workspace path is missing' }
  const attempts = [
    ['remote', '-v'], ['remote', 'get-url', 'origin'], ['remote', 'get-url'], ['config', '--get', 'remote.origin.url'],
  ]
  let lastError
  for (const args of attempts) {
    try {
      const result = await run('git', args, { cwd, timeoutMs })
      const remotes = remoteUrlsFromText(result?.stdout ?? '')
      if (remotes.length > 0) return { remotes }
      lastError = 'no git remote in output'
    } catch (error) { lastError = errorText(error) }
  }
  return { error: lastError ?? 'no git remote found' }
}

/** Owner/repo from a git remote URL (used for short /pull/<n> URLs). */
function repoFromRemote(remote) {
  if (typeof remote !== 'string') return undefined
  let path
  if (remote.includes('://')) {
    try { path = new URL(remote).pathname } catch { return undefined }
  } else {
    const match = /^(?:[^@/\s]+@)?[^:/\s]+:([^\s]+)$/.exec(remote.trim())
    if (match === null) return undefined
    path = match[1]
  }
  const parts = path.replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean)
  if (parts.length < 2) return undefined
  return { owner: parts.at(-2), repo: parts.at(-1) }
}

/**
 * Pick a CLI from a workspace's git remotes. With an explicit `remote` string
 * this is synchronous; otherwise it reads remotes through `options.exec`
 * (function or `{ exec, timeoutMs }`). Returns 'gh' | 'glab' | 'gt' or
 * undefined for an unknown/ambiguous host.
 */
export function detectProvider(cwd, remote, options = {}) {
  if (typeof remote === 'string' && remote.trim() !== '') return providerFromRemote(remote)
  const run = typeof options === 'function' ? options : options?.exec
  const exec = typeof run === 'function' ? run : execCli
  const timeoutMs = typeof options === 'object' && options?.timeoutMs !== undefined ? options.timeoutMs : MR_WATCH_TIMEOUT_MS
  return readGitRemotes(cwd, exec, timeoutMs).then(result => {
    if (result.remotes === undefined) return undefined
    const providers = new Set(result.remotes.map(providerFromRemote).filter(Boolean))
    return providers.size === 1 ? [...providers][0] : undefined
  })
}

/** Stable meta key for one PR observation (path-safe, no colons). */
function prMetaKey(provider, url) {
  return `mrWatchPr_${createHash('sha256').update(`${provider}|${url}`).digest('hex')}`
}

/** Add the comment-kind namespace and a stable content-hash fallback id. */
function namespaceComment(provider, kind, comment) {
  const ns = provider === 'glab' ? 'note' : kind
  const rawId = typeof comment.id === 'string' ? comment.id : ''
  const suffix = rawId !== ''
    ? rawId
    : `h-${createHash('sha256').update(`${comment.author ?? ''}|${comment.body ?? ''}`).digest('hex').slice(0, 24)}`
  const prefix = `${ns}:`
  const id = `${prefix}${suffix.slice(0, 200 - prefix.length)}`
  return {
    id, body: comment.body, author: comment.author,
    ...(comment.authorType ? { authorType: comment.authorType } : {}),
  }
}

function isCandidate(issue) {
  if (issue === null || typeof issue !== 'object') return false
  if (issue.state === 'closed') return false
  if (typeof issue.workspacePath !== 'string' || issue.workspacePath === '') return false
  if (typeof issue.worktree?.branch === 'string' && issue.worktree.branch !== '') return true
  if (issue.state === 'in_progress' || issue.state === 'awaiting_acceptance') return true
  return issue.state === 'accepted' && Array.isArray(issue.links?.prs) && issue.links.prs.length > 0
}

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime (store, status).
 * @param {object} deps.config live config (mrWatchIntervalMs).
 * @param {(message: string) => void} [deps.trace] debug sink.
 * @param {(issue: object, key: string) => unknown} deps.knob one setting for one requirement.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 * @param {(file: string, args: string[], options: {cwd: string, timeoutMs: number}) => Promise<{stdout: string, stderr: string}>} [deps.exec] CLI runner.
 * @param {number} [deps.intervalMs] poll interval (minimum 5s).
 * @returns {{start: Function, stop: Function, kick: Function, scan: Function, whenIdle: Function}}
 */
export function createMrWatch({ runtime, config = {}, trace = () => {}, knob, emit, exec, intervalMs, timeoutMs = MR_WATCH_TIMEOUT_MS } = {}) {
  const run = typeof exec === 'function' ? exec : execCli
  const readKnob = typeof knob === 'function' ? knob : (_issue, key) => config?.[key]
  const status = () => (runtime.status ?? (runtime.status = {}))
  let stopped = false
  let timer
  let kickTimer
  let kickPending = false
  let inFlight

  async function call(file, args, cwd) {
    try {
      return await run(file, args, { cwd, timeoutMs })
    } catch (error) {
      const wrapped = new Error(errorText(error))
      wrapped.stderr = typeof error?.stderr === 'string' ? error.stderr : ''
      wrapped.cause = error
      throw wrapped
    }
  }

  async function listPrs(provider, branch, cwd) {
    if (provider === 'gh') {
      const result = await call('gh', [
        'pr', 'list', '--head', branch, '--state', 'all', '--limit', String(MR_WATCH_LIST_LIMIT),
        '--json', 'number,url,title,headRefName,headRefOid,state',
      ], cwd)
      return normalizeGithubPrs(result?.stdout ?? '')
    }
    if (provider === 'glab') {
      const result = await call('glab', ['mr', 'list', '--source-branch', branch, '--all', '--output', 'json'], cwd)
      return normalizeGitlabMrs(result?.stdout ?? '')
    }
    const result = await call('gt', [
      'pr', 'list', '--head', branch, '--state', 'all', '-L', String(MR_WATCH_LIST_LIMIT), '--no-input',
      '--json', 'number,url,title,state,head,head_sha',
    ], cwd)
    return normalizeGiteaPrs(result?.stdout ?? '')
  }

  async function readPages(label, fetchPage, recordError) {
    const rows = []
    for (let page = 1; page <= MR_WATCH_MAX_PAGES; page += 1) {
      if (stopped) return { ok: false, comments: [] }
      let chunk
      try { chunk = await fetchPage(page) } catch (error) {
        recordError(`${label} page ${page}: ${errorText(error)}`)
        return { ok: false, comments: [] }
      }
      if (!Array.isArray(chunk)) { recordError(`${label}: expected a list`); return { ok: false, comments: [] } }
      rows.push(...chunk)
      if (chunk.length < MR_WATCH_PAGE_SIZE) return { ok: true, comments: rows }
    }
    return { ok: true, comments: rows }
  }

  async function fetchGithubComments(pr, cwd, recordError) {
    const parsed = parseGithubPullUrl(pr.url)
    if (parsed === undefined) {
      recordError(`gh comments: cannot parse pull url ${pr.url}`)
      return { ok: false, comments: [] }
    }
    const { host, number } = parsed
    let { owner, repo } = parsed
    if (!owner || !repo) {
      const remote = await readGitRemotes(cwd, run, timeoutMs)
      const derived = remote.remotes === undefined ? undefined : repoFromRemote(remote.remotes[0])
      if (derived !== undefined) { owner = derived.owner; repo = derived.repo }
      if (!owner || !repo) {
        recordError(`gh comments: cannot determine repository for pull url ${pr.url}`)
        return { ok: false, comments: [] }
      }
    }
    const specs = [
      ['comment', `repos/${owner}/${repo}/issues/${number}/comments`],
      ['review-comment', `repos/${owner}/${repo}/pulls/${number}/comments`],
      ['review', `repos/${owner}/${repo}/pulls/${number}/reviews`],
    ]
    let ok = true
    const comments = []
    for (const [kind, base] of specs) {
      if (stopped) { ok = false; break }
      const result = await readPages(`gh api --hostname ${host} ${base}`, async page => {
        const endpoint = `${base}?per_page=100&page=${page}`
        const out = await call('gh', ['api', endpoint, '--hostname', host], cwd)
        return normalizeGithubComments(kind, out?.stdout ?? '')
      }, recordError)
      if (!result.ok) { ok = false; if (stopped) break; continue }
      comments.push(...result.comments.map(comment => namespaceComment('gh', kind, comment)))
    }
    return ok && !stopped ? { ok: true, comments } : { ok: false, comments: [] }
  }

  async function fetchGitlabComments(pr, cwd, recordError) {
    if (!Number.isInteger(pr.number)) {
      recordError(`glab notes: missing merge request number for ${pr.url}`)
      return { ok: false, comments: [] }
    }
    const base = `projects/:id/merge_requests/${pr.number}/notes`
    const result = await readPages(`glab api ${base}`, async page => {
      const endpoint = `${base}?per_page=100&page=${page}`
      const out = await call('glab', ['api', endpoint], cwd)
      return normalizeGitlabNotes(out?.stdout ?? '')
    }, recordError)
    if (!result.ok || stopped) return { ok: false, comments: [] }
    return { ok: true, comments: result.comments.map(comment => namespaceComment('glab', 'note', comment)) }
  }

  async function fetchGiteaComments(pr, cwd, recordError) {
    if (!Number.isInteger(pr.number)) {
      recordError(`gt comments: missing merge request number for ${pr.url}`)
      return { ok: false, comments: [] }
    }
    const n = String(pr.number)
    const specs = [
      ['comment', page => ['pr', 'comment', 'list', n, '-L', '100', '--no-input', '--page', String(page), '--json', 'id,author,body,created_at']],
      ['review-comment', page => ['pr', 'review', 'comments', n, '-L', '100', '--no-input', '--page', String(page), '--json', 'id,path,line,body,author']],
      ['review', page => ['pr', 'review', 'list', n, '-L', '100', '--no-input', '--page', String(page), '--json', 'id,author,state,body']],
    ]
    let ok = true
    const comments = []
    for (const [kind, argsFor] of specs) {
      if (stopped) { ok = false; break }
      const command = kind === 'comment' ? `gt pr comment list ${n}` : kind === 'review-comment' ? `gt pr review comments ${n}` : `gt pr review list ${n}`
      const result = await readPages(command, async page => {
        const out = await call('gt', argsFor(page), cwd)
        return normalizeGiteaComments(kind, out?.stdout ?? '')
      }, recordError)
      if (!result.ok) { ok = false; if (stopped) break; continue }
      comments.push(...result.comments.map(comment => namespaceComment('gt', kind, comment)))
    }
    return ok && !stopped ? { ok: true, comments } : { ok: false, comments: [] }
  }

  async function runScan() {
    const at = Date.now()
    const errors = []
    let issues = 0
    let links = 0
    let comments = 0
    let lastProvider = null
    const seen = new Set()
    const commentCache = new Map()

    const recordError = (message) => {
      if (stopped) return
      const short = String(message ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR)
      if (short === '') return
      errors.push(short)
      status().lastMrWatchError = short
      trace(`mr-watch:error ${short}`)
    }

    const isSeen = (key) => {
      if (seen.has(key)) return true
      try {
        if (runtime.store?.get?.('dedupe', key) !== undefined) return true
      } catch (error) { recordError(`dedupe: ${errorText(error)}`) }
      return false
    }

    const send = async (input, accepted, context) => {
      if (stopped) return 'stopped'
      if (isSeen(input.dedupeKey)) return 'duplicate'
      seen.add(input.dedupeKey)
      try {
        const result = await emit(input)
        if (result?.duplicate === true || result?.skipped === true) return 'duplicate'
        accepted()
        return 'emitted'
      } catch (error) {
        recordError(`${context}: emit ${input.payload?.kind ?? ''}: ${errorText(error)}`)
        return 'error'
      }
    }

    const readObservation = key => {
      try {
        const value = runtime.store?.get?.('meta', key)?.value
        return objectRow(value) ? value : undefined
      } catch { return undefined }
    }

    try {
      // Group by workspace + mode so a failed list command or ambiguous remote
      // skips the whole workspace before anything is emitted for it.
      const groups = new Map()
      const rows = runtime.store?.entries?.('issues') ?? []
      for (const [, row] of rows) {
        if (stopped) break
        const issue = row?.issue
        if (!isCandidate(issue)) continue
        let mode
        try {
          mode = String(readKnob(issue, 'mrWatch') ?? 'off').trim().toLowerCase()
        } catch (error) {
          recordError(`mrWatch ${issue.workspacePath}: ${errorText(error)}`)
          continue
        }
        if (!MR_WATCH_MODES.includes(mode) || mode === 'off') continue
        issues += 1
        const key = `${issue.workspacePath}\u0000${mode}`
        let group = groups.get(key)
        if (group === undefined) {
          group = { workspace: issue.workspacePath, mode, issues: [] }
          groups.set(key, group)
        }
        group.issues.push(issue)
      }

      for (const group of groups.values()) {
        if (stopped) break
        const { workspace, mode, issues: groupIssues } = group
        let provider = null
        let probeOrder = null
        try {
          if (mode === 'auto') {
            const remote = await readGitRemotes(workspace, run, timeoutMs)
            if (stopped) break
            if (remote.remotes === undefined) throw new Error(`remote detection failed: ${remote.error ?? 'no git remote found'}`)
            const found = new Set()
            for (const entry of remote.remotes) {
              const detected = providerFromRemote(entry)
              if (detected !== undefined) found.add(detected)
            }
            trace(`mr-watch:remote ${workspace} ${remote.remotes.map(redactRemote).join(', ')} -> ${found.size === 0 ? 'probe' : [...found].sort().join(',')}`)
            if (found.size > 1) throw new Error(`ambiguous remotes: conflicting providers ${[...found].sort().join(', ')} in one workspace`)
            if (found.size === 1) provider = [...found][0]
            else probeOrder = [...MR_WATCH_PROVIDERS]
          } else {
            provider = mode
          }
        } catch (error) {
          if (stopped) break
          recordError(`${mode} ${workspace}: ${errorText(error)}`)
          continue
        }

        // Phase 1: every list command must succeed and parse as JSON ([] is a
        // valid empty list); on failure or ambiguity skip the workspace.
        const listed = []
        try {
          for (const issue of groupIssues) {
            if (stopped) break
            const branch = issue.worktree?.branch || `baton/${issue.id}`
            if (probeOrder !== null) {
              let result
              const probeErrors = []
              for (const candidate of probeOrder) {
                if (stopped) break
                try {
                  result = await listPrs(candidate, branch, workspace)
                  provider = candidate
                  probeOrder = null
                  break
                } catch (error) {
                  if (!stopped) probeErrors.push(`${candidate}: ${errorText(error)}`)
                }
              }
              if (result === undefined) {
                if (stopped) break
                throw new Error(`provider probe failed: ${probeErrors.join('; ')}`)
              }
              listed.push({ issue, branch, prs: result })
            } else {
              listed.push({ issue, branch, prs: await listPrs(provider, branch, workspace) })
            }
          }
        } catch (error) {
          if (!stopped) {
            if (provider !== null) lastProvider = provider
            recordError(`${provider ?? mode} ${workspace}: ${errorText(error)}`)
          }
          continue
        }
        if (stopped) break
        if (provider !== null) lastProvider = provider

        // Phase 2: only successfully parsed lists reach the emit path.
        for (const { issue, branch, prs } of listed) {
          if (stopped) break
          const context = `${provider} ${workspace} (${issue.id})`
          const noteError = message => recordError(`${provider} ${workspace}: ${message}`)
          for (const pr of prs) {
            if (stopped) break
            const prBranch = pr.branch || branch
            const sha = pr.sha ?? ''
            const metaKey = prMetaKey(provider, pr.url)
            const prev = readObservation(metaKey)
            const hadPrev = prev !== undefined
            const stateChanged = hadPrev && (prev.state !== pr.state || (prev.sha ?? '') !== sha)
            const shouldEmitPr = !hadPrev || stateChanged
            const prevGeneration = Number.isInteger(prev?.generation) ? prev.generation : 0
            const generation = !hadPrev ? 1 : stateChanged ? prevGeneration + 1 : (prevGeneration || 1)
            let prAccepted = !shouldEmitPr
            if (shouldEmitPr) {
              const outcome = await send({
                source: 'mr-watch', type: 'external.received', partition: 'external:mr-watch',
                dedupeKey: `mr-watch:pr:${provider}:${pr.url}:${sha}:${pr.state}:${generation}`,
                payload: {
                  kind: 'pr', action: pr.state === 'open' ? 'synchronize' : 'closed', state: pr.state,
                  url: pr.url, number: pr.number, branch: prBranch, sha: pr.sha, title: pr.title, issueId: issue.id,
                },
              }, () => { links += 1 }, context)
              if (stopped) break
              prAccepted = outcome === 'emitted' || outcome === 'duplicate'
            }
            if (stopped) break

            const cacheKey = `${provider}:${pr.url}`
            let result = commentCache.get(cacheKey)
            if (result === undefined) {
              result = provider === 'gh'
                ? await fetchGithubComments(pr, workspace, noteError)
                : provider === 'glab'
                  ? await fetchGitlabComments(pr, workspace, noteError)
                  : await fetchGiteaComments(pr, workspace, noteError)
              commentCache.set(cacheKey, result)
            }
            if (stopped) break

            let nextIds
            if (result.ok) {
              const baseline = Array.isArray(prev?.ids) ? new Set(prev.ids.map(String)) : undefined
              if (baseline === undefined) {
                // First successful comment read: record the baseline only.
                nextIds = [...new Set(result.comments.map(comment => comment.id))]
              } else {
                const ids = new Set(baseline)
                for (const comment of result.comments) {
                  if (stopped) break
                  if (ids.has(comment.id)) continue
                  const body = typeof comment.body === 'string' ? comment.body : ''
                  if (body.trim() === '') { ids.add(comment.id); continue }
                  const outcome = await send({
                    source: 'mr-watch', type: 'external.received', partition: 'external:mr-watch',
                    dedupeKey: `mr-watch:comment:${provider}:${pr.url}:${comment.id}`,
                    payload: {
                      kind: 'mr_comment', action: 'created', url: pr.url, branch: prBranch, sha: pr.sha,
                      issueId: issue.id, number: pr.number,
                      comment: {
                        id: comment.id, body: body.slice(0, MAX_BODY), author: comment.author,
                        ...(comment.authorType ? { authorType: textOf(comment.authorType, 64) } : {}),
                      },
                    },
                  }, () => { comments += 1 }, context)
                  if (stopped) break
                  if (outcome === 'emitted' || outcome === 'duplicate') ids.add(comment.id)
                }
                if (stopped) break
                nextIds = [...ids]
              }
            } else {
              // A failed comment read must not advance the baseline or emit.
              nextIds = Array.isArray(prev?.ids) ? [...prev.ids] : undefined
            }
            if (stopped) break

            const record = {}
            if (nextIds !== undefined) record.ids = nextIds
            if (prAccepted) {
              record.state = pr.state
              record.sha = sha
              record.generation = generation
            } else if (prev !== undefined) {
              if (prev.state !== undefined) record.state = prev.state
              if (prev.sha !== undefined) record.sha = prev.sha
              if (prev.generation !== undefined) record.generation = prev.generation
            }
            if (Object.keys(record).length > 0) {
              try {
                runtime.store?.put?.('meta', metaKey, { value: record })
                if (typeof runtime.store?.flush === 'function') await runtime.store.flush()
              } catch (error) { recordError(`${context}: meta: ${errorText(error)}`) }
            }
          }
        }
      }
    } catch (error) {
      recordError(`scan: ${errorText(error)}`)
    }

    const result = { at, ok: errors.length === 0, provider: lastProvider, issues, links, comments, errors }
    status().lastMrWatch = result
    if (errors.length === 0) delete status().lastMrWatchError
    else status().lastMrWatchError = errors[errors.length - 1]
    trace(`mr-watch:scan ok=${result.ok} provider=${lastProvider ?? 'none'} issues=${issues} links=${links} comments=${comments} errors=${errors.length}`)
    return result
  }

  function scan() {
    if (stopped) return Promise.resolve(undefined)
    if (inFlight !== undefined) return inFlight
    let current
    current = runScan().catch(error => {
      if (!stopped) {
        const message = errorText(error)
        status().lastMrWatchError = message
        status().lastMrWatch = { at: Date.now(), ok: false, provider: null, issues: 0, links: 0, comments: 0, errors: [message] }
        trace(`mr-watch:scan-failed ${message}`)
      }
      return status().lastMrWatch
    }).finally(() => {
      if (inFlight === current) inFlight = undefined
      if (kickPending && !stopped) { kickPending = false; schedule() }
    })
    inFlight = current
    return current
  }

  function schedule() {
    if (stopped || kickTimer !== undefined) return
    kickTimer = setTimeout(() => {
      kickTimer = undefined
      if (stopped) return
      if (inFlight !== undefined) { kickPending = true; return }
      void scan().catch(error => trace(`mr-watch:kick ${errorText(error)}`))
    }, 0)
    kickTimer.unref?.()
  }

  function start() {
    stopped = false
    if (timer === undefined) {
      const raw = intervalMs ?? config?.mrWatchIntervalMs ?? 60_000
      const value = Number.isFinite(raw) ? Math.max(5_000, raw) : 60_000
      timer = setInterval(() => {
        if (stopped) return
        void scan().catch(error => trace(`mr-watch:interval ${errorText(error)}`))
      }, value)
      timer.unref?.()
    }
    schedule()
  }

  function stop() {
    stopped = true
    kickPending = false
    if (timer !== undefined) { clearInterval(timer); timer = undefined }
    if (kickTimer !== undefined) { clearTimeout(kickTimer); kickTimer = undefined }
  }

  function kick() {
    if (stopped) return
    if (inFlight !== undefined) { kickPending = true; return }
    schedule()
  }

  function whenIdle() {
    return inFlight ?? Promise.resolve(undefined)
  }

  return { start, stop, kick, scan, whenIdle }
}
