/**
 * `baton_issue_link`: the agent records the pull request it opened for a
 * requirement. CI results for that PR's branch or head commit then link to the
 * requirement even when the branch is not `baton/<issueId>` (docs/guides/CI-LINK.md).
 *
 * Split out of tools.js to keep that file under the size limit; the shape is
 * the same hand-built `ToolDefinition`.
 *
 * @module dsh-baton-loop/tools-ci
 */

const ANY_OBJECT = Object.freeze({ type: 'object', additionalProperties: true })

/** Render one validated value as the single model-facing text block. */
function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

/**
 * The link tool definition.
 * @param api - the plugin api (needs `linkIssue`).
 * @param actorOf - `(exec) => { sessionId }` of the calling agent.
 */
export function linkTool(api, actorOf) {
  return {
    name: 'baton_issue_link',
    description: 'Link a pull request to a requirement after you open it, so CI results and the merge of that PR are '
      + 'tracked on the requirement (links.prs, ci). Bookkeeping only: wakes nobody, never changes the state. '
      + 'Branches named baton/<issueId> are linked automatically; call this for any other branch.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        kind: { type: 'string', enum: ['pr'], description: 'What is linked; only "pr" for now.' },
        url: { type: 'string', description: 'Pull/merge request URL.' },
        branch: { type: 'string', description: 'Source branch of the PR; CI results for it link to this requirement.' },
        number: { type: 'integer', description: 'Optional PR number.' },
        state: { type: 'string', enum: ['open', 'merged', 'closed'], description: 'Optional PR state; defaults to open.' },
      },
      required: ['issueId', 'kind', 'url'],
    },
    output: { schema: ANY_OBJECT, render },
    async execute(args, exec) {
      const issueId = args.issueId
      if (typeof issueId !== 'string' || issueId.trim() === '') throw new Error('issueId must be a non-empty string')
      if (typeof args.url !== 'string' || args.url.trim() === '') throw new Error('url must be a non-empty string')
      const actor = actorOf(exec)
      return api.linkIssue({
        issueId,
        kind: args.kind,
        url: args.url.trim(),
        branch: typeof args.branch === 'string' && args.branch.trim() !== '' ? args.branch.trim() : undefined,
        number: args.number,
        state: args.state,
        bySessionId: actor.bySessionId,
      })
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: 'Link PR', kind: 'write', rawInput: args.url }),
  }
}
