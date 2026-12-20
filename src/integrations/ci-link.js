/**
 * CI / PR linking: turn outside CI and pull-request signals into requirement
 * events, and the acceptance gate that reads them (docs/guides/CI-LINK.md).
 *
 * Two halves, matching the two-stage bus:
 *
 * 1. Ingress (`githubPayload`, called by ingress-http.js) only *normalizes*: a
 *    GitHub webhook body is slimmed to the fields below (real `pull_request`
 *    bodies exceed the bus's 16 KiB inline payload) and appended as
 *    `external.received`. Nothing here wakes or reads requirements.
 * 2. Dispatch (`createCiLink().onEvent`, a producer like auto-review.js) reads
 *    an `external.received`, finds the requirement it belongs to and writes
 *    `issue.linked` (a pull request) or `issue.ci` (one CI result). Both fold
 *    through `foldIssue` → `foldCiLink`; `issue.ci` carries `alert: true` only
 *    for the first failure of a commit while the requirement is being worked
 *    on or waits for acceptance, and that is the only CI event policy.js wakes.
 *
 * @module dsh-baton-loop/ci-link
 */

/** Most pull requests one requirement remembers (oldest dropped first). */
export const MAX_LINKED_PRS = 10
/** Most checks kept for the current commit. */
export const MAX_CI_RUNS = 20
/** Superseded commits remembered so a late result for one is ignored. */
const MAX_PREVIOUS_SHAS = 5
/** Longest PR body scanned for a requirement id. */
const MAX_TEXT = 4_000

/** GitHub webhook events the ingress slims and the linker reads. */
export const GITHUB_EVENTS = Object.freeze(['pull_request', 'check_suite', 'check_run', 'workflow_run', 'status'])

/** States in which a CI failure is news for the follower session. */
const ALERT_STATES = Object.freeze(['in_progress', 'awaiting_acceptance'])

const SUCCESS = new Set(['success', 'succeeded', 'passed', 'pass', 'ok', 'neutral', 'skipped'])
const FAILURE = new Set(['failure', 'failed', 'fail', 'error', 'errored', 'timed_out', 'cancelled', 'canceled', 'action_required', 'startup_failure', 'aborted', 'unstable'])
const PENDING = new Set(['pending', 'queued', 'in_progress', 'requested', 'waiting', 'running', 'stale', 'expected'])

const text = (value, limit = 500) => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, limit) : undefined)
const strings = values => (Array.isArray(values) ? values.map(value => text(value, 255)).filter(Boolean) : [])

/**
 * One CI conclusion as `success` / `failure` / `pending`, or null when the
 * word is unknown (the signal is then ignored with a diagnostic). Neutral and
 * skipped checks do not block; cancelled and timed-out ones do.
 */
export function normalizeConclusion(value) {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (SUCCESS.has(word)) return 'success'
  if (FAILURE.has(word)) return 'failure'
  if (PENDING.has(word)) return 'pending'
  return null
}

/** `open` / `merged` / `closed`, or null. */
function normalizePrState(value) {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (word === 'open' || word === 'opened' || word === 'reopened') return 'open'
  if (word === 'merged') return 'merged'
  if (word === 'closed') return 'closed'
  return null
}

/** A check's verdict from GitHub's `status` + `conclusion` pair. */
function checkConclusion(status, conclusion) {
  return status !== undefined && status !== 'completed' ? 'pending' : conclusion ?? 'pending'
}

/** Head branches of the pull requests GitHub attaches to a check. */
const prBranches = list => (Array.isArray(list) ? list.map(item => item?.head?.ref) : [])

/**
 * Slim one GitHub webhook body into the payload the bus stores. Returns
 * undefined for events the linker does not read (the body is then stored as
 * before). The result is flat, in the same shape the generic entry accepts:
 * `{ kind: 'pr' | 'ci' | null, ... }` plus `githubEvent` / `action` / `repository`.
 * @param eventName - the `x-github-event` header.
 * @param body - parsed webhook body.
 */
