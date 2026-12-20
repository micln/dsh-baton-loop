/**
 * Outbound notices: the `notify` consumer of the dispatch subscription.
 *
 * `config.notify.outbound` is a list of endpoints:
 *
 *     { url, secret?, events?: string[], format?: 'generic' | 'dingtalk' }
 *
 * `events` defaults to `['task.completed']`, which is exactly what the plugin
 * sent before this module existed. A notice is computed from one bus event
 * (`noticeFor`) and posted once per endpoint that subscribed to its type.
 *
 * Delivery never holds the bus: `onEvent` schedules the POSTs and returns, each
 * POST has a timeout, a failure only lands in `status.lastNotifyError`, and
 * there is no retry. An event redelivered to dispatch (a concurrency retry)
 * does not post twice in the same process (`seen`); after a restart a notice
 * may repeat — delivery is best effort, not exactly once.
 *
 * @module dsh-baton-loop/notify
 */
import { createHmac } from 'node:crypto'
import { resolveSecret } from './ingress.js'

/** Notice types an endpoint may subscribe to. */
export const NOTIFY_EVENTS = Object.freeze([
  'task.completed',
  'task.failed',
  'issue.blocked',
  'issue.submitted',
  'issue.machine_reviewed',
  'issue.review_skipped',
  // CI linking (ci-link.js): the first failure of a commit, and a merged PR.
  'issue.ci',
  'issue.pr_merged',
])

/** What an endpoint receives when it names no `events` (the pre-existing behaviour). */
export const DEFAULT_NOTIFY_EVENTS = Object.freeze(['task.completed'])

/** How many event ids the in-process duplicate guard remembers. */
const SEEN_LIMIT = 1000

const HEADINGS = Object.freeze({
  'task.completed': '子任务完成',
  'task.failed': '子任务失败',
  'issue.blocked': '需求受阻，需要人处理',
  'issue.submitted': '需求待验收',
  'issue.review_skipped': '审查员未派出',
  'issue.ci': 'CI 失败',
  'issue.pr_merged': 'PR 已合并',
})

/**
 * The notice one bus event produces, or null.
 *
 * - `issue.blocked` with `needs: 'agent'` is a block the agent resolves itself
 *   (waiting for a subtask): no notice. Missing `needs` means `human`.
 * - A reviewer's verdict is `issue.machine_reviewed` (pre-review accept) or an
 *   `issue.reviewed` that carries `machine: true` (reject, or a direct accept).
 * - `notify: false` on a task receipt keeps it silent, as before.
 * @param event - bus event.
 * @param issue - requirement snapshot the event concerns (optional).
 * @returns `{ type, heading, reason }` or null.
 */
export function noticeFor(event, issue) {
  const payload = event?.payload ?? {}
  const text = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : '')
  switch (event?.type) {
    case 'task.completed':
    case 'task.failed':
      if (payload.notify === false) return null
      return { type: event.type, heading: HEADINGS[event.type], reason: text(payload.summary) }
    case 'issue.blocked':
      if (payload.needs === 'agent') return null
      return { type: 'issue.blocked', heading: HEADINGS['issue.blocked'], reason: text(payload.reason) || text(payload.summary) }
    case 'issue.submitted':
      return { type: 'issue.submitted', heading: HEADINGS['issue.submitted'], reason: text(payload.summary) }
    case 'issue.review_skipped':
      return { type: 'issue.review_skipped', heading: HEADINGS['issue.review_skipped'], reason: text(payload.summary) || text(payload.reason) }
    case 'issue.machine_reviewed':
      return { type: 'issue.machine_reviewed', heading: '机器初审通过，等人终审', reason: text(payload.note) }
    // Only the failure that also wakes the follower (`alert`): one per commit.
    case 'issue.ci':
      if (payload.alert !== true) return null
      return { type: 'issue.ci', heading: HEADINGS['issue.ci'], reason: text(payload.summary) }
    case 'issue.linked':
      if (payload.pr?.state !== 'merged') return null
      return { type: 'issue.pr_merged', heading: HEADINGS['issue.pr_merged'], reason: text(payload.pr.url) }
    case 'issue.reviewed':
      if (payload.machine !== true) return null
      return {
        type: 'issue.machine_reviewed',
        heading: payload.verdict === 'accept' ? '审查员已通过验收' : '审查员打回需求',
        reason: text(payload.note),
      }
    default:
      return null
  }
}

