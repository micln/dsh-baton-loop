/**
 * MR auto-discovery: poll the locally logged-in `gh` / `glab` / `gt` CLI instead
 * of requiring a public webhook. The watcher only appends `external.received`
 * events (`kind: 'pr'` / `kind: 'mr_comment'`); it never wakes a session or
 * writes requirement events itself (docs/MR-LINK.md).
 *
 * In `auto` mode the workspace git remote picks the CLI (github → gh, gitlab →
 * glab, gitea/codeberg → gt). Every list command must succeed and parse as JSON
 * before any event is emitted for that workspace.
 *
 * @module dsh-baton-loop/mr-watch
 */
import { execFile } from 'node:child_process'

/** Values `mrWatch` accepts; the first is the default (off). */
export const MR_WATCH_MODES = Object.freeze(['off', 'auto', 'gh', 'glab', 'gt'])
/** Default bound on one CLI command. */
export const MR_WATCH_TIMEOUT_MS = 15_000
/** CLI providers in the order `auto` probes an unknown self-hosted remote. */
export const MR_WATCH_PROVIDERS = Object.freeze(['gh', 'glab', 'gt'])

const MAX_BUFFER = 4 * 1024 * 1024
const MAX_BODY = 4_000
const MAX_ERROR = 300

const textOf = (value, limit = 500) => (typeof value === 'string' ? value.slice(0, limit) : '')
const objectRow = row => row !== null && typeof row === 'object' && !Array.isArray(row)

