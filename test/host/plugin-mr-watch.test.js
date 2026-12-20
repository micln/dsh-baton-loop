import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, boot, fixture, fakeAgent, callTool } from '../helpers/plugin-fixture.js'

/**
 * MR auto-discovery end to end through the plugin: the watcher appends
 * `external.received` only, then the existing ci-link / mr-link producers turn
 * those into `issue.linked`, `issue.mr_review_requested` and `issue.commented`.
 */

const events = api => api.runtime.store.entries('log').map(([, row]) => row.event).filter(Boolean)
const ofType = (api, type) => events(api).filter(event => event.type === type)
const watchEvents = api => events(api).filter(event => event.type === 'external.received' && event.source === 'mr-watch')
const decisionsOf = (api, type) => api.runtime.store.entries('decisions').map(([, row]) => row.decision).filter(row => row?.type === type)
const EVIDENCE = [{ criterionId: 'crit-1', command: 'npm test', exitCode: 0 }]
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

/** Fake CLI: prefix routes to stdout strings/JSON arrays, values or errors. */
function fakeCli(routes) {
  const calls = []
  const exec = async (file, args, options) => {
    calls.push({ file, args: [...args], ...options })
    const key = `${file} ${args.join(' ')}`
    const match = Object.keys(routes).find(prefix => key.startsWith(prefix))
    if (match === undefined) throw Object.assign(new Error(`unexpected CLI call: ${key}`), { stderr: '' })
    let value = routes[match]
    if (typeof value === 'function') value = await value(args, options)
    if (value instanceof Error) throw value
    return { stdout: typeof value === 'string' ? value : JSON.stringify(value ?? []), stderr: '' }
  }
  return { exec, calls }
}

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

