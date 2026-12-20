import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Readable } from 'node:stream'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'
import { githubPayload } from '../../src/integrations/ci-link.js'

/**
 * CI / PR linking end to end through the plugin: external.received →
 * issue.linked / issue.ci on the right requirement, the CI gate on submit and
 * accept (off by default, panel override passes), one wake per failing commit,
 * the manual baton_issue_link tool, and a signed GitHub delivery through the real
 * HTTP ingress handler.
 */

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)
const EVIDENCE = [{ criterionId: 'crit-1', command: 'npm test', exitCode: 0 }]

/** Boot and start one requirement: it is in progress with a follower session. */
async function started(config = {}, options = {}) {
  const plugin = await boot({ ...options, config: { cwd: fixture().root, agentLoadDefault: 1, ...config } })
  const issue = await plugin.api.createIssue({ title: 'ship it', body: 'body', criteria: [{ text: 'suite passes', command: 'npm test' }] })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  return { ...plugin, issueId: issue.id, lead: assigned.leadSessionId }
}

let delivery = 0
/** One GitHub webhook as the ingress would store it. */
async function github(api, name, body) {
  delivery += 1
  await api.emit({ source: 'github', type: 'external.received', partition: 'external:github', dedupeKey: `gh-${delivery}`, payload: githubPayload(name, body) })
  await api.pumpNow()
}

const checkRun = (branch, conclusion, { name = 'test', sha = 'sha-1', status = 'completed' } = {}) => ({
  action: 'completed',
  check_run: { name, status, conclusion, html_url: `https://ci.example/${name}/${sha}`, head_sha: sha, check_suite: { head_branch: branch }, pull_requests: [] },
})

const ciWakes = (plugin, lead) => plugin.agents.get(lead)?.received.filter(message => message.content[0].text.includes('issue.ci')) ?? []

test('a pull_request on baton/<issueId> links the PR; synchronize restarts CI; merged is recorded', async () => {
  const { api, issueId } = await started()
  const pr = (action, extra = {}) => ({ action, number: 4, repository: { full_name: 'o/r' }, pull_request: { html_url: 'https://github.com/o/r/pull/4', number: 4, title: 'work', body: '', head: { ref: `baton/${issueId}`, sha: 'h1' }, merged: false, ...extra } })
  await github(api, 'pull_request', pr('opened'))
  let issue = api.getIssue(issueId)
  assert.deepEqual(issue.links.prs.map(item => [item.url, item.number, item.state, item.branch, item.sha]), [['https://github.com/o/r/pull/4', 4, 'open', `baton/${issueId}`, 'h1']])
  assert.equal(issue.ci.sha, 'h1')
  const [linked] = ofType(api, 'issue.linked')
  assert.deepEqual([linked.payload.via, linked.payload.bySessionId, linked.depth], ['branch', 'external:github', 1])
  await github(api, 'pull_request', pr('synchronize', { head: { ref: `baton/${issueId}`, sha: 'h2' } }))
  issue = api.getIssue(issueId)
  assert.equal(issue.links.prs.length, 1, 'same PR, one entry')
  assert.deepEqual([issue.ci.sha, issue.ci.previous], ['h2', ['h1']])
  await github(api, 'pull_request', pr('closed', { merged: true }))
  assert.equal(api.getIssue(issueId).links.prs[0].state, 'merged')
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'linking never moves the state')
})

test('check_run, check_suite, workflow_run and status all fold into ci and roll up per commit', async () => {
  const { api, issueId } = await started()
  const branch = `baton/${issueId}`
  await github(api, 'check_run', checkRun(branch, 'success', { name: 'lint' }))
  assert.equal(api.getIssue(issueId).ci.conclusion, 'success')
  await github(api, 'check_suite', { repository: { html_url: 'https://github.com/o/r' }, check_suite: { status: 'in_progress', head_sha: 'sha-1', head_branch: branch, app: { name: 'GitHub Actions' } } })
  assert.equal(api.getIssue(issueId).ci.conclusion, 'pending')
  await github(api, 'workflow_run', { workflow_run: { name: 'CI', status: 'completed', conclusion: 'success', html_url: 'https://ci/w', head_sha: 'sha-1', head_branch: branch } })
  await github(api, 'check_suite', { repository: { html_url: 'https://github.com/o/r' }, check_suite: { status: 'completed', conclusion: 'success', head_sha: 'sha-1', head_branch: branch, app: { name: 'GitHub Actions' } } })
  assert.equal(api.getIssue(issueId).ci.conclusion, 'success')
  await github(api, 'status', { context: 'jenkins', state: 'failure', target_url: 'https://jenkins/7', sha: 'sha-1', branches: [{ name: branch }] })
  const ci = api.getIssue(issueId).ci
  assert.deepEqual([ci.conclusion, ci.name, ci.url, ci.runs.map(run => run.name).sort()], ['failure', 'jenkins', 'https://jenkins/7', ['CI', 'GitHub Actions', 'jenkins', 'lint']])
})

