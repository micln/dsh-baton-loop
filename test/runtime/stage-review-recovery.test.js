import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

/**
 * A reviewer stage gate commits `issue.stage_gate` before the derived
 * `issue.review_requested`: a failed or interrupted second write must be
 * recovered by the pump's stage sweep, exactly once.
 */

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)
const textsOf = agent => (agent?.received ?? []).map(message => message.content[0].text)

const REVIEW_STAGES = [
  { id: 'review', label: '需求评审', gate: 'reviewer', reviewer: 'verifier', criteria: [{ text: 'scope agreed' }] },
  { id: 'dev', label: '技术开发' },
]

function writeStages(stages, root = fixture().root) {
  writeFileSync(join(root, '.baton', 'stages.json'), JSON.stringify({ version: 1, stages }))
}

async function started({ stages, config = {} } = {}) {
  if (stages !== undefined) writeStages(stages)
  const created = []
  const plugin = await boot({ createHook: options => created.push(options), config: { agentLoadDefault: 2, ...config } })
  const issue = await plugin.api.createIssue({ title: 'staged feature', body: 'do the thing' })
  const after = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  return { ...plugin, issueId: issue.id, lead: after.leadSessionId, created }
}

/** Persist a reviewer gate without calling requestReviewer. */
function emitReviewerGate(api, issueId) {
  const issue = api.getIssue(issueId)
  return api.emit({
    source: 'tool',
    type: 'issue.stage_gate',
    partition: `issue:${issueId}`,
    dedupeKey: `stage-gate:${issueId}:${issue.stage}:${issue.stageStartedAt}:1`,
    subject: { kind: 'issue', id: issueId },
    payload: {
      issueId, stage: issue.stage, gate: 'reviewer', next: 'dev', output: 'REVIEW v1',
      evidence: [{ criterionId: 'review.1', verdict: 'pass', note: 'checked' }],
      by: issue.leadSessionId, bySessionId: issue.leadSessionId,
    },
  })
}

/** Project the gate (and flush) while promotions/sweep are suppressed. */
async function commitGateWithoutReview(api, issueId) {
  api.runtime.suppressPromotions += 1
  try {
    await emitReviewerGate(api, issueId)
    await api.pumpNow({ promote: false })
  } finally {
    api.runtime.suppressPromotions -= 1
  }
}

test('a committed reviewer gate with no review request is recovered once by pump', async () => {
  const { api, agents, issueId, lead, created } = await started({ stages: REVIEW_STAGES })
  await commitGateWithoutReview(api, issueId)
  const waiting = api.getIssue(issueId)
  assert.equal(waiting.state, 'awaiting_acceptance')
  assert.equal(waiting.stageGate.gate, 'reviewer')
  assert.equal(waiting.stageGate.stage, 'review')
  assert.equal(waiting.reviewRequest, null)
  assert.equal(ofType(api, 'issue.review_requested').length, 0)
  const leadWakes = textsOf(agents.get(lead)).length

  await api.pumpNow()
  const issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'requested')
  assert.equal(issue.reviewRequest.roleId, 'verifier')
  assert.equal(issue.reviewRequest.submittedEventId, issue.stageGate.eventId)
  const reviewer = issue.reviewRequest.sessionId
  assert.equal(ofType(api, 'issue.review_requested').length, 1)
  assert.equal(ofType(api, 'issue.review_requested')[0].dedupeKey, `stage-review:${issue.stageGate.eventId}`)
  assert.equal(api.roleOf(reviewer), 'verifier')
  assert.equal(agents.has(reviewer), true, 'the recovered reviewer session is live')
  assert.equal(created.length, 2, 'lead + one reviewer')
  assert.equal(textsOf(agents.get(reviewer)).length, 1)
  const wake = textsOf(agents.get(reviewer))[0]
  assert.match(wake, /阶段「需求评审」（review）产出[\s\S]*REVIEW v1/)
  assert.match(wake, /\[review\.1\] scope agreed[\s\S]*verdict=pass/)
  assert.equal(textsOf(agents.get(lead)).length, leadWakes)
  assert.equal(api.runtime.status.lastStageReviewError, undefined)

  await api.pumpNow()
  await api.runtime.stages.sweep()
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.review_requested').length, 1, 'no second review request')
  assert.equal(created.length, 2, 'no second reviewer session')
  assert.equal(textsOf(agents.get(reviewer)).length, 1, 'no second wake')
  assert.equal(api.getIssue(issueId).reviewRequest.sessionId, reviewer)
})