async function started(config = {}, options = {}) {
  const plugin = await boot({ ...options, config: { cwd: fixture().root, agentLoadDefault: 1, ...config } })
  const issue = await plugin.api.createIssue({ title: 'ship it', body: 'body', criteria: [{ text: 'suite passes', command: 'npm test' }] })
  const assigned = await plugin.api.assignIssue({ issueId: issue.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  return { ...plugin, issueId: issue.id, lead: assigned.leadSessionId }
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function initRepo(root) {
  git(root, 'init', '-q')
  writeFileSync(join(root, 'README.md'), 'hello\n')
  git(root, 'add', 'README.md')
  git(root, '-c', 'user.name=baton', '-c', 'user.email=baton@example.invalid', 'commit', '-q', '-m', 'init')
}

test('a gh scan links the PR, opens a read-only reviewer; historical comments are baselined and only a new comment wakes the lead; rescans and new shas dedupe', async () => {
  const created = []
  let sha = 'sha-1'
  let comments = [{ id: 101, body: 'please fix the lint', user: { login: 'alice', type: 'User' } }]
  const url = 'https://github.com/o/r/pull/7'
  const cli = fakeCli({
    'gh pr list': args => [{
      number: 7, url, title: 'Add login', headRefName: args[args.indexOf('--head') + 1], headRefOid: sha, state: 'OPEN',
    }],
    'gh api repos/o/r/issues/7/comments': () => comments,
    'gh api ': [],
  })
  const plugin = await started({ mrWatch: 'gh', mrReviewer: 'verifier' }, { cliExec: cli.exec, createHook: options => created.push(options) })
  const { api, issueId, lead } = plugin
  const leadAgent = plugin.agents.get(lead)
  const leadBefore = leadAgent.received.length

  const result = await api.runtime.mrWatch.scan()
  assert.deepEqual(result, { at: result.at, ok: true, provider: 'gh', issues: 1, links: 1, comments: 0, errors: [] })
  assert.equal(watchEvents(api).length, 1, 'only the PR external event exists on first discovery')
  // The watcher only emitted external.received; nothing else exists before the pump.
  assert.equal(ofType(api, 'issue.linked').length, 0)
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 0)
  assert.equal(ofType(api, 'issue.commented').length, 0)
  assert.equal(leadAgent.received.length, leadBefore)

  await api.pumpNow()
  const external = watchEvents(api)
  assert.equal(external.length, 1)
  const prExternal = external.find(event => event.payload?.kind === 'pr')
  assert.equal(prExternal.partition, 'external:mr-watch')
  assert.equal(prExternal.dedupeKey, `mr-watch:pr:gh:${url}:sha-1:open:1`)
  assert.deepEqual(prExternal.payload, {
    kind: 'pr', action: 'synchronize', state: 'open', url, number: 7,
    branch: `baton/${issueId}`, sha: 'sha-1', title: 'Add login', issueId,
  })

  const linked = ofType(api, 'issue.linked')
  assert.equal(linked.length, 1)
  const issue = api.getIssue(issueId)
  assert.equal(issue.links.prs[0].url, url)
  assert.equal(issue.links.prs[0].state, 'open')
  assert.equal(issue.links.prs[0].sha, 'sha-1')
  assert.equal(issue.links.prs[0].branch, `baton/${issueId}`)
  const onDisk = JSON.parse(readFileSync(join(fixture().root, '.baton', 'issues', `${issueId}.json`), 'utf8'))
  assert.equal(onDisk.record.links.prs[0].url, url, 'the requirement detail links snapshot is persisted')

  const requests = ofType(api, 'issue.mr_review_requested')
  assert.equal(requests.length, 1)
  const request = requests[0].payload
  assert.equal(request.roleId, 'verifier')
  assert.equal(request.headSha, 'sha-1')
  assert.equal(request.prUrl, url)
  assert.equal(api.roleOf(request.sessionId), 'verifier')
  assert.equal(created.length, 2, 'the follower plus one fresh reviewer session')
  const reviewerAgent = plugin.agents.get(request.sessionId)
  assert.ok(reviewerAgent !== undefined)
  const prompt = reviewerAgent.received[0].content[0].text
  for (const needle of ['只读审查', 'baton_issue_comment', '不要改代码', '不要改状态', '不要调用 baton_issue_review', '不要提交']) {
    assert.ok(prompt.includes(needle), `reviewer prompt mentions ${needle}`)
  }
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'a review request never moves the state')
  assert.equal(ofType(api, 'issue.commented').length, 0, 'the historical comment is not replayed')
  assert.equal(leadAgent.received.length, leadBefore, 'the historical comment does not wake the lead')

  // A comment added after the baseline is emitted with its kind namespace.
  comments = [...comments, { id: 104, body: 'new review comment', user: { login: 'bob', type: 'User' } }]
  const second = await api.runtime.mrWatch.scan()
  assert.equal(second.links, 0)
  assert.equal(second.comments, 1)
  await api.pumpNow()
  const commented = ofType(api, 'issue.commented')
  assert.equal(commented.length, 1)
  assert.deepEqual(commented[0].payload.comment, { id: 'comment:104', actor: 'bob', body: 'new review comment' })
  assert.ok(api.getIssue(issueId).comments.some(comment => comment.id === 'comment:104'))
  assert.equal(leadAgent.received.length, leadBefore + 1, 'the new MR comment wakes the lead once')
  assert.match(leadAgent.received.at(-1).content[0].text, /new review comment/)
  assert.equal(decisionsOf(api, 'issue.commented').length, 1)
  assert.equal(watchEvents(api).length, 2)

  // Same state/sha and no further comment: nothing new is emitted or woken.
  const third = await api.runtime.mrWatch.scan()
  assert.equal(third.links, 0)
  assert.equal(third.comments, 0)
  await api.pumpNow()
  assert.equal(watchEvents(api).length, 2)
  assert.equal(ofType(api, 'issue.linked').length, 1)
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 1)
  assert.equal(ofType(api, 'issue.commented').length, 1)
  assert.equal(created.length, 2)
  assert.equal(leadAgent.received.length, leadBefore + 1)

  // A new head sha emits a new PR event and a new reviewer; the lead is not woken again.
  sha = 'sha-2'
  const fourth = await api.runtime.mrWatch.scan()
  assert.equal(fourth.links, 1)
  assert.equal(fourth.comments, 0)
  await api.pumpNow()
  const newer = ofType(api, 'issue.mr_review_requested')
  assert.equal(newer.length, 2)
  assert.equal(newer[1].payload.headSha, 'sha-2')
  assert.notEqual(newer[1].payload.sessionId, request.sessionId)
  assert.equal(created.length, 3)
  assert.equal(api.roleOf(newer[1].payload.sessionId), 'verifier')
  assert.equal(api.getIssue(issueId).links.prs[0].sha, 'sha-2')
  assert.equal(ofType(api, 'issue.commented').length, 1)
  assert.equal(leadAgent.received.length, leadBefore + 1, 'a new sha does not wake the follower')
  assert.equal(api.getIssue(issueId).state, 'in_progress')
  await settle()
  assert.equal(plugin.agents.has(request.sessionId), false, 'the superseded reviewer session is retired')
})

