import assert from 'node:assert/strict'
import { wakeMessageText } from '../../src/index.js'
import { WORKBENCH_DOMAIN } from '../../src/storage/store.js'
import { test, boot, callTool, MAIN, createdIds, memoryStorageDomain, fakeAgent } from '../helpers/plugin-fixture.js'

test('a wake session is composed from the standard preset, not from nothing', async () => {
  const seen = []
  const { api } = await boot({
    config: { agentLoadDefault: 1 },
    createHook: options => { seen.push(options.meta?.agentPreset) },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:preset-1',
    subject: { kind: 'issue', id: 'preset-1' },
    payload: { issueId: 'preset-1', title: 'preset probe', body: '', by: 'human' },
  })
  await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: 'issue:preset-1',
    subject: { kind: 'issue', id: 'preset-1' },
    payload: { issueId: 'preset-1', assignee: 'steward', by: 'human' },
  })
  await api.pumpNow()
  assert.deepEqual(seen, ['standard'])
})

test('a wake never waits for the turn it started, so a tool inside that turn cannot deadlock the pump', async () => {
  const { api } = await boot({
    neverIdle: true,
    config: { agentLoadDefault: 1 },
    createHook: options => { createdIds.push(options.sessionId) },
  })
  const started = Date.now()
  await api.emit({
    source: 'workbench',
    type: 'issue.created',
    partition: 'issue:deadlock-1',
    subject: { kind: 'issue', id: 'deadlock-1' },
    payload: { issueId: 'deadlock-1', title: 'deadlock probe', body: '', by: 'human' },
  })
  const assigned = await api.emit({
    source: 'workbench',
    type: 'issue.assigned',
    partition: 'issue:deadlock-1',
    subject: { kind: 'issue', id: 'deadlock-1' },
    payload: { issueId: 'deadlock-1', assignee: 'steward', by: 'human' },
  })
  assert.ok(assigned.event.id !== undefined)
  // The wake's whenIdle never resolves; the bounded wait must still finish.
  await api.pumpNow()
  const issue = api.getIssue('deadlock-1')
  assert.equal(issue.state, 'in_progress')
  assert.ok(Date.now() - started < 15_000, 'pump must not wait for the running turn')
})


test('the plugin boots, opens its domain, and registers nineteen tools', async () => {
  const { tools } = await boot()
  assert.deepEqual([...tools.keys()].sort(), [
    'baton_bot_bind', 'baton_bot_list', 'baton_bot_save',
    'baton_bus_emit', 'baton_bus_tail',
    'baton_issue_assign', 'baton_issue_block', 'baton_issue_comment', 'baton_issue_create',
    'baton_issue_get', 'baton_issue_link', 'baton_issue_list', 'baton_issue_review', 'baton_issue_submit',
    'baton_issue_unblock', 'baton_progress_update', 'baton_stage_advance',
    'baton_task_complete', 'baton_task_dispatch',
  ])
})

test('a role saves its tool policy, binds a session, and restricts that session only', async () => {
  const main = fakeAgent(MAIN)
  let seen
  const other = fakeAgent('session-other', filter => { seen = filter; return () => {} })
  const { tools } = await boot({ agents: new Map([[MAIN, main], ['session-other', other]]) })
  const saved = await callTool(tools, 'baton_bot_save', { id: 'dev', name: '开发智能体', avatar: '🛠', prompt: 'You ship code.', allow: ['bash', 'edit'] }, main)
  assert.deepEqual(saved.allow, ['bash', 'edit'])
  assert.equal(saved.avatar, '🛠')

  const bound = await callTool(tools, 'baton_bot_bind', { sessionId: 'session-other', botId: 'dev' }, main)
  assert.equal(bound.botId, 'dev')
  assert.deepEqual(seen, { allow: ['bash', 'edit'] })

  const listed = await callTool(tools, 'baton_bot_list', {}, main)
  assert.equal(listed.bots.find(role => role.id === 'dev').avatar, '🛠')
})

test('a fresh store ships a usable roster so assignment is never empty', async () => {
  const main = fakeAgent(MAIN)
  const { tools } = await boot({ agents: new Map([[MAIN, main]]) })
  const listed = await callTool(tools, 'baton_bot_list', {}, main)
  // Steward stays first: the automatic assigner claims the first bot, and that
  // must keep being the dispatcher rather than the reviewer.
  assert.deepEqual(listed.bots.map(role => role.id), ['steward', 'pm', 'architect', 'developer', 'tester', 'verifier'])
  assert.equal(listed.bots[0].name, '大总管')
  assert.equal(listed.bots[0].avatar, '🧭')
  assert.equal(listed.bots[5].name, '审查员')
  assert.equal(listed.bots[5].avatar, '🔍')
  assert.equal(listed.bots[5].load, 2)
  assert.match(listed.bots[5].prompt, /独立核对需求与验收标准/)
  // Every seed's prompt first line is its roster summary (non-empty).
  assert.ok(listed.bots.every(role => role.summary !== '' && role.prompt.startsWith(role.summary)))
  assert.ok(listed.bots.every(role => role.allow.length === 0 && role.deny.length === 0))
})

