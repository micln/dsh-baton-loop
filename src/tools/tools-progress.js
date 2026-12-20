/**
 * `baton_progress_update`: the agent's write into a requirement's progress record
 * (tried / blocker / next / notes). Reading goes through `baton_issue_get`, which
 * returns the record as `issue.progress`.
 *
 * Split out of tools.js to keep that file under the size limit; the shape is
 * the same hand-built `ToolDefinition`.
 *
 * @module dsh-workbench/tools-progress
 */

import { PROGRESS_FIELD_LIMIT, PROGRESS_NOTES_LIMIT } from '../domain/progress.js'

const ANY_OBJECT = Object.freeze({ type: 'object', additionalProperties: true })

/** Render one validated value as the single model-facing text block. */
function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/**
 * The progress tool definition.
 * @param api - the plugin api (needs `updateProgress`).
 * @param actorOf - `(exec) => { sessionId }` of the calling agent.
 */
export function progressTool(api, actorOf) {
  const field = (what, limit) => ({ type: 'string', description: `${what} Longer than ${limit} characters is truncated; an empty string clears it; omit to keep it.` })
  return {
    name: 'baton_progress_update',
    description: 'Record the progress of a requirement you work on: what you tried, where you are stuck, what comes next. '
      + 'Call it at key points (after an attempt, when blocked, before ending a turn). It is bookkeeping only: it wakes nobody '
      + 'and never changes the requirement state. The record is shown to whoever resumes the work (recovery, rejection, unblock) '
      + 'and is returned by baton_issue_get as issue.progress.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        tried: field('What was tried and how it went.', PROGRESS_FIELD_LIMIT),
        blocker: field('What blocks progress right now.', PROGRESS_FIELD_LIMIT),
        next: field('The next concrete step.', PROGRESS_FIELD_LIMIT),
        notes: field('Free-form Markdown notes.', PROGRESS_NOTES_LIMIT),
      },
      required: ['issueId'],
    },
    output: { schema: ANY_OBJECT, render },
    async execute(args, exec) {
      const issueId = args.issueId
      if (typeof issueId !== 'string' || issueId.trim() === '') throw new Error('issueId must be a non-empty string')
      const actor = actorOf(exec)
      return api.updateProgress({
        issueId,
        fields: { tried: args.tried, blocker: args.blocker, next: args.next, notes: args.notes },
        bySessionId: actor.bySessionId,
      })
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: 'Update progress', kind: 'write', rawInput: args.issueId }),
  }
}
