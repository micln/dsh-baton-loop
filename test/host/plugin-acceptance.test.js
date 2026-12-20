import assert from 'node:assert/strict'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

/**
 * P0 acceptance contract: criteria are declared up front, the follower proves
 * each one on the way out, and nobody signs off their own work unless a human
 * explicitly overrides the gate from the panel.
 *
 * The gate is only meaningful when the requirement carries criteria: older
 * requirements (and every requirement created before this field existed) keep
 * their evidence-free acceptance path.
 */

const OWNER = 'session-owner'
const REVIEWER = 'session-reviewer'

/** Create one requirement with criteria and start its follower session. */
async function started(options = {}) {
  const plugin = await boot({ createHook: () => {}, config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({
    title: 'ship the change',
    body: 'body',
    criteria: [
      { text: 'the suite passes', command: 'npm test' },
      { text: 'the docs mention it' },
    ],
  })
  assert.deepEqual(issue.criteria.map(item => item.id), ['crit-1', 'crit-2'])
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  return { ...plugin, issue: assigned, ownerSession: assigned.leadSessionId }
}

test('a submission without the required evidence is refused before anything is written', async () => {
  const { api, tools, issue, ownerSession } = await started()
  const agent = fakeAgent(ownerSession)
  await assert.rejects(
    callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, agent),
    /cannot submit: missing evidence for crit-1; missing verdict for crit-2/,
  )
  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'in_progress', 'a refused submit must not move the requirement')
  assert.equal(after.evidence.length, 0, 'a refused submit must not store evidence')
})

test('a delegated session cannot submit: only the requirement lead session may', async () => {
  const { api, tools, issue } = await started()
  const worker = fakeAgent('session-delegate')
  await assert.rejects(
    callTool(tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done from a delegated session' }, worker),
    /only the requirement's lead session can submit/,
  )
  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'in_progress')
  assert.equal(after.submittedBy, null)
  const submitted = api.runtime.store.entries('log')
    .map(([, row]) => row.event)
    .filter(event => event?.type === 'issue.submitted' && event.payload?.issueId === issue.id)
  assert.equal(submitted.length, 0, 'no issue.submitted event was appended')
})

test('a command criterion with a non-zero exit code blocks the submission', async () => {
  const { api, tools, issue, ownerSession } = await started()
  const agent = fakeAgent(ownerSession)
  await assert.rejects(
    callTool(tools, 'baton_issue_submit', {
      issueId: issue.id,
      evidence: [
        { criterionId: 'crit-1', command: 'npm test', exitCode: 1 },
        { criterionId: 'crit-2', verdict: 'pass' },
      ],
    }, agent),
    /criterion crit-1 failed \(exitCode=1\)/,
  )
  assert.equal(api.getIssue(issue.id).state, 'in_progress')
})

test('evidence for a different command is refused and nothing is persisted', async () => {
  const { api, tools, issue, ownerSession } = await started()
  const agent = fakeAgent(ownerSession)
  await assert.rejects(
    callTool(tools, 'baton_issue_submit', {
      issueId: issue.id,
      summary: 'pretending the suite ran',
      evidence: [
        { criterionId: 'crit-1', command: 'true', exitCode: 0 },
        { criterionId: 'crit-2', verdict: 'pass' },
      ],
    }, agent),
    /cannot submit: missing evidence for crit-1/,
  )
  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'in_progress', 'a refused submit must not move the requirement')
  assert.equal(after.evidence.length, 0, 'a refused submit must not store evidence')
  assert.equal(after.submittedBy, null)
  const submitted = api.runtime.store.entries('log')
    .map(([, row]) => row.event)
    .filter(event => event?.type === 'issue.submitted' && event.payload?.issueId === issue.id)
  assert.equal(submitted.length, 0, 'no issue.submitted event was appended')
})

test('one evidence row per criterion lets the follower submit', async () => {
  const { api, tools, issue, ownerSession } = await started()
  const agent = fakeAgent(ownerSession)
  const submitted = await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    summary: 'all checks ran',
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0, digest: 'sha256:abc' },
      { criterionId: 'crit-2', verdict: 'pass', note: 'README section added' },
    ],
  }, agent)
  assert.equal(submitted.state, 'awaiting_acceptance')
  const after = api.getIssue(issue.id)
  assert.equal(after.state, 'awaiting_acceptance')
  assert.equal(after.evidence.length, 2)
  assert.equal(after.evidence[0].digest, 'sha256:abc')
  assert.equal(after.submittedBy, ownerSession)
})