export function githubPayload(eventName, body) {
  if (!GITHUB_EVENTS.includes(eventName) || body === null || typeof body !== 'object') return undefined
  const base = { githubEvent: eventName, action: text(body.action, 64) ?? null, repository: text(body.repository?.full_name, 255) ?? null }
  if (eventName === 'pull_request') {
    const pr = body.pull_request ?? {}
    const known = ['opened', 'reopened', 'synchronize', 'edited', 'ready_for_review', 'closed'].includes(body.action)
    return {
      ...base,
      kind: known ? 'pr' : null,
      url: text(pr.html_url, 1000),
      number: Number.isInteger(pr.number) ? pr.number : Number.isInteger(body.number) ? body.number : undefined,
      state: pr.merged === true ? 'merged' : body.action === 'closed' || pr.state === 'closed' ? 'closed' : 'open',
      branch: text(pr.head?.ref, 255),
      sha: text(pr.head?.sha, 64),
      title: text(pr.title, 500),
      body: text(pr.body, MAX_TEXT),
    }
  }
  if (eventName === 'check_run') {
    const run = body.check_run ?? {}
    return {
      ...base,
      kind: 'ci',
      name: text(run.name, 200) ?? 'check_run',
      conclusion: checkConclusion(run.status, run.conclusion),
      url: text(run.html_url, 1000) ?? text(run.details_url, 1000),
      sha: text(run.head_sha, 64),
      branch: text(run.check_suite?.head_branch, 255),
      branches: strings(prBranches(run.pull_requests)),
    }
  }
  if (eventName === 'check_suite') {
    const suite = body.check_suite ?? {}
    const sha = text(suite.head_sha, 64)
    const repo = text(body.repository?.html_url, 1000)
    return {
      ...base,
      kind: 'ci',
      name: text(suite.app?.name, 200) ?? 'check_suite',
      conclusion: checkConclusion(suite.status, suite.conclusion),
      url: repo && sha ? `${repo}/commit/${sha}/checks` : undefined,
      sha,
      branch: text(suite.head_branch, 255),
      branches: strings(prBranches(suite.pull_requests)),
    }
  }
  if (eventName === 'workflow_run') {
    const run = body.workflow_run ?? {}
    return {
      ...base,
      kind: 'ci',
      name: text(run.name, 200) ?? 'workflow_run',
      conclusion: checkConclusion(run.status, run.conclusion),
      url: text(run.html_url, 1000),
      sha: text(run.head_sha, 64),
      branch: text(run.head_branch, 255),
      branches: strings(prBranches(run.pull_requests)),
    }
  }
  // `status` (commit status API, used by older CI integrations).
  return {
    ...base,
    kind: 'ci',
    name: text(body.context, 200) ?? 'status',
    conclusion: text(body.state, 32) ?? 'pending',
    url: text(body.target_url, 1000),
    sha: text(body.sha, 64),
    branches: strings(Array.isArray(body.branches) ? body.branches.map(item => item?.name) : []),
  }
}

/**
 * The CI/PR signal one `external.received` carries, or null when it carries
 * none. Both the slimmed GitHub payload and the documented generic payload
 * (`{ kind: 'ci' | 'pr', issueId?, branch?, sha?, ... }`) land here.
 * @returns `{ signal }`, `{ error }` for a malformed CI/PR payload, or null.
 */
export function signalOf(event) {
  if (event?.type !== 'external.received') return null
  const payload = event.payload ?? {}
  if (payload.kind !== 'ci' && payload.kind !== 'pr') return null
  const branches = [...new Set([text(payload.branch, 255), ...strings(payload.branches)].filter(Boolean))]
  const common = { issueId: text(payload.issueId, 200), branches, sha: text(payload.sha, 64), url: text(payload.url, 1000) }
  if (payload.kind === 'ci') {
    const conclusion = normalizeConclusion(payload.conclusion)
    if (conclusion === null) return { error: `unknown CI conclusion: ${String(payload.conclusion)}` }
    return { signal: { kind: 'ci', ...common, conclusion, name: text(payload.name, 200) ?? 'ci' } }
  }
  const state = normalizePrState(payload.state)
  if (state === null) return { error: `unknown PR state: ${String(payload.state)}` }
  if (common.url === undefined) return { error: 'a PR signal needs url' }
  return {
    signal: {
      kind: 'pr', ...common, state,
      number: Number.isInteger(payload.number) ? payload.number : undefined,
      title: text(payload.title, 500),
      body: text(payload.body, MAX_TEXT),
    },
  }
}

