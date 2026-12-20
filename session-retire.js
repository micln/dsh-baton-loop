/**
 * Ending a requirement's session once the requirement settles.
 *
 * A requirement that was submitted, accepted or closed has nothing left for its
 * session to do. Leaving that session running is what made the panel show
 * "待人验收" while the requirement's session was still running (issue-60333c45):
 * the state was final but the chat behind it was not.
 *
 * Two rules make this safe:
 *
 * - Only sessions this plugin opened are ended, through the handle kept here.
 *   `ctx.agents.get()` hands back a bare agent with no way to stop it, and a
 *   human's own session must never be touched.
 * - Ending is not deleting. The session log stays on disk, so a later comment or
 *   a rejected review resumes the same conversation through `reuseAgent()`; a
 *   wake that arrives first cancels the retirement outright (`keep`).
 *
 * The wait is bounded: a session parked on an unanswerable question must not pin
 * its requirement forever.
 */

/** How long a settled requirement's session may keep running before it ends anyway. */
export const RETIRE_WAIT_MS = 120_000

const SETTLED = new Set(['awaiting_acceptance', 'accepted', 'closed'])

/** A follower session ends once its requirement settles. */
const leadSettled = (issue, sessionId) => issue.leadSessionId === sessionId && SETTLED.has(issue.state)
/** A previous stage's session ends once the requirement moved to another session. */
const handedOff = (issue, sessionId) => issue.leadSessionId !== sessionId
/** Unref'd sleep: a pending retirement must never hold the process open. */
function sleep(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * @param options.readIssue - `(issueId) => issue | undefined`, the live record.
 * @param options.onRetire - called once a session was actually released.
 * @param options.onError - called when a retirement failed; never swallowed.
 * @param options.trace - debug sink (`WB_DEBUG=1`).
 * @param options.waitMs - override for the bound on waiting for the turn to drain.
 */
export function createRetirement({ readIssue, onRetire = () => {}, onError = () => {}, trace = () => {}, waitMs = RETIRE_WAIT_MS } = {}) {
  /** sessionId → the handle that can end it. */
  const handles = new Map()
  /** sessionId → { issueId, wanted } whose settlement is waiting for the turn to drain. */
  const requests = new Map()

  async function retire(sessionId) {
    const handle = handles.get(sessionId)
    if (handle === undefined) {
      requests.delete(sessionId)
      return
    }
    const agent = handle.agent
    // The submit turn may still be running (the tool call is what led here), so
    // wait for it instead of cancelling the turn that reported the work done.
    if (agent?.status() !== 'idle') await Promise.race([agent.whenIdle().catch(() => undefined), sleep(waitMs)])
    const request = requests.get(sessionId)
    // Cancelled by a wake (a comment, a rejection): the session is wanted again.
    if (request === undefined) return
    const { issueId, wanted } = request
    requests.delete(sessionId)
    // Re-read before ending: the requirement may have been reopened or rebound
    // while this was waiting.
    const issue = readIssue(issueId)
    if (issue === undefined || !wanted(issue, sessionId)) return
    if (handles.get(sessionId) !== handle) return
    await handle.dispose()
    handles.delete(sessionId)
    trace(`retire ${sessionId} for ${issueId}`)
    onRetire({ sessionId, issueId, at: Date.now() })
  }

  return {
    /** Remember the handle of a session this plugin opened. */
    track(sessionId, handle) {
      if (handle === undefined) return
      handles.set(sessionId, handle)
    },

    /** The session is gone (disposed, or ended elsewhere): stop tracking it. */
    untrack(sessionId) {
      if (sessionId !== undefined) {
        handles.delete(sessionId)
        requests.delete(sessionId)
      }
    },

    /** The handle tracked for a session, if this plugin opened it. */
    handle(sessionId) {
      return handles.get(sessionId)
    },

    /** A wake resumed this session; whatever was pending must not end it. */
    keep(sessionId) {
      requests.delete(sessionId)
    },

    /**
     * Called after a dispatched event was acknowledged: settle means "submitted,
     * accepted or closed", and only then does the bound session end. A reviewer
     * session ends after its own verdict.
     */
    settle(event) {
      const type = event.type
      const issueId = event.payload?.issueId ?? event.subject?.id
      if (typeof issueId !== 'string') return
      // A reviewer session opened for an older submission, or terminated by a
      // verdict, closing or a new submission, is retired. The verdict fold
      // clears reviewRequest, so the event names the superseded reviewer.
      if (type === 'issue.submitted' || type === 'issue.reviewed' || type === 'issue.machine_reviewed' || type === 'issue.closed') {
        const reviewer = event.payload?.previousReviewerSessionId
        if (typeof reviewer === 'string' && reviewer !== '') {
          request(reviewer, issueId, issue => issue?.reviewRequest?.sessionId !== reviewer)
        }
      }
      // Stage handoffs already know which previous session they supersede.
      if (type === 'issue.stage_advanced' || type === 'issue.stage_rejected') {
        const reviewer = readIssue(issueId)?.reviewRequest?.sessionId
        if (typeof reviewer === 'string' && reviewer === event.payload?.bySessionId) {
          request(reviewer, issueId, issue => issue?.reviewRequest?.sessionId !== reviewer)
        }
      }
      // A newer PR commit supersedes the old MR reviewer session.
      if (type === 'issue.mr_review_requested') {
        const previous = event.payload?.previousSessionId
        if (typeof previous === 'string' && previous !== '' && previous !== readIssue(issueId)?.mrReview?.sessionId) {
          request(previous, issueId, issue => issue?.mrReview?.sessionId !== previous)
        }
      }
      // The MR reviewer reports its conclusion as a requirement comment; that
      // comment ends the read-only review session it came from.
      if (type === 'issue.commented') {
        const reviewer = readIssue(issueId)?.mrReview?.sessionId
        if (typeof reviewer === 'string' && reviewer === event.payload?.bySessionId) {
          request(reviewer, issueId, issue => issue?.mrReview?.sessionId === reviewer)
        }
      }
      // A stage handoff (stages.js): the next bot gets its own session, the
      // previous stage's session ends once the requirement no longer points at it.
      const previous = event.payload?.previousSessionId
      if (type === 'issue.stage_advanced' && event.payload?.handoff === true && typeof previous === 'string' && previous !== '') request(previous, issueId, handedOff)
      const settles = type === 'issue.submitted' || type === 'issue.closed'
        || (type === 'issue.reviewed' && event.payload?.verdict === 'accept')
      if (!settles) return
      const issue = readIssue(issueId)
      const sessionId = issue?.leadSessionId
      if (typeof sessionId === 'string' && sessionId !== '' && SETTLED.has(issue.state)) {
        request(sessionId, issueId, leadSettled)
      }
      // Accepted or closed ends any MR reviewer session still attached.
      const mrReviewer = issue?.mrReview?.sessionId
      if (typeof mrReviewer === 'string' && mrReviewer !== '' && mrReviewer !== sessionId
        && (issue.state === 'accepted' || issue.state === 'closed')) {
        request(mrReviewer, issueId, current => current?.state === 'accepted' || current?.state === 'closed')
      }
    },

    /** Sessions currently tracked; diagnostics and tests only. */
    tracked() {
      return [...handles.keys()]
    },
  }

  /** Queue one retirement; `wanted` re-checks the requirement after the turn drains. */
  function request(sessionId, issueId, wanted) {
    if (!handles.has(sessionId) || requests.has(sessionId)) return
    requests.set(sessionId, { issueId, wanted })
    retire(sessionId).catch(error => {
      requests.delete(sessionId)
      onError({ sessionId, issueId, error })
      trace(`retire:failed ${sessionId} ${error?.message ?? error}`)
    })
  }
}