/** Parse a CLI JSON array; empty stdout is an empty list. */
function parseArray(stdout, label) {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') return []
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

/** Parse https://github.com/<owner>/<repo>/pull/<n>. */
function parseGithubPullUrl(value) {
  if (typeof value !== 'string') return undefined
  const match = /^https?:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(value.trim())
  return match === null ? undefined : { owner: match[1], repo: match[2], number: Number(match[3]) }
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

/** Pull one remote URL out of git remote get-url / remote -v / config output. */
function remoteFromOutput(stdout) {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') return undefined
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const scheme = /(?:https?|ssh|git):\/\/[^\s]+/i.exec(line)
    if (scheme !== null) return scheme[0]
    const scp = /(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+:[^\s]+/.exec(line)
    if (scp !== null && !/^[A-Za-z]:\\/.test(scp[0])) return scp[0]
    if (!line.includes('\t') && !/^\S+\s+\(/.test(line)) return line
  }
  return undefined
}

/** Read origin (or the first remote) with git; returns { remote } or { error }. */
async function readGitRemote(cwd, run, timeoutMs) {
  if (typeof cwd !== 'string' || cwd === '') return { error: 'workspace path is missing' }
  const attempts = [
    ['remote', 'get-url', 'origin'], ['remote', 'get-url'], ['remote', '-v'], ['config', '--get', 'remote.origin.url'],
  ]
  let lastError
  for (const args of attempts) {
    try {
      const result = await run('git', args, { cwd, timeoutMs })
      const remote = remoteFromOutput(result?.stdout ?? '')
      if (remote !== undefined) return { remote }
      lastError = 'no git remote in output'
    } catch (error) { lastError = errorText(error) }
  }
  return { error: lastError ?? 'no git remote found' }
}

/**
 * Pick a CLI from a workspace git remote. With an explicit `remote` string this
 * is synchronous; without one it reads the remote through `options.exec`
 * (function or `{ exec, timeoutMs }`, the same signature as the watcher exec).
 * Returns 'gh' | 'glab' | 'gt' or undefined when the host is unknown.
 */
export function detectProvider(cwd, remote, options = {}) {
  if (typeof remote === 'string' && remote.trim() !== '') return providerFromRemote(remote)
  const run = typeof options === 'function' ? options : options?.exec
  const exec = typeof run === 'function' ? run : execCli
  const timeoutMs = typeof options === 'object' && options?.timeoutMs !== undefined ? options.timeoutMs : MR_WATCH_TIMEOUT_MS
  return readGitRemote(cwd, exec, timeoutMs).then(result => (
    result.remote === undefined ? undefined : providerFromRemote(result.remote)
  ))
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
 * @returns {{start: Function, stop: Function, kick: Function, scan: Function}}
 */
export function createMrWatch({ runtime, config = {}, trace = () => {}, knob, emit, exec, intervalMs, timeoutMs = MR_WATCH_TIMEOUT_MS } = {}) {
  const run = typeof exec === 'function' ? exec : execCli
  const readKnob = typeof knob === 'function' ? knob : (_issue, key) => config?.[key]
  const status = () => (runtime.status ?? (runtime.status = {}))
  let stopped = false
  let timer
  let kickTimer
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
        'pr', 'list', '--head', branch, '--state', 'all', '--limit', '10',
        '--json', 'number,url,title,headRefName,headRefOid,state',
      ], cwd)
      return normalizeGithubPrs(result?.stdout ?? '')
    }
    if (provider === 'glab') {
      const result = await call('glab', ['mr', 'list', '--source-branch', branch, '--all', '--output', 'json'], cwd)
      return normalizeGitlabMrs(result?.stdout ?? '')
    }
    const result = await call('gt', [
      'pr', 'list', '--head', branch, '--state', 'all', '-L', '10', '--no-input',
      '--json', 'number,url,title,state,head,head_sha',
    ], cwd)
    return normalizeGiteaPrs(result?.stdout ?? '')
  }

  async function fetchGithubComments(pr, cwd, recordError) {
    const parsed = parseGithubPullUrl(pr.url)
    if (parsed === undefined) {
      recordError(`gh comments: cannot parse pull url ${pr.url}`)
      return []
    }
    const { owner, repo, number } = parsed
    const endpoints = [
      ['issue', `repos/${owner}/${repo}/issues/${number}/comments?per_page=100`],
      ['inline', `repos/${owner}/${repo}/pulls/${number}/comments?per_page=100`],
      ['review', `repos/${owner}/${repo}/pulls/${number}/reviews?per_page=100`],
    ]
    const comments = []
    for (const [kind, endpoint] of endpoints) {
      if (stopped) break
      try {
        const result = await call('gh', ['api', endpoint], cwd)
        comments.push(...normalizeGithubComments(kind, result?.stdout ?? ''))
      } catch (error) { recordError(`gh api ${endpoint}: ${errorText(error)}`) }
    }
    return comments
  }

  async function fetchGitlabComments(pr, cwd, recordError) {
    if (!Number.isInteger(pr.number)) {
      recordError(`glab notes: missing merge request number for ${pr.url}`)
      return []
    }
    const endpoint = `projects/:id/merge_requests/${pr.number}/notes?per_page=100`
    try {
      const result = await call('glab', ['api', endpoint], cwd)
      return normalizeGitlabNotes(result?.stdout ?? '')
    } catch (error) {
      recordError(`glab api ${endpoint}: ${errorText(error)}`)
      return []
    }
  }

  async function fetchGiteaComments(pr, cwd, recordError) {
    if (!Number.isInteger(pr.number)) {
      recordError(`gt comments: missing merge request number for ${pr.url}`)
      return []
    }
    const n = String(pr.number)
    const commands = [
      ['comment', ['pr', 'comment', 'list', n, '-L', '100', '--no-input', '--json', 'id,author,body,created_at']],
      ['review-comment', ['pr', 'review', 'comments', n, '--no-input', '--json', 'id,path,line,body,author']],
      ['review', ['pr', 'review', 'list', n, '--no-input', '--json', 'id,author,state,body']],
    ]
    const comments = []
    for (const [kind, args] of commands) {
      if (stopped) break
      try {
        const result = await call('gt', args, cwd)
        comments.push(...normalizeGiteaComments(kind, result?.stdout ?? ''))
      } catch (error) { recordError(`gt ${args.slice(0, 3).join(' ')} ${n}: ${errorText(error)}`) }
    }
    return comments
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
      if (isSeen(input.dedupeKey)) return false
      seen.add(input.dedupeKey)
      try {
        const result = await emit(input)
        if (result?.duplicate === true || result?.skipped === true) return false
        accepted()
        return true
      } catch (error) {
        recordError(`${context}: emit ${input.payload?.kind ?? ''}: ${errorText(error)}`)
        return false
      }
    }

    try {
      // Group by workspace + mode so a failed list command skips the whole
      // workspace before anything is emitted for it.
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
            const remote = await readGitRemote(workspace, run, timeoutMs)
            if (remote.remote === undefined) throw new Error(`remote detection failed: ${remote.error ?? 'no git remote found'}`)
            const detected = providerFromRemote(remote.remote)
            if (detected !== undefined) provider = detected
            else probeOrder = [...MR_WATCH_PROVIDERS]
            trace(`mr-watch:remote ${workspace} ${remote.remote} -> ${detected ?? 'probe'}`)
          } else {
            provider = mode
          }
        } catch (error) {
          recordError(`${mode} ${workspace}: ${errorText(error)}`)
          continue
        }

        // Phase 1: every list command must succeed and parse as JSON (an empty
        // array is a successful empty list); on failure skip the workspace.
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
                } catch (error) { probeErrors.push(`${candidate}: ${errorText(error)}`) }
              }
              if (result === undefined) throw new Error(`provider probe failed: ${probeErrors.join('; ')}`)
              listed.push({ issue, branch, prs: result })
            } else {
              listed.push({ issue, branch, prs: await listPrs(provider, branch, workspace) })
            }
          }
        } catch (error) {
          if (provider !== null) lastProvider = provider
          recordError(`${provider ?? mode} ${workspace}: ${errorText(error)}`)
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
            await send({
              source: 'mr-watch', type: 'external.received', partition: 'external:mr-watch',
              dedupeKey: `mr-watch:pr:${provider}:${pr.url}:${pr.sha ?? ''}:${pr.state}`,
              payload: {
                kind: 'pr', action: pr.state === 'open' ? 'synchronize' : 'closed', state: pr.state,
                url: pr.url, number: pr.number, branch: prBranch, sha: pr.sha, title: pr.title, issueId: issue.id,
              },
            }, () => { links += 1 }, context)
            if (stopped) break

            const cacheKey = `${provider}:${pr.url}`
            let list = commentCache.get(cacheKey)
            if (list === undefined) {
              list = provider === 'gh'
                ? await fetchGithubComments(pr, workspace, noteError)
                : provider === 'glab'
                  ? await fetchGitlabComments(pr, workspace, noteError)
                  : await fetchGiteaComments(pr, workspace, noteError)
              commentCache.set(cacheKey, list)
            }
            for (const comment of list) {
              if (stopped) break
              const body = typeof comment.body === 'string' ? comment.body : ''
              if (body.trim() === '') continue
              const id = String(comment.id ?? '').slice(0, 200)
              await send({
                source: 'mr-watch', type: 'external.received', partition: 'external:mr-watch',
                dedupeKey: `mr-watch:comment:${provider}:${pr.url}:${id}`,
                payload: {
                  kind: 'mr_comment', action: 'created', url: pr.url, branch: prBranch, sha: pr.sha,
                  issueId: issue.id, number: pr.number,
                  comment: {
                    id, body: body.slice(0, MAX_BODY), author: authorOf(comment.author),
                    ...(comment.authorType ? { authorType: textOf(comment.authorType, 64) } : {}),
                  },
                },
              }, () => { comments += 1 }, context)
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
      const message = errorText(error)
      status().lastMrWatchError = message
      status().lastMrWatch = { at: Date.now(), ok: false, provider: null, issues: 0, links: 0, comments: 0, errors: [message] }
      trace(`mr-watch:scan-failed ${message}`)
      return status().lastMrWatch
    }).finally(() => { if (inFlight === current) inFlight = undefined })
    inFlight = current
    return current
  }

  function schedule() {
    if (stopped || kickTimer !== undefined) return
    kickTimer = setTimeout(() => {
      kickTimer = undefined
      if (stopped) return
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
    if (timer !== undefined) { clearInterval(timer); timer = undefined }
    if (kickTimer !== undefined) { clearTimeout(kickTimer); kickTimer = undefined }
  }

  function kick() { schedule() }

  return { start, stop, kick, scan }
}