const ID_CHAR = 'A-Za-z0-9_-'
// An id ends at a non-id character, or at a `-` that starts a non-numeric word
// (`baton/issue-…-retry` mentions the id; `smoke-1` does not match `smoke-10`).
const ID_END = '(?=$|[^A-Za-z0-9_-]|-[A-Za-z_])'
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Requirement ids mentioned in free text (whole tokens only). */
function mentioned(textValue, issues) {
  if (textValue === '') return []
  const found = new Set()
  for (const issue of issues) {
    if (typeof issue?.id !== 'string' || issue.id === '' || issue.state === 'closed') continue
    if (new RegExp(`(^|[^${ID_CHAR}])${escape(issue.id)}${ID_END}`).test(textValue)) found.add(issue.id)
  }
  // The panel shows `issue-` plus the first 8 hex digits; a unique prefix counts.
  for (const match of textValue.matchAll(new RegExp(`(?:^|[^${ID_CHAR}])(issue-[0-9a-f]{8})${ID_END}`, 'gi'))) {
    const prefix = `${match[1].toLowerCase()}-`
    const hits = issues.filter(issue => issue.state !== 'closed' && typeof issue.id === 'string' && issue.id.toLowerCase().startsWith(prefix))
    if (hits.length === 1) found.add(hits[0].id)
  }
  return [...found]
}

/**
 * Which requirement a signal belongs to. First match wins:
 *
 * 1. an explicit `issueId` (generic payload);
 * 2. a branch named `baton/<issueId>` (the worktree convention);
 * 3. a branch, commit or PR url already linked to one requirement
 *    (`links.prs[].branch` / `.sha` / `.url`, or the commit its `ci` tracks);
 * 4. a requirement id written in the PR title, body or a branch name.
 *
 * More than one candidate at a step, or none at all, links nothing.
 * @param signal - from {@link signalOf}.
 * @param issues - every requirement snapshot.
 * @returns `{ issueId, via }` or `{ reason }`.
 */
export function matchIssue(signal, issues) {
  const list = Array.isArray(issues) ? issues.filter(issue => typeof issue?.id === 'string') : []
  const byId = new Map(list.map(issue => [issue.id, issue]))
  if (signal.issueId !== undefined) {
    return byId.has(signal.issueId) ? { issueId: signal.issueId, via: 'explicit' } : { reason: `no requirement ${signal.issueId}` }
  }
  const pick = (ids, via) => {
    const unique = [...new Set(ids)]
    if (unique.length === 1) return { issueId: unique[0], via }
    if (unique.length > 1) return { reason: `ambiguous (${via}): ${unique.slice(0, 5).join(', ')}` }
    return undefined
  }
  const baton = signal.branches.filter(branch => branch.startsWith('baton/')).map(branch => branch.slice(6)).filter(id => byId.has(id))
  const byBranch = pick(baton, 'branch')
  if (byBranch) return byBranch
  const linked = list.filter(issue => issue.state !== 'closed' && (
    (Array.isArray(issue.links?.prs) && issue.links.prs.some(pr => (pr.branch && signal.branches.includes(pr.branch)) || (signal.sha && pr.sha === signal.sha) || (signal.url !== undefined && pr.url === signal.url)))
    || (signal.sha !== undefined && issue.ci?.sha === signal.sha)))
  const byLink = pick(linked.map(issue => issue.id), 'link')
  if (byLink) return byLink
  const textValue = [signal.title, signal.body, ...signal.branches].filter(Boolean).join('\n')
  const byMention = pick(mentioned(textValue, list), 'mention')
  if (byMention) return byMention
  return { reason: 'no branch, link or requirement id matched' }
}

/** Aggregate of the checks of one commit: any failure fails, all success passes. */
export function rollup(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return 'pending'
  if (runs.some(run => run.conclusion === 'failure')) return 'failure'
  return runs.every(run => run.conclusion === 'success') ? 'success' : 'pending'
}

/** A PR entry as stored on `links.prs`. */
function prEntry(pr, at) {
  const entry = { url: pr.url, state: normalizePrState(pr.state) ?? 'open', at }
  if (Number.isInteger(pr.number)) entry.number = pr.number
  if (typeof pr.branch === 'string' && pr.branch !== '') entry.branch = pr.branch
  if (typeof pr.sha === 'string' && pr.sha !== '') entry.sha = pr.sha
  return entry
}