test('the normal baton_stage_advance reviewer gate still creates one review event and one reviewer session', async () => {
  const { api, tools, agents, issueId, lead, created } = await started({ stages: REVIEW_STAGES })
  const result = await callTool(tools, 'baton_stage_advance', {
    issueId, output: 'REVIEW v1', evidence: [{ criterionId: 'review.1', verdict: 'pass' }],
  }, fakeAgent(lead))
  assert.equal(result.gate, 'reviewer')
  await api.pumpNow()
  const issue = api.getIssue(issueId)
  const requests = ofType(api, 'issue.review_requested')
  assert.equal(requests.length, 1)
  const reviewer = issue.reviewRequest.sessionId
  assert.equal(requests[0].payload.sessionId, reviewer)
  assert.equal(requests[0].dedupeKey, `stage-review:${issue.stageGate.eventId}`)
  assert.equal(created.length, 2, 'lead + one reviewer')
  assert.equal(api.roleOf(reviewer), 'verifier')
  assert.equal(textsOf(agents.get(reviewer)).length, 1)
  assert.equal(api.runtime.status.lastStageReviewError, undefined)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.review_requested').length, 1)
  assert.equal(created.length, 2)
  assert.equal(textsOf(agents.get(reviewer)).length, 1)
})

test('a failed review request is recorded and a later pump recovers it', async () => {
  const { api, agents, issueId, lead, created } = await started({ stages: REVIEW_STAGES })
  await commitGateWithoutReview(api, issueId)
  const store = api.runtime.store
  const put = store.put
  let failing = true
  store.put = function (table, key, value) {
    if (failing && table === 'meta' && typeof key === 'string' && key.startsWith('projectWrite-')) {
      throw new Error('simulated transient write failure')
    }
    return put.call(this, table, key, value)
  }
  try {
    await api.pumpNow()
    assert.equal(ofType(api, 'issue.review_requested').length, 0)
    assert.equal(api.getIssue(issueId).reviewRequest, null)
    assert.ok(api.runtime.status.lastStageReviewError.includes(`${issueId}: simulated transient write failure`))
    assert.equal(created.length, 1, 'no reviewer session before the request lands')
    failing = false
    await api.pumpNow()
    const issue = api.getIssue(issueId)
    assert.equal(issue.reviewRequest.status, 'requested')
    const reviewer = issue.reviewRequest.sessionId
    assert.equal(ofType(api, 'issue.review_requested').length, 1)
    assert.equal(created.length, 2)
    assert.equal(api.roleOf(reviewer), 'verifier')
    assert.equal(textsOf(agents.get(reviewer)).length, 1)
    assert.equal(api.runtime.status.lastStageReviewError, undefined)
    assert.equal(textsOf(agents.get(lead)).length, 1, 'the gate does not wake the lead')
  } finally {
    store.put = put
  }
})

test('quiet hours keep a pending reviewer gate from being dispatched by the sweep', async () => {
  const hour = new Date().getHours()
  const pad = value => String(value).padStart(2, '0')
  const { api, issueId } = await started({
    stages: REVIEW_STAGES,
    config: { quietHours: [`${pad(hour)}:00-${pad((hour + 2) % 24)}:00`] },
  })
  await commitGateWithoutReview(api, issueId)
  await api.pumpNow()
  const issue = api.getIssue(issueId)
  assert.equal(issue.state, 'awaiting_acceptance')
  assert.equal(issue.reviewRequest, null)
  assert.equal(ofType(api, 'issue.review_requested').length, 0)
})

test('a review request suppressed by quiet hours is projected once and never re-dispatched by the sweep', async () => {
  const hour = new Date().getHours()
  const pad = value => String(value).padStart(2, '0')
  const { api, tools, agents, issueId, lead, created } = await started({
    stages: REVIEW_STAGES,
    config: { quietHours: [`${pad(hour)}:00-${pad((hour + 2) % 24)}:00`] },
  })
  const result = await callTool(tools, 'baton_stage_advance', {
    issueId, output: 'REVIEW v1', evidence: [{ criterionId: 'review.1', verdict: 'pass' }],
  }, fakeAgent(lead))
  assert.equal(result.gate, 'reviewer')
  await api.pumpNow()
  let issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'requested')
  assert.equal(ofType(api, 'issue.review_requested').length, 1)
  assert.equal(created.length, 1, 'quiet hours held the reviewer wake')
  const wakes = textsOf(agents.get(lead)).length
  await api.pumpNow()
  await api.runtime.stages.sweep()
  await api.pumpNow()
  issue = api.getIssue(issueId)
  assert.equal(issue.reviewRequest.status, 'requested')
  assert.equal(ofType(api, 'issue.review_requested').length, 1, 'the projected request is not re-sent')
  assert.equal(created.length, 1, 'no reviewer session is opened behind quiet hours')
  assert.equal(textsOf(agents.get(lead)).length, wakes)
})