test('the seeded steward carries a dispatcher-sized budget and the queue honours it', async () => {
  const main = fakeAgent(MAIN)
  const { tools } = await boot({ agents: new Map([[MAIN, main]]) })
  const listed = await callTool(tools, 'baton_bot_list', {}, main)
  const steward = listed.bots.find(role => role.id === 'steward')
  assert.equal(steward.load, 3)
  const saved = await callTool(tools, 'baton_bot_save', { id: 'steward', name: '大总管', prompt: 'x', load: 5 }, main)
  assert.equal(saved.load, 5)
  const after = await callTool(tools, 'baton_bot_list', {}, main)
  assert.equal(after.bots.find(role => role.id === 'steward').load, 5)
})

test('an avatar is trimmed and never rejects a role save', async () => {
  const main = fakeAgent(MAIN)
  const { tools } = await boot({ agents: new Map([[MAIN, main]]) })
  const saved = await callTool(tools, 'baton_bot_save', { id: 'dev', avatar: '  🛠 \n', prompt: 'x' }, main)
  assert.equal(saved.avatar, '🛠')
  // A cleared avatar is a legitimate value: the panel then falls back to the name.
  const cleared = await callTool(tools, 'baton_bot_save', { id: 'dev', avatar: '', prompt: 'x' }, main)
  assert.equal(cleared.avatar, '')
})

test('a role rejects allow and deny in the same declaration', async () => {
  const main = fakeAgent(MAIN)
  const { tools } = await boot({ agents: new Map([[MAIN, main]]) })
  await assert.rejects(
    () => callTool(tools, 'baton_bot_save', { id: 'mixed', allow: ['bash'], deny: ['edit'] }, main),
    /either allow or deny/,
  )
})

test('creating an issue writes one event and one projection, and wakes nobody', async () => {
  const agent = fakeAgent(MAIN)
  const { tools, api } = await boot({ agents: new Map([[MAIN, agent]]) })
  const result = await callTool(tools, 'baton_issue_create', { title: 'Ship it', body: 'detail', labels: ['v1'] }, agent)
  assert.match(result.issueId, /^issue-/)
  assert.equal(result.state, 'pool')
  const issue = api.getIssue(result.issueId)
  assert.equal(issue.title, 'Ship it')
  assert.deepEqual(issue.labels, ['v1'])
  assert.equal(issue.mainSessionId, MAIN)
  assert.deepEqual(agent.received, [], 'a comment written by the issue session must not wake itself')
  const decisions = api.listDecisions({ includeSuppressed: true })
  assert.equal(decisions[0].suppressed, 'self_trigger')
})

test('a comment from another session wakes the issue follower session once', async () => {
  const main = fakeAgent(MAIN)
  const other = fakeAgent('session-other')
  const { tools, api } = await boot({ agents: new Map([[MAIN, main], ['session-other', other]]) })
  const created = await callTool(tools, 'baton_issue_create', { title: 'T' }, main)
  await callTool(tools, 'baton_issue_comment', { issueId: created.issueId, body: 'ping' }, other)
  assert.equal(main.received.length, 1, 'exactly one wake message')
  assert.match(main.received[0].content[0].text, /^\[wb:e\d{12}\] issue\.commented/)
  assert.match(main.received[0].content[0].text, /唤醒原因：issue follower session/)
  assert.equal(other.received.length, 0, 'the producer is never woken by its own write')
  assert.equal(api.getIssue(created.issueId).comments.length, 1)
})

test('a review written by the owning session does not wake itself', async () => {
  const main = fakeAgent(MAIN)
  const { tools, api } = await boot({ agents: new Map([[MAIN, main]]) })
  const created = await callTool(tools, 'baton_issue_create', { title: 'T' }, main)
  await callTool(tools, 'baton_issue_comment', { issueId: created.issueId, body: 'working', state: 'in_progress' }, main)
  const before = main.received.length
  // A rejection with a note emits only the review event; it is written for the
  // caller, so it must carry `bySessionId` or the tool wakes the session it
  // just ran in.
  await callTool(tools, 'baton_issue_review', { issueId: created.issueId, verdict: 'reject', body: 'needs work' }, main)
  assert.equal(main.received.length, before, 'a review written by the issue session must not wake itself')
  const rows = api.listEvents({ limit: 100 }).items
  const reviewed = rows.find(row => row.type === 'issue.reviewed')
  assert.equal(reviewed.payload.bySessionId, MAIN)
  assert.equal(reviewed.decision.suppressed, 'self_trigger')
  assert.equal(api.getIssue(created.issueId).comments.length, 1, 'the note does not add a comment event')
  assert.equal(api.getIssue(created.issueId).state, 'in_progress')
})