/** A fresh `ci` record waiting for the checks of `sha`. */
function startCommit(ci, sha, at) {
  const previous = Array.isArray(ci?.previous) ? ci.previous : []
  return { sha, conclusion: 'pending', at, runs: [], previous: ci?.sha ? [...previous.filter(item => item !== ci.sha), ci.sha].slice(-MAX_PREVIOUS_SHAS) : previous }
}

/**
 * Fold `issue.linked` / `issue.ci` into a requirement (called by `foldIssue`).
 * Bookkeeping only: never moves the state or `updatedAt`.
 *
 * - `issue.linked`: upsert `links.prs` by url (newest last, at most
 *   {@link MAX_LINKED_PRS}; `merged` is final). An open PR with a new head commit
 *   restarts `ci` for that commit, so the old verdict no longer counts.
 * - `issue.ci`: one check result. A new commit starts a new run list; a result
 *   for a commit already superseded is ignored; the same check name replaces
 *   its earlier result; `conclusion` is the {@link rollup} of the list.
 */
export function foldCiLink(issue, event) {
  const payload = event.payload ?? {}
  const at = event.ts
  if (event.type === 'issue.linked') {
    const pr = payload.pr
    if (pr === null || typeof pr !== 'object' || typeof pr.url !== 'string' || pr.url === '') return issue
    const prs = Array.isArray(issue.links?.prs) ? issue.links.prs : []
    const old = prs.find(item => item.url === pr.url)
    const entry = { ...old, ...prEntry(pr, at) }
    if (old?.state === 'merged') entry.state = 'merged'
    const next = { ...issue, links: { ...(issue.links ?? {}), prs: [...prs.filter(item => item.url !== pr.url), entry].slice(-MAX_LINKED_PRS) } }
    if (entry.state === 'open' && entry.sha && issue.ci?.sha !== entry.sha && !(issue.ci?.previous ?? []).includes(entry.sha)) next.ci = startCommit(issue.ci, entry.sha, at)
    return next
  }
  const run = payload.run
  const conclusion = normalizeConclusion(run?.conclusion)
  if (run === null || typeof run !== 'object' || conclusion === null) return issue
  const sha = typeof run.sha === 'string' && run.sha !== '' ? run.sha : undefined
  const ci = issue.ci ?? null
  if (sha !== undefined && Array.isArray(ci?.previous) && ci.previous.includes(sha)) return issue
  const base = ci === null ? startCommit(null, sha ?? null, at) : sha === undefined || ci.sha === sha || ci.sha == null ? { ...ci, sha: ci.sha ?? sha ?? null } : startCommit(ci, sha, at)
  const name = typeof run.name === 'string' && run.name !== '' ? run.name.slice(0, 200) : 'ci'
  const row = { name, conclusion, at }
  if (typeof run.url === 'string' && run.url !== '') row.url = run.url.slice(0, 1000)
  const runs = [...(base.runs ?? []).filter(item => item.name !== name), row].slice(-MAX_CI_RUNS)
  const overall = rollup(runs)
  // The headline is the first failing check when there is one: that is what a
  // human (and the woken session) needs to open.
  const headline = runs.find(item => item.conclusion === 'failure') ?? row
  const next = { ...base, conclusion: overall, name: headline.name, at, runs }
  if (headline.url) next.url = headline.url
  else delete next.url
  return { ...issue, ci: next }
}

/**
 * Whether one CI result is news for the follower: the commit's aggregate turns
 * to failure now (it was not failing for this commit before) while the
 * requirement is in progress or waits for acceptance. A second failing check of
 * the same commit, a redelivery, or a success never alerts.
 */
export function ciAlert(issue, ciEvent) {
  if (!ALERT_STATES.includes(issue?.state)) return false
  const before = issue.ci ?? null
  const after = foldCiLink(issue, ciEvent).ci ?? null
  if (after === null || after === before || after.conclusion !== 'failure') return false
  return !(before?.conclusion === 'failure' && before.sha === after.sha)
}

/**
 * What the CI gate still misses. `required` is the `requireCiPass` setting;
 * off means no gate at all.
 * @returns human-readable gaps; empty means "CI does not block".
 */