/**
 * Validate one configured endpoint.
 * @returns `{ url, secret, events, format }` or `{ error }`.
 */
export function normalizeEndpoint(raw) {
  if (raw === null || typeof raw !== 'object') return { error: 'endpoint must be an object' }
  let parsed
  try { parsed = new URL(raw.url) } catch { return { error: 'endpoint url is not a URL' } }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { error: `endpoint url must be http(s): ${parsed.protocol}` }
  const format = raw.format === undefined ? 'generic' : raw.format
  if (format !== 'generic' && format !== 'dingtalk') return { error: `unknown notify format: ${String(format)}` }
  const events = Array.isArray(raw.events) && raw.events.length > 0
    ? raw.events.filter(item => typeof item === 'string')
    : [...DEFAULT_NOTIFY_EVENTS]
  return { url: raw.url, host: parsed.host, secret: raw.secret, events: new Set(events), format }
}

/**
 * DingTalk custom-robot signature: `HmacSHA256(key=secret, timestamp + "\n" +
 * secret)`, Base64, then URL-encoded.
 * @param secret - the robot's `SEC…` secret.
 * @param timestamp - milliseconds since the epoch.
 * @returns the URL-encoded `sign` value.
 */
export function dingtalkSign(secret, timestamp) {
  const digest = createHmac('sha256', secret).update(`${timestamp}\n${secret}`, 'utf8').digest('base64')
  return encodeURIComponent(digest)
}

/** Webhook URL with `timestamp` and `sign` appended. */
export function dingtalkUrl(url, secret, timestamp) {
  const joiner = url.includes('?') ? '&' : '?'
  return `${url}${joiner}timestamp=${timestamp}&sign=${dingtalkSign(secret, timestamp)}`
}

/** Facts every format shows: requirement, state, reason, project. */
function factsOf(notice, event, issue) {
  return {
    issueId: issue?.id ?? event.payload?.issueId ?? null,
    title: issue?.title ?? null,
    state: issue?.state ?? null,
    project: issue?.workspaceTitle ?? issue?.workspaceId ?? null,
    reason: notice.reason || null,
    taskId: event.payload?.taskId ?? null,
  }
}

/** Generic JSON body: the old shape (`eventId`, `type`, `payload`) plus `notice`. */
export function genericBody(notice, event, issue) {
  return { eventId: event.id, type: notice.type, payload: event.payload, notice: { heading: notice.heading, ...factsOf(notice, event, issue) } }
}

/** DingTalk `markdown` message: title plus requirement, state, reason, project. */
export function dingtalkBody(notice, event, issue) {
  const facts = factsOf(notice, event, issue)
  const subject = facts.title ?? facts.issueId ?? facts.taskId ?? event.id
  const title = `Baton Loop · ${notice.heading}`
  const lines = [
    `### ${notice.heading}`,
    `- 需求：${facts.title ?? '（无标题）'}${facts.issueId ? `（${facts.issueId}）` : ''}`,
    `- 状态：${facts.state ?? '未知'}`,
    `- 原因：${facts.reason ?? '（未说明）'}`,
    `- 项目：${facts.project ?? '未知'}`,
  ]
  if (facts.taskId) lines.push(`- 子任务：${facts.taskId}`)
  lines.push(`- 事件：${event.type} · ${event.id}`)
  return { msgtype: 'markdown', markdown: { title: `${title}：${subject}`.slice(0, 200), text: lines.join('\n') } }
}

