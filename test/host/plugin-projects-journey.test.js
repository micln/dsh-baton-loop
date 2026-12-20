import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, callTool, MAIN, fixture, fakeAgent } from '../helpers/plugin-fixture.js'

test('an issue lands in the project that owns the creating session cwd', async () => {
  const suite = join(fixture().root, 'suite')
  const plugin = join(suite, 'plugin')
  mkdirSync(plugin, { recursive: true })
  const workspaces = [
    { id: 'ws-suite', path: suite, title: 'suite' },
    { id: 'ws-plugin', path: plugin, title: 'plugin' },
  ]
  const { api, tools, agents } = await boot({ workspaces })
  const agent = fakeAgent('session-a')
  agent.session.header.cwd = plugin
  agents.set('session-a', agent)

  await callTool(tools, 'baton_issue_create', { title: 'nested project issue' }, agent)
  const [issue] = api.listIssues({})
  assert.equal(issue.workspaceId, 'ws-plugin', 'deepest workspace wins over its parent')
  assert.equal(issue.workspaceTitle, 'plugin')
  assert.equal(issue.workspacePath, plugin)
})

test('issues list per project and the project switcher counts them', async () => {
  const a = join(fixture().root, 'a')
  const b = join(fixture().root, 'b')
  mkdirSync(a); mkdirSync(b)
  const workspaces = [
    { id: 'ws-a', path: a, title: 'a' },
    { id: 'ws-b', path: b, title: 'b' },
  ]
  const { api, tools, agents } = await boot({ workspaces })
  const agentA = fakeAgent('session-a')
  agentA.session.header.cwd = a
  agents.set('session-a', agentA)
  const agentB = fakeAgent('session-b')
  agentB.session.header.cwd = b
  agents.set('session-b', agentB)

  await callTool(tools, 'baton_issue_create', { title: 'in a' }, agentA)
  await callTool(tools, 'baton_issue_create', { title: 'in b one' }, agentB)
  await callTool(tools, 'baton_issue_create', { title: 'in b two' }, agentB)

  assert.equal(api.listIssues({}).length, 3)
  assert.deepEqual(api.listIssues({ workspace: 'ws-a' }).map(issue => issue.title), ['in a'])
  assert.equal(api.listIssues({ workspace: 'ws-b' }).length, 2)
  const projects = api.workspaces()
  assert.deepEqual(projects.map(project => [project.id, project.count]), [['ws-b', 2], ['ws-a', 1]])
})

test('an unregistered directory keeps its own project bucket instead of disappearing', async () => {
  const loose = join(fixture().root, 'loose')
  mkdirSync(loose)
  const { api, tools, agents } = await boot({ config: { cwd: loose } })
  const agent = fakeAgent('session-x')
  agent.session.header.cwd = loose
  agents.set('session-x', agent)

  await callTool(tools, 'baton_issue_create', { title: 'loose work' }, agent)
  const [issue] = api.listIssues({})
  assert.equal(issue.workspaceId, null)
  assert.equal(issue.workspacePath, loose)
  assert.deepEqual(api.workspaces().map(project => [project.title, project.path, project.count]), [['loose', loose, 1]])
})

test('an empty workspace registry keeps config.cwd as a project', async () => {
  // A fresh web profile answers `workspaceRegistry.list()` with `[]`, not undefined.
  // That empty list used to win over `config.cwd`, so the instance booted with zero
  // projects and the first ingress died with "unresolved workspace" (real host,
  // 2026-11-22). The registry being empty must not disable the configured directory.
  const loose = join(fixture().root, 'empty-registry')
  mkdirSync(loose, { recursive: true })
  const { api, tools, agents } = await boot({ workspaces: [], config: { cwd: loose } })
  const agent = fakeAgent('session-empty')
  agent.session.header.cwd = loose
  agents.set('session-empty', agent)

  await callTool(tools, 'baton_issue_create', { title: 'first requirement on a fresh profile' }, agent)
  const [issue] = api.listIssues({})
  assert.equal(issue.workspaceId, null, 'no registered workspace owns it')
  assert.equal(issue.workspacePath, loose)
  assert.deepEqual(api.workspaces().map(project => [project.title, project.path, project.count]), [['empty-registry', loose, 1]])
})