export function ciGaps(issue, required) {
  if (required !== true) return []
  const ci = issue?.ci
  if (ci === null || typeof ci !== 'object' || !Array.isArray(ci.runs) || ci.runs.length === 0) return ['未收到 CI 结果']
  if (ci.conclusion === 'success') return []
  const commit = typeof ci.sha === 'string' && ci.sha !== '' ? `（提交 ${ci.sha.slice(0, 7)}）` : ''
  if (ci.conclusion === 'failure') return [`CI 未通过${commit}：${ci.name ?? 'ci'} 失败${ci.url ? ` ${ci.url}` : ''}`]
  return [`CI 尚未完成${commit}`]
}

/** One-line text of an `issue.ci` for the wake message and notices. */
function ciSummary(run, alert) {
  const commit = run.sha ? `，提交 ${run.sha.slice(0, 7)}` : ''
  const link = run.url ? `：${run.url}` : ''
  if (alert) return `CI 失败：检查「${run.name}」未通过${commit}${link}`
  return `CI 结果：${run.name} ${run.conclusion}${commit}`
}

/** `{ url, number?, state, branch?, sha? }` from a PR signal or tool input. */
export function prOf(input) {
  const pr = { url: input.url, state: normalizePrState(input.state) ?? 'open' }
  if (Number.isInteger(input.number)) pr.number = input.number
  const branch = input.branch ?? input.branches?.[0]
  if (typeof branch === 'string' && branch !== '') pr.branch = branch
  if (typeof input.sha === 'string' && input.sha !== '') pr.sha = input.sha
  return pr
}

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime (`store`, `status`).
 * @param {(message: string) => void} deps.trace debug sink.
 * @param {(input: object) => Promise<object>} deps.emit append one event.
 */
export function createCiLink({ runtime, trace = () => {}, emit }) {
  function diagnose(event, outcome) {
    runtime.status.lastCiLink = { eventId: event.id, at: Date.now(), ...outcome }
    if (outcome.linked === false) trace(`ci-link:unlinked ${event.id} ${outcome.reason}`)
  }

  async function link(event) {
    const parsed = signalOf(event)
    if (parsed === null) return
    if (parsed.error) return diagnose(event, { linked: false, reason: parsed.error })
    const { signal } = parsed
    const issues = (runtime.store?.entries('issues') ?? []).map(([, row]) => row.issue).filter(Boolean)
    const match = matchIssue(signal, issues)
    if (match.issueId === undefined) return diagnose(event, { linked: false, kind: signal.kind, reason: match.reason })
    const issue = runtime.store.get('issues', match.issueId)?.issue
    const source = event.source ?? 'external'
    const common = {
      source: 'workbench',
      dedupeKey: `ci-link:${event.id}`,
      partition: `issue:${match.issueId}`,
      subject: { kind: 'issue', id: match.issueId },
      causationId: event.id,
    }
    const by = { via: match.via, externalEventId: event.id, automated: true, by: 'ci', bySessionId: `external:${source}` }
    if (signal.kind === 'pr') {
      const pr = prOf(signal)
      await emit({ ...common, type: 'issue.linked', payload: { issueId: match.issueId, kind: 'pr', pr, ...by, summary: `关联 PR（${pr.state}）：${pr.url}` } })
    } else {
      const run = { name: signal.name, conclusion: signal.conclusion }
      if (signal.sha) run.sha = signal.sha
      if (signal.url) run.url = signal.url
      const alert = ciAlert(issue, { type: 'issue.ci', ts: Date.now(), payload: { run } })
      await emit({ ...common, type: 'issue.ci', payload: { issueId: match.issueId, run, alert, ...by, summary: ciSummary(run, alert) } })
    }
    diagnose(event, { linked: true, kind: signal.kind, issueId: match.issueId, via: match.via })
  }

  return {
    /**
     * Dispatch hook. Never throws: an unlinked or failed delivery is a
     * diagnostic (`status.lastCiLink` / `status.lastCiLinkError`), not a reason
     * to hold the bus.
     */
    async onEvent(event) {
      if (event?.type !== 'external.received') return
      try {
        await link(event)
      } catch (error) {
        runtime.status.lastCiLinkError = `${event.id}: ${error?.message ?? error}`
        trace(`ci-link:error ${runtime.status.lastCiLinkError}`)
      }
    },
  }
}