test('a PR title naming the requirement links it; an unmatched delivery links nothing and leaves a diagnostic', async () => {
  const { api, issueId } = await started()
  await github(api, 'pull_request', { action: 'opened', pull_request: { html_url: 'https://github.com/o/r/pull/9', number: 9, title: `Fix (${issueId})`, head: { ref: 'feat/x', sha: 'x1' } } })
  assert.equal(api.getIssue(issueId).links.prs[0].branch, 'feat/x')
  assert.equal(ofType(api, 'issue.linked')[0].payload.via, 'mention')
  // The PR's branch now links later CI results.
  await github(api, 'check_run', checkRun('feat/x', 'success', { sha: 'x1' }))
  assert.equal(ofType(api, 'issue.ci')[0].payload.via, 'link')
  const before = events(api).length
  await github(api, 'check_run', checkRun('main', 'failure', { sha: 'm1' }))
  assert.equal(events(api).length, before + 1, 'only the external event itself')
  assert.equal(api.runtime.status.lastCiLink.linked, false)
  assert.match(api.runtime.status.lastCiLink.reason, /no branch, link or requirement id/)
})

test('the generic entry: a documented ci payload with issueId lands on that requirement', async () => {
  const { api, issueId } = await started()
  await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: 'codeup-1', payload: { kind: 'ci', issueId, sha: 'c1', conclusion: 'success', name: 'codeup-pipeline', url: 'https://codeup.example/p/1' } })
  await api.emit({ source: 'generic', type: 'external.received', partition: 'external:generic', dedupeKey: 'codeup-2', payload: { kind: 'pr', issueId, url: 'https://codeup.example/mr/2', number: 2, state: 'open', branch: 'feature/a' } })
  await api.pumpNow()
  const issue = api.getIssue(issueId)
  assert.deepEqual([issue.ci.conclusion, issue.ci.name, issue.links.prs[0].url], ['success', 'codeup-pipeline', 'https://codeup.example/mr/2'])
  assert.equal(ofType(api, 'issue.ci')[0].payload.bySessionId, 'external:generic')
})

test('a CI failure wakes the follower once with the check and its link; success never wakes', async () => {
  const plugin = await started()
  const { api, issueId, lead } = plugin
  const branch = `baton/${issueId}`
  await github(api, 'check_run', checkRun(branch, 'success', { name: 'lint' }))
  assert.equal(ciWakes(plugin, lead).length, 0, 'success does not wake')
  await github(api, 'check_run', checkRun(branch, 'failure', { name: 'test' }))
  await github(api, 'check_run', checkRun(branch, 'failure', { name: 'build' }))
  await github(api, 'check_run', checkRun(branch, 'failure', { name: 'test' }))
  const wakes = ciWakes(plugin, lead)
  assert.equal(wakes.length, 1, 'one failing commit, one wake')
  assert.match(wakes[0].content[0].text, /检查「test」未通过/)
  assert.match(wakes[0].content[0].text, /https:\/\/ci\.example\/test\/sha-1/)
  assert.deepEqual(ofType(api, 'issue.ci').map(event => event.payload.alert), [false, true, false, false])
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'CI never moves the state')
  // A new commit that fails again is a new failure.
  await github(api, 'check_run', checkRun(branch, 'failure', { name: 'test', sha: 'sha-2' }))
  assert.equal(ciWakes(plugin, lead).length, 2)
})

test('a failure while awaiting acceptance wakes the follower; on an accepted requirement it does not', async () => {
  const plugin = await started()
  const { api, tools, issueId, lead } = plugin
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'failure', { name: 'test' }))
  assert.equal(ofType(api, 'issue.ci').at(-1).payload.alert, true)
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  const woken = api.runtime.store.entries('decisions').map(([, row]) => row.decision).filter(row => row.type === 'issue.ci')
  assert.deepEqual(woken.map(row => [row.mode, row.sessionId, row.suppressed ?? null]), [['reuse', lead, null]])
  await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'failure', { name: 'test', sha: 'sha-9' }))
  assert.equal(ofType(api, 'issue.ci').at(-1).payload.alert, false, 'accepted work is not reopened by CI')
})

test('requireCiPass off (default): submit and accept behave exactly as before', async () => {
  const { api, tools, issueId, lead } = await started()
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'failure'))
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  const accepted = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(accepted.state, 'accepted')
})