test('the journey: pool -> assigned -> ready -> started on a fresh session', async () => {
  const created = []
  const { api, tools, agents } = await boot({ createHook: options => created.push(options.sessionId) })
  const agent = fakeAgent('session-author')
  agents.set('session-author', agent)

  const result = await callTool(tools, 'baton_issue_create', { title: 'journey requirement' }, agent)
  assert.equal(result.state, 'pool', 'a new requirement lands in the pool, not in progress')
  assert.equal(api.getIssue(result.issueId).assignee, null)

  const ready = await api.assignIssue({ issueId: result.issueId, assignee: 'bob', by: 'human' })
  assert.equal(ready.state, 'in_progress', 'with a free slot the requirement starts immediately')
  assert.equal(ready.assignee, 'bob')
  assert.equal(created.length, 1, 'starting means the requirement got its own session')
  assert.equal(ready.leadSessionId, created[0])
  assert.deepEqual(ready.tasks, [], 'the requirement starts without the author having to dispatch anything')
})

test('the journey: a busy agent queues the next requirement in ready', async () => {
  const created = []
  const { api, tools, agents } = await boot({
    createHook: options => created.push(options.sessionId),
    config: { agentLoadDefault: 1 },
  })
  const author = fakeAgent('session-author')
  agents.set('session-author', author)

  const first = await callTool(tools, 'baton_issue_create', { title: 'first' }, author)
  const second = await callTool(tools, 'baton_issue_create', { title: 'second' }, author)
  await api.assignIssue({ issueId: first.issueId, assignee: 'bob', by: 'human' })
  const queued = await api.assignIssue({ issueId: second.issueId, assignee: 'bob', by: 'human' })

  assert.equal(queued.state, 'ready', 'one slot per agent in this config, so the second waits')
  assert.equal(created.length, 1)

  // Finishing the running one frees the slot and the queue promotes the next.
  await api.emit({
    source: 'tool',
    type: 'issue.submitted',
    partition: `issue:${first.issueId}`,
    subject: { kind: 'issue', id: first.issueId },
    payload: { issueId: first.issueId, by: 'bob' },
  })
  await api.pumpNow()
  assert.equal(api.getIssue(first.issueId).state, 'awaiting_acceptance')

  await api.reviewIssue({ issueId: first.issueId, verdict: 'accept', by: 'human' })
  assert.equal(api.getIssue(first.issueId).state, 'accepted')
})

test('the journey: submission waits for a human, rejection reopens the work', async () => {
  const { api, tools, agents } = await boot()
  const author = fakeAgent('session-author')
  agents.set('session-author', author)

  const created = await callTool(tools, 'baton_issue_create', { title: 'needs review' }, author)
  await api.assignIssue({ issueId: created.issueId, assignee: 'bob', by: 'human' })
  const lead = agents.get(api.getIssue(created.issueId).leadSessionId)
  assert.ok(lead, 'the assigned bot has its own lead session')

  const submitted = await callTool(tools, 'baton_issue_submit', { issueId: created.issueId, summary: 'done, please check' }, lead)
  assert.equal(submitted.state, 'awaiting_acceptance')
  assert.equal(api.getIssue(created.issueId).phase, null)

  const rejected = await api.reviewIssue({ issueId: created.issueId, verdict: 'reject', by: 'human' })
  assert.equal(rejected.state, 'in_progress', 'a rejection reopens the requirement instead of closing it')
  assert.equal(rejected.acceptedAt, null)
})

test('the journey: assignments move an unowned requirement out of the pool', async () => {
  const { api, tools, agents } = await boot()
  const author = fakeAgent('session-author')
  agents.set('session-author', author)
  const created = await callTool(tools, 'baton_issue_create', { title: 'assign me' }, author)

  const assigned = await callTool(tools, 'baton_issue_assign', { issueId: created.issueId, assignee: 'carol' }, author)
  assert.equal(assigned.assignee, 'carol')
  assert.notEqual(api.getIssue(created.issueId).state, 'pool')
})

test('an unowned requirement is claimed by the default role and starts running', async () => {
  // The board has to run itself: a requirement nobody owns never becomes ready, so
  // nothing would ever start it. The default role claims it and the queue starts it.
  const { api } = await boot({ createHook: () => {}, config: { autoAssignRole: 'steward', agentLoadDefault: 1 } })
  const created = await api.createIssue({ title: 'autopilot', body: 'do it' })
  await api.pumpNow()
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const issue = api.getIssue(created.id)
    if (issue.state === 'in_progress') break
    await new Promise(resolve => setTimeout(resolve, 5))
    await api.pumpNow()
  }
  const issue = api.getIssue(created.id)
  assert.equal(issue.assignee, 'steward')
  assert.equal(issue.state, 'in_progress')
  assert.ok(typeof issue.leadSessionId === 'string' && issue.leadSessionId !== '')
})