test('worktree-mode requirements are polled on their worktree branch and awaiting_acceptance work still gets a reviewer', async () => {
  const root = fixture().root
  initRepo(root)
  writeFileSync(join(root, '.baton', 'settings.json'), `${JSON.stringify({ version: 1, settings: { worktreeMode: 'per-issue' } })}\n`)
  const cli = fakeCli({
    'git remote -v': 'origin\thttps://github.com/o/r.git (fetch)\n',
    'gh pr list': args => {
      const branch = args[args.indexOf('--head') + 1]
      return [{
        number: 9, url: 'https://github.com/o/r/pull/9', title: 'Worktree MR',
        headRefName: branch, headRefOid: 'wt-sha', state: 'OPEN',
      }]
    },
    'gh api ': [],
  })
  const created = []
  const plugin = await started(
    { mrWatch: 'auto', mrReviewer: 'verifier', agentLoadDefault: 1 },
    { cliExec: cli.exec, createHook: options => created.push(options) },
  )
  const { api, issueId, lead } = plugin
  const wt = api.getIssue(issueId)
  assert.equal(wt.worktree.branch, `baton/${issueId}`)
  assert.equal(wt.state, 'in_progress')

  await callTool(plugin.tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance')

  const result = await api.runtime.mrWatch.scan()
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'gh')
  assert.equal(result.links, 1)
  const list = cli.calls.find(call => call.file === 'gh' && call.args[0] === 'pr')
  assert.equal(list.args[list.args.indexOf('--head') + 1], `baton/${issueId}`)
  await api.pumpNow()
  const pr = watchEvents(api).find(event => event.payload?.kind === 'pr')
  assert.equal(pr.payload.branch, `baton/${issueId}`)
  assert.equal(pr.payload.sha, 'wt-sha')
  assert.equal(api.getIssue(issueId).links.prs[0].url, 'https://github.com/o/r/pull/9')
  const requests = ofType(api, 'issue.mr_review_requested')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].payload.headSha, 'wt-sha')
  assert.equal(api.getIssue(issueId).state, 'awaiting_acceptance', 'the state does not change')
  assert.equal(created.length, 2)
})

test('auto picks glab from a GitLab remote; comments are baselined and new notes flow to issue.commented', async () => {
  let notes = [
    { id: 201, body: 'old note', author: { username: 'bob' } },
    { id: 202, body: 'assigned to bob', author: { username: 'bot' }, system: true },
  ]
  const cli = fakeCli({
    'git remote -v': 'origin\tgit@gitlab.example.com:g/p.git (fetch)\n',
    'glab mr list': args => [{
      iid: 5,
      web_url: 'https://gitlab.example.com/g/p/-/merge_requests/5',
      title: 'GitLab MR',
      source_branch: args[args.indexOf('--source-branch') + 1],
      sha: 'gl-sha',
      state: 'opened',
    }],
    'glab api projects/:id/merge_requests/5/notes': () => notes,
  })
  const created = []
  const plugin = await started({ mrWatch: 'auto', mrReviewer: 'verifier' }, { cliExec: cli.exec, createHook: options => created.push(options) })
  const { api, issueId, lead } = plugin
  const leadAgent = plugin.agents.get(lead)
  const before = leadAgent.received.length
  const result = await api.runtime.mrWatch.scan()
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'glab')
  assert.equal(result.links, 1)
  assert.equal(result.comments, 0)
  await api.pumpNow()
  const url = 'https://gitlab.example.com/g/p/-/merge_requests/5'
  assert.equal(api.getIssue(issueId).links.prs[0].url, url)
  assert.equal(ofType(api, 'issue.mr_review_requested')[0].payload.headSha, 'gl-sha')
  assert.equal(ofType(api, 'issue.commented').length, 0, 'old notes are baselined, not replayed')
  assert.equal(leadAgent.received.length, before)
  assert.equal(created.length, 2)

  notes = [...notes, { id: 203, body: 'please rebase', author: { username: 'carol' } }]
  const second = await api.runtime.mrWatch.scan()
  assert.equal(second.links, 0)
  assert.equal(second.comments, 1)
  await api.pumpNow()
  const comment = ofType(api, 'issue.commented')[0]
  assert.deepEqual(comment.payload.comment, { id: 'note:203', actor: 'carol', body: 'please rebase' })
  assert.equal(leadAgent.received.length, before + 1)
  assert.deepEqual([...new Set(cli.calls.map(call => call.file))], ['git', 'glab'])
  assert.deepEqual(cli.calls[0].args, ['remote', '-v'])
  assert.equal(cli.calls[0].cwd, fixture().root)
})

