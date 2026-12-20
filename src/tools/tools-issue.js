/**
 * `baton_issue_get`: read one requirement back with everything a resuming or
 * fresh session needs to take over — worktree, lead session, workspace,
 * project stage definitions, progress and a cursor-paginated comment stream.
 *
 * Split out of tools.js to keep that file under the size limit; same hand-built
 * `ToolDefinition` shape, no host import.
 *
 * @module dsh-baton-loop/tools-issue
 */

import { readProgress } from '../domain/progress.js'
import { stageDefsView, stageView } from './tools-stages.js'

const ANY_OBJECT = Object.freeze({ type: 'object', additionalProperties: true })

/** Render one validated value as the single model-facing text block. */
function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/** A comment cursor argument: absent, or a non-empty comment id. */
function cursorOf(args, field) {
  const value = args[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`)
  return value
}

/**
 * Slice the comment stream. Without a cursor this keeps the historical
 * behaviour: the trailing `limit` comments, oldest first. `beforeCommentId`
 * walks toward the start of the thread and `afterCommentId` toward the end;
 * both exclude the cursor comment itself.
 * @returns the page plus direction flags.
 */
function commentPage(all, { limit, beforeCommentId, afterCommentId, issueId }) {
  const total = all.length
  if (beforeCommentId !== undefined && afterCommentId !== undefined) {
    throw new Error('pass at most one of beforeCommentId and afterCommentId')
  }
  const indexOf = (id, field) => {
    const at = all.findIndex(comment => comment?.id === id)
    if (at === -1) throw new Error(`comment cursor not found: ${field}=${id} (issue ${issueId})`)
    return at
  }
  let start
  let end
  if (beforeCommentId !== undefined) {
    end = indexOf(beforeCommentId, 'beforeCommentId')
    start = Math.max(0, end - limit)
  } else if (afterCommentId !== undefined) {
    start = indexOf(afterCommentId, 'afterCommentId') + 1
    end = Math.min(total, start + limit)
  } else {
    start = Math.max(0, total - limit)
    end = total
  }
  const comments = all.slice(start, end)
  const hasOlderComments = start > 0
  const hasNewerComments = end < total
  const more = beforeCommentId !== undefined || afterCommentId === undefined
    ? hasOlderComments
    : hasNewerComments
  return { comments, hasMoreComments: more, hasOlderComments, hasNewerComments }
}

/** The issue read tool. */
export function issueGetTool(api) {
  return {
    name: 'baton_issue_get',
    description: 'Read one workbench issue: metadata, state, acceptance criteria and their evidence, the progress record '
      + '(tried / blocker / next, see baton_progress_update), worktree, lead session, workspace and project stage definitions. '
      + 'Returns a page of comments oldest first: with no cursor, the trailing `commentLimit` comments (default 20). '
      + 'Page to older comments with `beforeCommentId` (the last comment id to look before) and to newer ones with '
      + '`afterCommentId` (the last comment id to look after); both exclude the cursor comment. '
      + '`commentCount` is the total, `hasMoreComments` says whether more remain in the direction you are paging, '
      + 'and `hasOlderComments` / `hasNewerComments` describe both sides of the returned page.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Issue id.' },
        commentLimit: { type: 'integer', description: 'Page size for comments (default 20). Without a cursor: the trailing N comments; with a cursor: at most N comments in that direction.' },
        beforeCommentId: { type: 'string', description: 'Return up to commentLimit comments immediately older than this comment id (walk toward the start of the thread).' },
        afterCommentId: { type: 'string', description: 'Return up to commentLimit comments immediately newer than this comment id (walk toward the end of the thread).' },
      },
      required: ['issueId'],
    },
    output: { schema: ANY_OBJECT, render },
    async execute(args) {
      const issueId = args.issueId
      if (typeof issueId !== 'string' || issueId.trim() === '') throw new Error('issueId must be a non-empty string')
      const issue = api.getIssue(issueId)
      if (issue === undefined) throw new Error(`no such issue: ${issueId}`)
      const limit = Number.isInteger(args.commentLimit) && args.commentLimit > 0 ? args.commentLimit : 20
      const beforeCommentId = cursorOf(args, 'beforeCommentId')
      const afterCommentId = cursorOf(args, 'afterCommentId')
      const page = commentPage(issue.comments ?? [], { limit, beforeCommentId, afterCommentId, issueId })
      return {
        issue: {
          id: issue.id,
          title: issue.title,
          body: issue.body,
          state: issue.state,
          labels: issue.labels,
          assignee: issue.assignee,
          mainSessionId: issue.mainSessionId,
          leadSessionId: issue.leadSessionId ?? null,
          workspaceId: issue.workspaceId ?? null,
          workspaceTitle: issue.workspaceTitle ?? null,
          workspacePath: issue.workspacePath ?? null,
          useWorktree: typeof issue.useWorktree === 'boolean' ? issue.useWorktree : null,
          worktree: issue.worktree == null ? null : { ...issue.worktree },
          criteria: issue.criteria ?? [],
          evidence: issue.evidence ?? [],
          submittedBy: issue.submittedBy ?? null,
          acceptedNote: issue.acceptedNote ?? null,
          progress: readProgress(issue),
          ...stageView(issue),
          ...(typeof issue.stage === 'string' ? { stageDefs: stageDefsView(issue.workspacePath) } : {}),
          tasks: issue.tasks,
          createdAt: issue.createdAt,
          updatedAt: issue.updatedAt,
        },
        comments: page.comments,
        commentCount: (issue.comments ?? []).length,
        hasMoreComments: page.hasMoreComments,
        hasOlderComments: page.hasOlderComments,
        hasNewerComments: page.hasNewerComments,
      }
    },
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: 'Read issue', kind: 'read' }),
  }
}