test('a review from another session still wakes the owning session', async () => {
  const main = fakeAgent(MAIN)
  const other = fakeAgent('session-other')
  const { tools } = await boot({ agents: new Map([[MAIN, main], ['session-other', other]]) })
  const created = await callTool(tools, 'baton_issue_create', { title: 'T' }, main)
  await callTool(tools, 'baton_issue_comment', { issueId: created.issueId, body: 'working', state: 'in_progress' }, main)
  const before = main.received.length
  await callTool(tools, 'baton_issue_review', { issueId: created.issueId, verdict: 'reject', body: 'needs work' }, other)
  assert.ok(main.received.length > before, 'the follower session must learn about the rejection')
  assert.equal(other.received.length, 0, 'the reviewer is never woken by its own write')
})

test('an external event routed by a rule wakes the named session', async () => {
  const target = fakeAgent('session-target')
  const { api } = await boot({
    agents: new Map([['session-target', target]]),
    config: { rulesSeed: [{ id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }] },
  })
  const first = await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { action: 'opened' } })
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  assert.match(target.received[0].content[0].text, new RegExp(first.event.id))
})

test('the documented rules config spelling routes and wakes', async () => {
  const target = fakeAgent('session-target')
  const { api } = await boot({
    agents: new Map([['session-target', target]]),
    config: {
      rules: [{
        id: 'docs-rule',
        when: { source: 'github', type: 'external.received', partition: 'repo:*' },
        wake: { mode: 'reuse', sessionId: 'session-target' },
      }],
    },
  })
  await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { action: 'opened' } })
  await api.pumpNow()
  assert.equal(target.received.length, 1)
  assert.equal(api.listDecisions({ includeSuppressed: true }).find(row => row.type === 'external.received')?.level, 'L3')
})

test('a redelivered webhook is a no-op: same body, one wake', async () => {
  const target = fakeAgent('session-target')
  const { api } = await boot({
    agents: new Map([['session-target', target]]),
    config: { rulesSeed: [{ id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }] },
  })
  const payload = { action: 'opened', n: 1 }
  const first = await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload })
  const second = await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload })
  await api.pumpNow()
  assert.equal(second.duplicate, true)
  assert.equal(first.event.id, second.event.id)
  assert.equal(target.received.length, 1)
})

test('replaying an event after a crash does not deliver the wake twice', async () => {
  const target = fakeAgent('session-target')
  const storage = memoryStorageDomain()
  const config = { rulesSeed: [{ id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }] }
  const first = await boot({ agents: new Map([['session-target', target]]), storage, config })
  await first.api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { k: 1 } })
  await first.api.pumpNow()
  assert.equal(target.received.length, 1)

  // Simulate a crash that lost the cursor but kept the delivered mark.
  const tables = storage.backing.get(WORKBENCH_DOMAIN.name)
  const cursors = tables.get('cursors')
  cursors.rows.clear()
  const decisionsTable = tables.get('decisions')
  decisionsTable.rows.clear()

  await first.dispose()
  const second = await boot({ agents: new Map([['session-target', target]]), storage, config })
  await second.api.pumpNow()
  assert.equal(target.received.length, 1, 'the delivered mark, not the cursor, decides')
  assert.match(second.api.runtime.status.lastSkip ?? '', /already delivered/)
})

test('a task dispatched to a fresh session creates it and delivers the prompt', async () => {
  const main = fakeAgent(MAIN)
  const created = []
  const { tools } = await boot({
    agents: new Map([[MAIN, main]]),
    createHook: options => created.push(options),
  })
  const result = await callTool(tools, 'baton_task_dispatch', { prompt: 'review the diff', mode: 'fresh', preset: 'standard' }, main)
  assert.equal(result.mode, 'fresh')
  assert.equal(created.length, 1)
  assert.equal(created[0].meta.agentPreset, 'standard')
  assert.equal(created[0].sessionId, result.sessionId)
  assert.ok(result.sessionId.startsWith('session-wb-'))
})

test('task completion returns to the dispatcher and moves the task to done', async () => {
  const main = fakeAgent(MAIN)
  const { tools, api } = await boot({ agents: new Map([[MAIN, main]]) })
  const dispatched = await callTool(tools, 'baton_task_dispatch', { prompt: 'do it' }, main)
  assert.equal(api.getTask(dispatched.taskId).state, 'queued')
  const completed = await callTool(tools, 'baton_task_complete', { taskId: dispatched.taskId, summary: 'finished' }, main)
  assert.equal(completed.state, 'done')
  assert.equal(api.getTask(dispatched.taskId).summary, 'finished')
})