test('auto picks gt from a Gitea remote; baseline history is quiet and a later inline comment reaches issue.commented', async () => {
  const url = 'https://gitea.com/g/p/pulls/12'
  let comments = [{ id: 301, author: 'alice', body: 'general note', created_at: '2026-12-19T00:00:00Z' }]
  let inline = [{ id: 302, author: { login: 'bob' }, body: 'old inline', path: 'a.js', line: 2 }]
  let reviews = [{ id: 303, author: { username: 'carol' }, state: 'APPROVED', body: 'looks good' }]
  const cli = fakeCli({
    'git remote -v': 'origin\thttps://gitea.com/g/p.git (fetch)\n',
    'gt pr list': args => [{
      number: 12, url, title: 'Gitea MR', state: 'open',
      head: args[args.indexOf('--head') + 1], head_sha: 'gt-sha',
    }],
    'gt pr comment list 12': () => comments,
    'gt pr review comments 12': () => inline,
    'gt pr review list 12': () => reviews,
  })
  const created = []
  const plugin = await started({ mrWatch: 'auto', mrReviewer: 'verifier' }, { cliExec: cli.exec, createHook: options => created.push(options) })
  const { api, issueId, lead } = plugin
  const leadAgent = plugin.agents.get(lead)
  const before = leadAgent.received.length
  const result = await api.runtime.mrWatch.scan()
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'gt')
  assert.equal(result.links, 1)
  assert.equal(result.comments, 0)
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).links.prs[0].url, url)
  assert.equal(api.getIssue(issueId).links.prs[0].sha, 'gt-sha')
  assert.equal(ofType(api, 'issue.mr_review_requested')[0].payload.headSha, 'gt-sha')
  assert.equal(ofType(api, 'issue.commented').length, 0, 'old Gitea comments are baselined')
  assert.equal(leadAgent.received.length, before)
  assert.equal(created.length, 2)

  inline = [...inline, { id: 304, author: { login: 'dave' }, body: 'inline followup', path: 'a.js', line: 3 }]
  const second = await api.runtime.mrWatch.scan()
  assert.equal(second.links, 0)
  assert.equal(second.comments, 1)
  await api.pumpNow()
  assert.deepEqual(ofType(api, 'issue.commented').map(event => event.payload.comment), [
    { id: 'review-comment:304', actor: 'dave', body: 'inline followup' },
  ])
  assert.equal(leadAgent.received.length, before + 1)
  assert.deepEqual([...new Set(cli.calls.map(call => call.file))], ['git', 'gt'])
  const gtCalls = cli.calls.filter(call => call.file === 'gt')
  assert.ok(gtCalls.every(call => call.args.includes('--no-input')))
  assert.equal(gtCalls[0].args[gtCalls[0].args.indexOf('-L') + 1], '30')
  const commentCall = gtCalls.find(call => call.args[1] === 'comment')
  assert.equal(commentCall.args[commentCall.args.indexOf('-L') + 1], '100')
  assert.equal(commentCall.args[commentCall.args.indexOf('--page') + 1], '1')
  assert.equal(commentCall.args.includes('--page'), true)
})