test('requireCiPass: submit and accept need a green CI; a panel override still passes', async () => {
  const { api, tools, issueId, lead } = await started({ requireCiPass: true })
  const submit = () => callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await assert.rejects(submit(), /cannot submit: 未收到 CI 结果/)
  assert.equal(ofType(api, 'issue.submitted').length, 0, 'a refused submit writes nothing')
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'pending', { status: 'in_progress' }))
  await assert.rejects(submit(), /CI 尚未完成/)
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'failure'))
  await assert.rejects(submit(), /CI 未通过（提交 sha-1）：test 失败 https:\/\/ci\.example\/test\/sha-1/)
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'success'))
  await submit()
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  // The CI turns red again after submission: acceptance is held, not the state.
  await github(api, 'check_run', checkRun(`baton/${issueId}`, 'failure', { name: 'e2e' }))
  await assert.rejects(api.reviewIssue({ issueId, verdict: 'accept', by: 'human' }), /cannot accept: CI 未通过.*e2e 失败/)
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')
  const accepted = await api.reviewIssue({ issueId, verdict: 'accept', by: 'human', override: true })
  assert.deepEqual([accepted.state, accepted.acceptanceOverride], ['accepted', true])
})

test('requireCiPass read from the project layer (.baton/settings.json) gates that project', async () => {
  writeFileSync(join(fixture().root, '.baton', 'settings.json'), `${JSON.stringify({ version: 1, settings: { requireCiPass: true } })}\n`)
  const { api, tools, issueId, lead } = await started()
  assert.equal(api.config.requireCiPass, false, 'the global layer stays off')
  assert.deepEqual(api.ciGapsFor(issueId), ['未收到 CI 结果'])
  await assert.rejects(callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead)), /未收到 CI 结果/)
})

test('baton_issue_link records a PR by hand, wakes nobody, and links later CI by its branch', async () => {
  const plugin = await started()
  const { api, tools, issueId, lead } = plugin
  const before = plugin.agents.get(lead).received.length
  const result = await callTool(tools, 'baton_issue_link', { issueId, kind: 'pr', url: 'https://codeup.example/mr/5', branch: 'feature/login' }, fakeAgent(lead))
  assert.deepEqual(result.links.prs.map(pr => [pr.url, pr.branch, pr.state]), [['https://codeup.example/mr/5', 'feature/login', 'open']])
  const [linked] = ofType(api, 'issue.linked')
  assert.deepEqual([linked.source, linked.payload.via, linked.payload.bySessionId], ['tool', 'tool', lead])
  assert.equal(plugin.agents.get(lead).received.length, before, 'a link wakes nobody')
  await github(api, 'check_run', checkRun('feature/login', 'failure'))
  assert.equal(ofType(api, 'issue.ci')[0].payload.issueId, issueId)
  await assert.rejects(callTool(tools, 'baton_issue_link', { issueId, kind: 'pr', url: 'not a url' }, fakeAgent(lead)), /http\(s\) URL/)
  await assert.rejects(callTool(tools, 'baton_issue_link', { issueId, kind: 'issue', url: 'https://x' }, fakeAgent(lead)), /kind must be "pr"/)
  await assert.rejects(callTool(tools, 'baton_issue_link', { issueId: 'issue-missing', kind: 'pr', url: 'https://x' }, fakeAgent(lead)), /no such issue/)
})

test('end to end: a GitHub check_run signed with the real HMAC goes through the ingress handler', async () => {
  const routes = new Map()
  const webServer = { register: route => { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
  const secret = 'ci-link-secret'
  const plugin = await started({ ingress: { github: { secret } } }, { webServer })
  const { api, issueId, lead } = plugin
  const handler = routes.get('/workbench/ingress/github')
  assert.equal(typeof handler, 'function')
  const post = (body, headers) => new Promise(resolve => {
    const request = Object.assign(Readable.from([Buffer.from(body)]), { headers })
    const response = {
      headersSent: false, status: 0,
      writeHead(status) { this.status = status; this.headersSent = true },
      end(text) { resolve({ status: this.status, json: text ? JSON.parse(text) : undefined }) },
    }
    handler(request, response)
  })
  // A real-sized body: the diff-sized fields GitHub sends would overflow the bus unslimmed.
  const body = JSON.stringify({ ...checkRun(`baton/${issueId}`, 'failure'), repository: { full_name: 'o/r', description: 'x'.repeat(20_000) } })
  const sign = text => `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`
  const bad = await post(body, { 'x-github-event': 'check_run', 'x-github-delivery': 'd-0', 'x-hub-signature-256': sign(`${body} `) })
  assert.equal(bad.status, 401)
  const accepted = await post(body, { 'x-github-event': 'check_run', 'x-github-delivery': 'd-1', 'x-hub-signature-256': sign(body) })
  assert.equal(accepted.status, 202)
  await api.pumpNow()
  const [external] = ofType(api, 'external.received')
  assert.equal(external.payload.githubEvent, 'check_run')
  assert.equal(external.payload.repository, 'o/r')
  assert.equal(api.getIssue(issueId).ci.conclusion, 'failure')
  assert.equal(ciWakes(plugin, lead).length, 1)
  const replay = await post(body, { 'x-github-event': 'check_run', 'x-github-delivery': 'd-1', 'x-hub-signature-256': sign(body) })
  assert.equal(replay.json.duplicate, true)
  await api.pumpNow()
  assert.equal(ofType(api, 'issue.ci').length, 1, 'a redelivered webhook links once')
  assert.equal(ciWakes(plugin, lead).length, 1)
})