/**
 * @param {object} deps
 * @param {object} deps.runtime plugin runtime (`status`).
 * @param {object} deps.config live plugin config (`notify.outbound`, `notify.timeoutMs`).
 * @param {(message: string) => void} [deps.trace] debug sink.
 * @param {typeof fetch} [deps.fetchImpl] HTTP client (tests inject one).
 * @param {() => number} [deps.now] clock for the DingTalk timestamp.
 */
export function createNotify({ runtime, config, trace = () => {}, fetchImpl, now = () => Date.now() }) {
  const seen = new Set()
  const pending = new Set()

  function fail(notice, event, host, error) {
    runtime.status.lastNotifyError = `${notice.type} ${event.id} -> ${host}: ${error?.message ?? error}`
    trace(`notify:error ${runtime.status.lastNotifyError}`)
  }

  async function send(endpoint, notice, event, issue) {
    const post = fetchImpl ?? globalThis.fetch
    if (typeof post !== 'function') throw new Error('fetch is unavailable')
    const secret = endpoint.secret === undefined ? undefined : resolveSecret(endpoint.secret)
    // A configured secret that does not resolve (`env:NAME` unset) is an error,
    // never "send unsigned": the robot would reject it, a receiver would trust it.
    if (endpoint.secret !== undefined && secret === undefined) throw new Error('secret is configured but does not resolve (unset env: variable?)')
    let url = endpoint.url
    const headers = { 'content-type': 'application/json' }
    let body
    if (endpoint.format === 'dingtalk') {
      if (secret !== undefined) url = dingtalkUrl(endpoint.url, secret, now())
      body = JSON.stringify(dingtalkBody(notice, event, issue))
    } else {
      body = JSON.stringify(genericBody(notice, event, issue))
      // Same scheme as the generic ingress: hex HMAC-SHA256 of the raw body.
      if (secret !== undefined) headers['x-workbench-signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
    }
    const timeoutMs = Number.isInteger(config.notify?.timeoutMs) && config.notify.timeoutMs > 0 ? config.notify.timeoutMs : 5_000
    const response = await post(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) })
    if (!response?.ok) throw new Error(`HTTP ${response?.status ?? '?'}`)
    if (endpoint.format === 'dingtalk') {
      // The robot answers 200 with an errcode; non-zero means it was refused.
      const data = await response.json().catch(() => null)
      if (data !== null && typeof data === 'object' && data.errcode !== undefined && data.errcode !== 0) {
        throw new Error(`dingtalk errcode ${data.errcode}: ${data.errmsg ?? ''}`)
      }
    }
    runtime.status.lastNotify = { type: notice.type, eventId: event.id, host: endpoint.host, at: Date.now() }
  }

  return {
    /**
     * Dispatch hook: compute the notice and schedule the POSTs. Synchronous and
     * never throws, so the bus advances no matter what the receivers do.
     */
    onEvent(event, issue) {
      try {
        const notice = noticeFor(event, issue)
        if (notice === null || seen.has(event.id)) return
        seen.add(event.id)
        if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
        const endpoints = Array.isArray(config.notify?.outbound) ? config.notify.outbound : []
        for (const raw of endpoints) {
          const endpoint = normalizeEndpoint(raw)
          if (endpoint.error) { fail(notice, event, 'config', new Error(endpoint.error)); continue }
          if (!endpoint.events.has(notice.type)) continue
          const job = send(endpoint, notice, event, issue)
            .catch(error => fail(notice, event, endpoint.host, error))
            .finally(() => pending.delete(job))
          pending.add(job)
        }
      } catch (error) {
        runtime.status.lastNotifyError = `notify ${event?.id}: ${error?.message ?? error}`
      }
    },
    /** Wait for scheduled POSTs (tests and teardown only). */
    async drain() {
      while (pending.size > 0) await Promise.allSettled([...pending])
    },
  }
}
