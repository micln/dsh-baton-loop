/**
 * `baton_stage_advance` and the last-stage submit check: the agent side of
 * multi-stage requirements (stages.js, docs/guides/STAGES.md).
 *
 * Split out of tools.js like tools-progress.js; same hand-built
 * `ToolDefinition` shape, no host import.
 *
 * @module dsh-baton-loop/tools-stages
 */
import { acceptanceGaps, parseEvidence } from '../domain/issue.js'
import { readProjectStages, stageIndex, STAGE_OUTPUT_LIMIT } from '../domain/stage-model.js'

export { stageView } from '../domain/stage-model.js'

/**
 * The project's stage definitions as the panel shows them (same shape as
 * service.js `stageDefsView`); [] when the project has none or unreadable.
 */
export function stageDefsView(workspacePath) {
  const { stages } = readProjectStages(workspacePath)
  return (stages ?? []).map(stage => ({
    id: stage.id,
    label: stage.label,
    gate: stage.gate,
    bot: stage.bot ?? null,
    reviewer: stage.reviewer ?? null,
    criteria: (stage.criteria ?? []).map(criterion => ({
      id: criterion.id,
      text: criterion.text,
      ...(typeof criterion.command === 'string' && criterion.command !== '' ? { command: criterion.command } : {}),
    })),
    maxRounds: stage.maxRounds ?? null,
    timeoutMs: stage.timeoutMs ?? null,
  }))
}

const ANY_OBJECT = Object.freeze({ type: 'object', additionalProperties: true })

function render(_args, value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

const EVIDENCE_SCHEMA = Object.freeze({
  type: 'array',
  description: 'One entry per criterion of the current stage (ids like "design.1"): command + exitCode for a command criterion, verdict otherwise.',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      criterionId: { type: 'string' },
      command: { type: 'string' },
      exitCode: { type: 'integer' },
      verdict: { type: 'string', enum: ['pass', 'fail'] },
      note: { type: 'string' },
    },
    required: ['criterionId'],
  },
})

/**
 * What `baton_issue_submit` must refuse for a staged requirement: submitting
 * before the last stage, or without evidence for the last stage's criteria.
 * Returns gap strings (empty = submit as usual); a requirement without a stage
 * always returns `[]`, so the old submit path is unchanged.
 */
export function stageSubmitGaps(api, issue, evidence) {
  if (typeof issue?.stage !== 'string') return []
  const stages = api.stagesFor(issue)
  const index = stageIndex(stages, issue.stage)
  if (index === -1) return []
  if (index < stages.length - 1) return [`requirement is in stage "${issue.stage}" (${index + 1}/${stages.length}); finish it with baton_stage_advance, only the last stage submits`]
  return acceptanceGaps(stages[index].criteria ?? [], parseEvidence(evidence))
}

/** The stage advance tool. */
export function stageTool(api, actorOf) {
  return {
    name: 'baton_stage_advance',
    description: 'Finish the current stage of a staged requirement and hand its output to the next stage. '
      + '`output` is the stage deliverable the downstream stages read (design notes, decisions, test plan…). '
      + 'Stage criteria need evidence like baton_issue_submit. Depending on the stage gate the next stage starts now, '
      + 'or a reviewer / a human decides first. The last stage is finished with baton_issue_submit instead.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        issueId: { type: 'string', description: 'Requirement id.' },
        output: { type: 'string', description: `Structured stage output for downstream stages; longer than ${STAGE_OUTPUT_LIMIT} characters is truncated.` },
        summary: { type: 'string', description: 'One line for the reviewer or the human releasing the gate.' },
        evidence: EVIDENCE_SCHEMA,
      },
      required: ['issueId', 'output'],
    },
    output: { schema: ANY_OBJECT, render },
    async execute(args, exec) {
      if (typeof args.issueId !== 'string' || args.issueId.trim() === '') throw new Error('issueId must be a non-empty string')
      const actor = actorOf(exec)
      return api.advanceStage({ issueId: args.issueId, output: args.output, summary: args.summary, evidence: args.evidence, bySessionId: actor.bySessionId })
    },
    isConcurrencySafe: () => true,
    presentCall: args => ({ card: 'generic', title: 'Advance stage', kind: 'write', rawInput: args.issueId }),
  }
}