test('the owning session cannot accept its own requirement', async () => {
  const { api, tools, issue, ownerSession } = await started()
  await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', verdict: 'pass' },
    ],
  }, fakeAgent(ownerSession))
  await assert.rejects(
    api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: ownerSession, bySessionId: ownerSession }),
    /owning session cannot accept its own requirement/,
  )
  assert.equal(api.getIssue(issue.id).state, 'awaiting_acceptance', 'a refused verdict leaves no state change')
})

test('a different session accepts and the verdict is marked independent', async () => {
  const { api, tools, issue, ownerSession } = await started()
  await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', verdict: 'pass' },
    ],
  }, fakeAgent(ownerSession))
  const accepted = await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: REVIEWER, bySessionId: REVIEWER })
  assert.equal(accepted.state, 'accepted')
  assert.equal(accepted.acceptedIndependently, true)
  assert.equal(accepted.acceptanceOverride, false)
})

test('a requirement without criteria keeps the old evidence-free acceptance path', async () => {
  const plugin = await boot({ createHook: () => {}, config: { cwd: fixture().root, agentLoadDefault: 1 } })
  const issue = await plugin.api.createIssue({ title: 'legacy shape', body: '' })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  await callTool(plugin.tools, 'baton_issue_submit', { issueId: issue.id, summary: 'done' }, fakeAgent(assigned.leadSessionId))
  const accepted = await plugin.api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' })
  assert.equal(accepted.state, 'accepted')
  assert.equal(accepted.acceptedIndependently, true, 'a human verdict is independent by definition')
})

test('the panel can override a gate that the snapshot cannot satisfy', async () => {
  // Simulate a requirement whose evidence no longer covers its criteria (an
  // older snapshot, or a criteria edit that raced the submission). Only the
  // human-facing path may force the verdict; an agent cannot pass `override`.
  const { api, tools, issue, ownerSession } = await started()
  await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', verdict: 'pass' },
    ],
  }, fakeAgent(ownerSession))
  // A writer that bypasses the command guard (another machine's event, an old
  // client) can still rewrite the criteria after submission. The fold then
  // clears the evidence, so accepting is exactly what the gate is for.
  await api.emit({
    source: 'comment',
    type: 'issue.updated',
    partition: `issue:${issue.id}`,
    subject: { kind: 'issue', id: issue.id },
    payload: { issueId: issue.id, criteria: [{ text: 'a stricter check', command: 'npm run verify' }], bySessionId: 'human' },
  })
  await api.pumpNow({ promote: false })
  await assert.rejects(
    api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human' }),
    /cannot accept: missing evidence for crit-1/,
  )
  const accepted = await api.reviewIssue({ issueId: issue.id, verdict: 'accept', by: 'human', override: true })
  assert.equal(accepted.state, 'accepted')
  assert.equal(accepted.acceptanceOverride, true)
})

test('criteria are frozen while the requirement waits for acceptance', async () => {
  const { api, tools, issue, ownerSession } = await started()
  await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', verdict: 'pass' },
    ],
  }, fakeAgent(ownerSession))
  await assert.rejects(
    api.updateIssue({ issueId: issue.id, title: '', body: 'body', criteria: [{ text: 'weaker' }] }),
    /criteria are frozen while the requirement waits for acceptance/,
  )
})

test('rewriting criteria after a rejection clears the stale evidence', async () => {
  const { api, tools, issue, ownerSession } = await started()
  await callTool(tools, 'baton_issue_submit', {
    issueId: issue.id,
    evidence: [
      { criterionId: 'crit-1', command: 'npm test', exitCode: 0 },
      { criterionId: 'crit-2', verdict: 'pass' },
    ],
  }, fakeAgent(ownerSession))
  await api.reviewIssue({ issueId: issue.id, verdict: 'reject', by: 'human', body: 'add a check' })
  const reopened = api.getIssue(issue.id)
  assert.equal(reopened.state, 'in_progress')
  assert.equal(reopened.evidence.length, 2, 'rejection keeps the evidence for the next round')
  await api.updateIssue({ issueId: issue.id, title: '', body: 'body', criteria: [{ text: 'one stronger check', command: 'npm test' }] })
  const edited = api.getIssue(issue.id)
  assert.equal(edited.evidence.length, 0, 'evidence points at the old wording and cannot be reused')
})