test('auto with a GitHub remote and a failed gh list emits nothing and records a provider/workspace diagnostic', async () => {
  const cli = fakeCli({
    'git remote -v': 'origin\thttps://github.com/o/r.git (fetch)\n',
    'gh pr list': () => Object.assign(new Error('spawn gh'), { stderr: 'gh: not logged in; run gh auth login' }),
  })
  const plugin = await started({ mrWatch: 'auto', mrReviewer: 'verifier' }, { cliExec: cli.exec })
  const { api, issueId, lead } = plugin
  const leadBefore = plugin.agents.get(lead).received.length
  const result = await api.runtime.mrWatch.scan()
  assert.equal(result.ok, false)
  assert.equal(result.provider, 'gh')
  assert.equal(result.links, 0)
  assert.equal(result.comments, 0)
  assert.equal(result.errors.length, 1)
  for (const needle of ['gh', fixture().root, 'not logged in']) {
    assert.ok(result.errors[0].includes(needle), `diagnostic mentions ${needle}`)
  }
  assert.equal(api.runtime.status.lastMrWatchError, result.errors[0])
  await api.pumpNow()
  assert.equal(watchEvents(api).length, 0)
  assert.equal(ofType(api, 'issue.linked').length, 0)
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 0)
  assert.equal(ofType(api, 'issue.commented').length, 0)
  assert.equal(plugin.agents.get(lead).received.length, leadBefore)
  assert.deepEqual([...new Set(cli.calls.map(call => call.file))], ['git', 'gh'])
})

test('saving settings with mrWatch enabled kicks a scan; the default off mode never invokes a CLI', async () => {
  const issueUrl = 'https://github.com/o/r/pull/31'
  const cli = fakeCli({
    'git remote -v': 'origin\thttps://github.com/o/r.git (fetch)\n',
    'gh pr list': args => [{
      number: 31, url: issueUrl, title: 'Enabled by settings',
      headRefName: args[args.indexOf('--head') + 1], headRefOid: 'set-sha', state: 'OPEN',
    }],
    'gh api ': [],
  })
  const plugin = await started({}, { cliExec: cli.exec })
  const { api, issueId } = plugin
  assert.equal(api.config.mrWatch, 'off')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(cli.calls.length, 0, 'the boot kick does no work while off')
  const view = await api.settings({})
  assert.deepEqual(view.fields.find(field => field.key === 'mrWatch').options, ['off', 'auto', 'gh', 'glab', 'gt'])
  assert.equal(view.global.mrWatch, 'off')

  await api.saveSettings({ scope: 'global', values: JSON.stringify({ mrWatch: 'gh' }) })
  assert.equal(api.config.mrWatch, 'gh')
  await waitFor(() => api.runtime.status.lastMrWatch?.links === 1, 'settings kick scan')
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).links.prs[0].url, issueUrl)
  assert.ok(cli.calls.some(call => call.file === 'gh' && call.args[0] === 'pr'))
})

test('saving a project mrWatch override kicks a scan for that project', async () => {
  const dir = join(fixture().root, 'watch-project')
  mkdirSync(dir)
  const url = 'https://github.com/o/r/pull/41'
  const cli = fakeCli({
    'gh pr list': args => [{
      number: 41, url, title: 'Project override',
      headRefName: args[args.indexOf('--head') + 1], headRefOid: 'proj-sha', state: 'OPEN',
    }],
    'gh api ': [],
  })
  const plugin = await boot({
    workspaces: [{ id: 'watch-project', path: dir, title: 'watch-project' }],
    cliExec: cli.exec,
    config: { cwd: fixture().root, mrWatch: 'off', agentLoadDefault: 1 },
  })
  const created = await plugin.api.createIssue({ title: 'project issue', body: 'body', workspace: dir })
  const assigned = await plugin.api.assignIssue({ issueId: created.id, assignee: 'steward', by: 'human' })
  assert.equal(assigned.state, 'in_progress')
  const revision = (await plugin.api.settings({ workspace: dir })).project.revision
  await plugin.api.saveSettings({ scope: 'project', workspace: dir, values: JSON.stringify({ mrWatch: 'gh' }), revision })
  await waitFor(() => plugin.api.runtime.status.lastMrWatch?.links === 1, 'project settings kick scan')
  await plugin.api.pumpNow()
  assert.equal(plugin.api.getIssue(created.id).links.prs[0].url, url)
  assert.equal(cli.calls.filter(call => call.file === 'gh' && call.args[0] === 'pr').length, 1)
})