test('a requirement wake reaches the session this plugin just created', async () => {
  // Regression: the wake used to resume its own fresh session, the host refused
  // ("already owned by an active write handle"), the event dead-lettered, and the
  // requirement stayed `in_progress` while nobody was working on it.
  const main = fakeAgent(MAIN)
  const { ctx, tools } = await boot({
    agents: new Map([[MAIN, main]]),
    hideCreated: true,
    config: { agentLoadDefault: 1 },
  })
  await callTool(tools, 'baton_issue_create', { title: 'wake must land', body: '' }, main)
  const listed = await callTool(tools, 'baton_issue_list', {}, main)
  const issue = listed.items[0]

  await callTool(tools, 'baton_issue_assign', { issueId: issue.id, assignee: 'steward' }, main)
  const agents = ctx.agents.list()
  const worked = agents.find(agent => agent.id !== MAIN)
  assert.ok(worked !== undefined, 'a requirement session is created')
  assert.equal(worked.received.length, 1, 'the new session received exactly one wake')
  assert.equal(worked.session.messages.length, 1)
})

test('an ingress assignment starts the requirement and wakes its session', async () => {
  // Regression: the ingress path only schedules a pump (it does not await one),
  // and `startIssue` emits `issue.started` at the tail of that same pump. A
  // single-pass pump left that event unprojected and unwoken until an unrelated
  // event arrived, so the panel showed "待开始" while nothing happened.
  const main = fakeAgent(MAIN)
  const { tools, api } = await boot({ agents: new Map([[MAIN, main]]), hideCreated: true })
  const created = await callTool(tools, 'baton_issue_create', { title: 'start me', body: '' }, main)

  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: `issue:${created.issueId}`,
    subject: { kind: 'issue', id: created.issueId },
    payload: { issueId: created.issueId, assignee: 'steward', by: 'human', bySessionId: 'human' },
  })
  for (let attempt = 0; attempt < 100 && api.getIssue(created.issueId).state !== 'in_progress'; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }

  const issue = api.getIssue(created.issueId)
  assert.equal(issue.state, 'in_progress')
  assert.ok(issue.leadSessionId !== null)
  const worked = api.agents().find(agent => agent.sessionId === issue.leadSessionId)
  assert.ok(worked !== undefined)
  assert.deepEqual(api.deadLetters(), [])
})

test('creating a requirement with an assignee leaves the pool and wakes that agent', async () => {
  const main = fakeAgent(MAIN)
  const { api, tools, ctx } = await boot({ agents: new Map([[MAIN, main]]), hideCreated: true })

  const result = await callTool(tools, 'baton_issue_create', { title: 'owned at creation', assignee: 'steward' }, main)
  const issue = api.getIssue(result.issueId)
  assert.equal(issue.state, 'in_progress', 'the assigned requirement leaves the pool and starts')
  assert.equal(issue.assignee, 'steward')
  assert.ok(typeof issue.leadSessionId === 'string' && issue.leadSessionId !== '')
  const worked = ctx.agents.list().find(agent => agent.id === issue.leadSessionId)
  assert.ok(worked !== undefined, 'the assigned agent session exists')
  assert.equal(worked.received.length, 1, 'the new session received exactly one wake')

  const events = api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
  const types = events.filter(event => event.payload?.issueId === result.issueId).map(event => event.type)
  assert.ok(types.indexOf('issue.created') < types.indexOf('issue.assigned'), 'assigned follows created')
  const assigned = events.find(event => event.type === 'issue.assigned' && event.payload?.issueId === result.issueId)
  assert.equal(assigned.source, 'tool')
  assert.equal(assigned.partition, `issue:${result.issueId}`)
  assert.deepEqual(assigned.subject, { kind: 'issue', id: result.issueId })
  assert.equal(assigned.payload.assignee, 'steward')
  assert.equal(assigned.payload.by, MAIN)
  assert.equal(assigned.payload.bySessionId, MAIN)
  assert.ok(typeof assigned.payload.summary === 'string' && assigned.payload.summary !== '')
})

test('an empty or missing assignee on create keeps the old pool behavior', async () => {
  const main = fakeAgent(MAIN)
  const { api, tools } = await boot({ agents: new Map([[MAIN, main]]), hideCreated: true })
  const blank = await callTool(tools, 'baton_issue_create', { title: 'blank assignee', assignee: '   ' }, main)
  const missing = await callTool(tools, 'baton_issue_create', { title: 'no assignee' }, main)
  assert.equal(api.getIssue(blank.issueId).state, 'pool')
  assert.equal(api.getIssue(blank.issueId).assignee, null, 'a whitespace-only assignee is not kept')
  assert.equal(api.getIssue(missing.issueId).state, 'pool')
  assert.equal(api.getIssue(missing.issueId).assignee, null)
  const assigned = api.runtime.store.entries('log')
    .map(([, row]) => row.event)
    .filter(event => event?.type === 'issue.assigned' && [blank.issueId, missing.issueId].includes(event.payload?.issueId))
  assert.equal(assigned.length, 0, 'no issue.assigned event is written without a real assignee')
})