test('the depth cap stops a wake cascade', async () => {
  const target = fakeAgent('session-target')
  const { api } = await boot({
    agents: new Map([['session-target', target]]),
    config: {
      maxDepth: 1,
      rulesSeed: [{ id: 'all', when: { source: 'cascade' }, then: { mode: 'reuse', sessionId: 'session-target' } }],
    },
  })
  const root = await api.emit({ source: 'cascade', type: 'external.received', partition: 'p', payload: { n: 0 } })
  const child = await api.emit({ source: 'cascade', type: 'external.received', partition: 'p', payload: { n: 1 }, causationId: root.event.id })
  await api.pumpNow()
  assert.equal(target.received.length, 2)
  const grandchild = await api.emit({ source: 'cascade', type: 'external.received', partition: 'p', payload: { n: 2 }, causationId: child.event.id })
  assert.equal(grandchild.event.depth, 2)
  assert.equal(grandchild.suppressed, 'depth')
  await api.pumpNow()
  assert.equal(target.received.length, 2, 'depth-2 events are stored but wake nobody')
})

test('the per-issue wake budget stops further wakes', async () => {
  const main = fakeAgent(MAIN)
  const other = fakeAgent('session-other')
  const { tools, api } = await boot({
    agents: new Map([[MAIN, main], ['session-other', other]]),
    config: { perIssueWakeBudget: 2 },
  })
  const created = await callTool(tools, 'baton_issue_create', { title: 'busy issue' }, main)
  for (let index = 0; index < 4; index += 1) {
    await callTool(tools, 'baton_issue_comment', { issueId: created.issueId, body: `c${index}` }, other)
  }
  assert.equal(main.received.length, 2, 'two wakes, then the budget suppresses')
  const suppressed = api.listDecisions({ includeSuppressed: true }).filter(row => row.suppressed === 'budget')
  assert.equal(suppressed.length, 2)
})

test('quiet hours suppress a wake without losing the event', async () => {
  const target = fakeAgent('session-target')
  const now = Date.now()
  const hour = new Date(now).getHours()
  const next = (hour + 1) % 24
  const pad = value => String(value).padStart(2, '0')
  const { api } = await boot({
    agents: new Map([['session-target', target]]),
    config: {
      quietHours: [`${pad(hour)}:00-${pad(next)}:00`],
      rulesSeed: [{ id: 'gh', when: { source: 'github' }, then: { mode: 'reuse', sessionId: 'session-target' } }],
    },
  })
  const event = await api.emit({ source: 'github', type: 'external.received', partition: 'p', payload: { k: 1 } })
  await api.pumpNow()
  assert.equal(target.received.length, 0)
  assert.ok(api.listDecisions({ includeSuppressed: true }).some(row => row.decision?.suppressed === 'quiet_hours' || row.suppressed === 'quiet_hours'))
  assert.ok(api.deadLetters().length === 0, 'a suppressed wake is not an error')
  assert.equal(event.duplicate, false)
})

test('the wake message names its event and its reason', () => {
  const text = wakeMessageText(
    { id: 'e000000000004', type: 'issue.commented', source: 'tool', partition: 'issue:issue-1', payload: { summary: 'needs review' }, subject: { kind: 'issue', id: 'issue-1' } },
    { level: 'L2', mode: 'reuse', sessionId: 's', reason: 'issue follower session' },
  )
  assert.match(text, /\[wb:e000000000004\]/)
  assert.match(text, /needs review/)
  assert.match(text, /issue\/issue-1/)
})

test('a start wake tells the follower how to submit evidence for the criteria', () => {
  const text = wakeMessageText(
    { id: 'e000000000005', type: 'issue.started', source: 'workbench', partition: 'issue:issue-1', payload: { issueId: 'issue-1' }, subject: { kind: 'issue', id: 'issue-1' } },
    { level: 'L1', mode: 'reuse', sessionId: 's', reason: 'issue owner session' },
  )
  assert.match(text, /baton_issue_submit/)
  assert.match(text, /evidence/)
  assert.match(text, /缺证据会被拒绝/)
})

test('an invalid event is refused and leaves no trace', async () => {
  const { api } = await boot()
  await assert.rejects(
    () => api.emit({ source: 'github', type: 'external.received', partition: 'p', depth: 1 }),
    /depth is owned by the bus/,
  )
  assert.equal(api.runtime.bus.cursorOf('projection'), 0)
})