test('enabling the watcher on an accepted requirement does not replay old comments or wake; a later new comment reopens and wakes', async () => {
  const url = 'https://github.com/o/r/pull/51'
  let comments = [{ id: 501, body: 'old history', user: { login: 'alice', type: 'User' } }]
  const cli = fakeCli({
    'gh pr list': args => [{
      number: 51, url, title: 'Accepted PR',
      headRefName: args[args.indexOf('--head') + 1], headRefOid: 'acc-sha', state: 'OPEN',
    }],
    'gh api repos/o/r/issues/51/comments': () => comments,
    'gh api ': [],
  })
  const plugin = await started({ mrWatch: 'off', mrReviewer: 'verifier' }, { cliExec: cli.exec })
  const { api, tools, issueId, lead } = plugin
  await api.linkIssue({ issueId, kind: 'pr', url, branch: `baton/${issueId}`, sha: 'acc-sha', bySessionId: 'human' })
  await callTool(tools, 'baton_issue_submit', { issueId, summary: 'done', evidence: EVIDENCE }, fakeAgent(lead))
  await api.pumpNow()
  await api.reviewIssue({ issueId, verdict: 'accept', by: 'human' })
  assert.equal(api.getIssue(issueId).state, 'accepted')
  await new Promise(resolve => setTimeout(resolve, 20))
  const wakeCount = () => plugin.agents.get(lead)?.received?.length ?? 0
  const before = wakeCount()

  api.config.mrWatch = 'gh'
  const first = await api.runtime.mrWatch.scan()
  assert.equal(first.ok, true)
  assert.equal(first.comments, 0)
  await api.pumpNow()
  assert.equal(api.getIssue(issueId).state, 'accepted', 'the first scan never reopens accepted work')
  assert.equal(ofType(api, 'issue.commented').length, 0, 'historical comments are not replayed')
  assert.equal(ofType(api, 'issue.mr_review_requested').length, 0)
  assert.equal(wakeCount(), before, 'no wake on the first baseline scan')

  comments = [...comments, { id: 502, body: 'new feedback', user: { login: 'bob', type: 'User' } }]
  const second = await api.runtime.mrWatch.scan()
  assert.equal(second.comments, 1)
  await api.pumpNow()
  const commented = ofType(api, 'issue.commented')
  assert.equal(commented.length, 1)
  assert.equal(commented[0].payload.comment.id, 'comment:502')
  assert.equal(api.getIssue(issueId).state, 'in_progress', 'a new MR comment reopens accepted work')
  assert.ok(wakeCount() > before, 'the new comment wakes the lead')
})

test('dispose waits for an in-flight scan via whenIdle, and stop prevents events during shutdown', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let startedScan = false
  const cli = fakeCli({
    'gh pr list': async () => {
      startedScan = true
      await gate
      return [{
        number: 61, url: 'https://github.com/o/r/pull/61', title: 'Slow',
        headRefName: 'baton/issue-a', headRefOid: 'slow-sha', state: 'OPEN',
      }]
    },
    'gh api ': [],
  })
  const plugin = await started({ mrWatch: 'off', mrReviewer: 'verifier' }, { cliExec: cli.exec })
  const { api } = plugin
  await new Promise(resolve => setTimeout(resolve, 20))
  api.config.mrWatch = 'gh'
  const scanning = api.runtime.mrWatch.scan()
  while (!startedScan) await new Promise(resolve => setTimeout(resolve, 1))
  let disposed = false
  const disposing = plugin.dispose().then(() => { disposed = true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(disposed, false, 'dispose waits for whenIdle before closing the store')
  release()
  await disposing
  await scanning
  assert.equal(watchEvents(api).length, 0, 'no external event is emitted after stop')
  assert.equal(ofType(api, 'issue.linked').length, 0)
  assert.equal(api.runtime.status.lastMrWatchError, undefined)
  assert.equal(api.runtime.status.lastMrWatch?.links ?? 0, 0)
})
