import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MR_WATCH_MODES, createMrWatch, detectProvider, normalizeGithubComments, normalizeGithubPrs,
  normalizeGiteaComments, normalizeGiteaPrs, normalizeGitlabMrs, normalizeGitlabNotes, providerFromRemote,
} from './mr-watch.js'

const PR_URL = 'https://github.com/o/r/pull/7'
const WORKSPACE = '/work/project'

/** In-memory runtime store with `issues` and `dedupe` tables. */
function makeRuntime(issues, dedupe = new Map()) {
  const tables = { issues: new Map(issues.map(issue => [issue.id, { issue }])), dedupe }
  const runtime = {
    status: {},
    store: {
      entries: table => [...(tables[table]?.entries() ?? [])],
      get: (table, key) => tables[table]?.get(key),
      put: (table, key, value) => { (tables[table] ??= new Map()).set(key, value) },
    },
  }
  return { runtime, tables }
}

/** Fake CLI: routes map `"<file> <joined args>"` prefixes to output or an error. */
function fakeCli(routes) {
  const calls = []
  const exec = async (file, args, options) => {
    calls.push({ file, args: [...args], ...options })
    const key = `${file} ${args.join(' ')}`
    const match = Object.keys(routes).find(prefix => key.startsWith(prefix))
    if (match === undefined) throw Object.assign(new Error(`unexpected CLI call: ${key}`), { stderr: '' })
    let value = routes[match]
    if (typeof value === 'function') value = value(args, options)
    if (value instanceof Error) throw value
    return { stdout: typeof value === 'string' ? value : JSON.stringify(value ?? []), stderr: '' }
  }
  return { exec, calls }
}

function cliError(message, stderr = '') {
  return Object.assign(new Error(message), { stderr })
}

/** One watcher over a fake runtime and emit sink, recording emitted events. */
function harness({ issues = [], mode = 'gh', config = {}, exec, emit, dedupe, persist = true } = {}) {
  const { runtime, tables } = makeRuntime(issues, dedupe)
  const emitted = []
  const defaultEmit = async input => {
    if (tables.dedupe.has(input.dedupeKey)) return { duplicate: true }
    if (persist) tables.dedupe.set(input.dedupeKey, { seq: emitted.length + 1 })
    emitted.push(input)
    return { event: { id: `e-${emitted.length}` }, duplicate: false }
  }
  const watch = createMrWatch({
    runtime, config,
    knob: (issue, key) => (key === 'mrWatch' ? (issue.mrWatch ?? mode) : config[key]),
    emit: emit ?? defaultEmit, exec, intervalMs: 60_000, trace: () => {},
  })
  return { runtime, tables, emitted, watch }
}

const issueOf = (overrides = {}) => ({
  id: 'issue-a', state: 'in_progress', workspacePath: WORKSPACE, title: 'Ship it',
  ...overrides,
})

const ghPr = (overrides = {}) => ({
  number: 7, url: PR_URL, title: 'Add login', headRefName: 'baton/issue-a', headRefOid: 'sha-1', state: 'OPEN',
  ...overrides,
})

const GH_COMMENTS = {
  'gh api repos/o/r/issues/7/comments?per_page=100': [{ id: 101, body: 'please fix lint', user: { login: 'alice', type: 'User' } }],
  'gh api repos/o/r/pulls/7/comments?per_page=100': [{ id: 102, body: 'nit: rename', user: { login: 'bob', type: 'User' } }],
  'gh api repos/o/r/pulls/7/reviews?per_page=100': [{ id: 103, body: 'review note', user: { login: 'carol', type: 'User' } }],
}

test('MR_WATCH_MODES lists the accepted modes in order', () => {
  assert.deepEqual([...MR_WATCH_MODES], ['off', 'auto', 'gh', 'glab', 'gt'])
})

test('normalizeConfig accepts known mrWatch strings and defaults to off', async () => {
  const { normalizeConfig } = await import('./plugin-config.js')
  assert.equal(normalizeConfig({}).mrWatch, 'off')
  assert.equal(normalizeConfig({}).mrWatchIntervalMs, 60_000)
  assert.equal(normalizeConfig({ mrWatch: ' AUTO ' }).mrWatch, 'auto')
  assert.equal(normalizeConfig({ mrWatch: 'gt' }).mrWatch, 'gt')
  assert.equal(normalizeConfig({ mrWatch: 'bogus' }).mrWatch, 'off')
  assert.equal(normalizeConfig({ mrWatch: 42 }).mrWatch, 'off')
  assert.equal(normalizeConfig({ mrWatchIntervalMs: -1 }).mrWatchIntervalMs, 60_000)
})

test('normalizeGithubPrs maps states, keeps only rows with a url and treats empty output as []', () => {
  const rows = normalizeGithubPrs(JSON.stringify([
    { number: 1, url: 'https://github.com/o/r/pull/1', title: 'one', headRefName: 'baton/a', headRefOid: 's1', state: 'OPEN' },
    { number: 2, url: 'https://github.com/o/r/pull/2', title: 'two', headRefName: 'baton/b', headRefOid: 's2', state: 'MERGED' },
    { number: 3, url: 'https://github.com/o/r/pull/3', title: 'three', headRefName: 'baton/c', headRefOid: 's3', state: 'CLOSED' },
    { number: 4, title: 'no url', state: 'OPEN' },
  ]))
  assert.deepEqual(rows, [
    { number: 1, url: 'https://github.com/o/r/pull/1', state: 'open', branch: 'baton/a', sha: 's1', title: 'one' },
    { number: 2, url: 'https://github.com/o/r/pull/2', state: 'merged', branch: 'baton/b', sha: 's2', title: 'two' },
    { number: 3, url: 'https://github.com/o/r/pull/3', state: 'closed', branch: 'baton/c', sha: 's3', title: 'three' },
  ])
  assert.deepEqual(normalizeGithubPrs(''), [])
  assert.deepEqual(normalizeGithubPrs('   \n'), [])
  assert.throws(() => normalizeGithubPrs('{'), /malformed JSON/)
  assert.throws(() => normalizeGithubPrs('{"not":"array"}'), /JSON array/)
})

test('normalizeGitlabMrs maps iid/web_url/source_branch and GitLab states', () => {
  const rows = normalizeGitlabMrs(JSON.stringify([
    { iid: 11, web_url: 'https://gitlab.example/g/p/-/merge_requests/11', title: 'open one', source_branch: 'feat/a', sha: 'g1', state: 'opened' },
    { iid: 12, web_url: 'https://gitlab.example/g/p/-/merge_requests/12', title: 'merged one', source_branch: 'feat/b', diff_refs: { head_sha: 'g2' }, state: 'merged' },
    { iid: 13, web_url: 'https://gitlab.example/g/p/-/merge_requests/13', title: 'closed one', source_branch: 'feat/c', state: 'closed' },
    { iid: 14, web_url: 'https://gitlab.example/g/p/-/merge_requests/14', title: 'odd', source_branch: 'feat/d', state: 'locked' },
    { iid: 15, title: 'no url', source_branch: 'feat/e', state: 'opened' },
  ]))
  assert.deepEqual(rows, [
    { number: 11, url: 'https://gitlab.example/g/p/-/merge_requests/11', state: 'open', branch: 'feat/a', sha: 'g1', title: 'open one' },
    { number: 12, url: 'https://gitlab.example/g/p/-/merge_requests/12', state: 'merged', branch: 'feat/b', sha: 'g2', title: 'merged one' },
    { number: 13, url: 'https://gitlab.example/g/p/-/merge_requests/13', state: 'closed', branch: 'feat/c', sha: '', title: 'closed one' },
    { number: 14, url: 'https://gitlab.example/g/p/-/merge_requests/14', state: 'closed', branch: 'feat/d', sha: '', title: 'odd' },
  ])
  assert.deepEqual(normalizeGitlabMrs(''), [])
})

test('normalizeGithubComments maps issue, inline and review rows with bounded bodies and authorType', () => {
  for (const kind of ['issue', 'inline', 'review']) {
    const rows = normalizeGithubComments(kind, JSON.stringify([
      { id: 9, body: 'x'.repeat(5000), user: { login: 'alice'.repeat(100), type: 'Bot' } },
      { id: 'c-2', body: 'second', user: null },
    ]))
    assert.deepEqual(rows[0], {
      id: '9',
      body: 'x'.repeat(4000),
      author: 'alice'.repeat(40),
      authorType: 'Bot',
    })
    assert.deepEqual(rows[1], { id: 'c-2', body: 'second', author: '' })
  }
  assert.deepEqual(normalizeGithubComments('issue', ''), [])
  assert.throws(() => normalizeGithubComments('review', 'nope'), /malformed JSON/)
})

test('normalizeGitlabNotes skips system notes and truncates body/author', () => {
  const rows = normalizeGitlabNotes(JSON.stringify([
    { id: 1, body: 'please fix', author: { username: 'bob' } },
    { id: 2, body: 'changed the description', author: { username: 'gitlab' }, system: true },
    { id: 3, body: 'y'.repeat(5000), author: { username: 'z'.repeat(300) } },
    { id: 4, body: '   ', author: { username: 'empty' } },
  ]))
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], { id: '1', body: 'please fix', author: 'bob' })
  assert.equal(rows[1].body.length, 4000)
  assert.equal(rows[1].author.length, 200)
  assert.deepEqual(rows[2], { id: '4', body: '   ', author: 'empty' })
  assert.deepEqual(normalizeGitlabNotes(''), [])
})

test('normalizeGiteaPrs and normalizeGiteaComments handle gt JSON, states and author forms', () => {
  const prs = normalizeGiteaPrs(JSON.stringify([
    { number: 12, url: 'https://gitea.example/g/p/pulls/12', title: 'open pr', state: 'open', head: 'baton/a', head_sha: 'gt-sha-1' },
    { number: 13, url: 'https://gitea.example/g/p/pulls/13', title: 'merged pr', state: 'merged', head: 'baton/b', head_sha: 'gt-sha-2' },
    { number: 14, url: 'https://gitea.example/g/p/pulls/14', title: 'closed pr', state: 'closed', head: 'baton/c', head_sha: '' },
    { number: 15, title: 'no url', state: 'open', head: 'baton/d', head_sha: 'gt-sha-4' },
  ]))
  assert.deepEqual(prs, [
    { number: 12, url: 'https://gitea.example/g/p/pulls/12', state: 'open', branch: 'baton/a', sha: 'gt-sha-1', title: 'open pr' },
    { number: 13, url: 'https://gitea.example/g/p/pulls/13', state: 'merged', branch: 'baton/b', sha: 'gt-sha-2', title: 'merged pr' },
    { number: 14, url: 'https://gitea.example/g/p/pulls/14', state: 'closed', branch: 'baton/c', sha: '', title: 'closed pr' },
  ])
  assert.deepEqual(normalizeGiteaPrs(''), [])
  for (const kind of ['comment', 'review-comment', 'review']) {
    const rows = normalizeGiteaComments(kind, JSON.stringify([
      { id: 301, author: 'alice', body: 'plain author' },
      { id: 302, author: { login: 'bob' }, body: 'z'.repeat(5000) },
      { id: 303, author: { username: 'carol' }, body: '' },
    ]))
    assert.deepEqual(rows[0], { id: '301', body: 'plain author', author: 'alice' })
    assert.deepEqual(rows[1], { id: '302', body: 'z'.repeat(4000), author: 'bob' })
    assert.deepEqual(rows[2], { id: '303', body: '', author: 'carol' })
  }
  assert.throws(() => normalizeGiteaComments('comment', '{oops'), /malformed JSON/)
})

test('detectProvider maps github/gitlab/gitea/codeberg remotes and reads git with exec', async () => {
  assert.equal(detectProvider('/w', 'https://github.com/o/r.git'), 'gh')
  assert.equal(detectProvider('/w', 'git@github.com:o/r.git'), 'gh')
  assert.equal(detectProvider('/w', 'ssh://git@gitlab.com:2222/g/p.git'), 'glab')
  assert.equal(detectProvider('/w', 'https://gitlab.example.com/g/p.git'), 'glab')
  assert.equal(detectProvider('/w', 'https://gitea.com/g/p.git'), 'gt')
  assert.equal(detectProvider('/w', 'https://codeberg.org/g/p.git'), 'gt')
  assert.equal(detectProvider('/w', 'https://gitea.internal/g/p.git'), 'gt')
  assert.equal(detectProvider('/w', 'https://git.example.com/g/p.git'), undefined)
  assert.equal(providerFromRemote('git@git.example.com:g/p.git'), undefined)
  const cases = [
    ['https://github.com/o/r.git', 'gh'],
    ['git@gitlab.com:g/p.git', 'glab'],
    ['ssh://git@gitea.com:22/g/p.git', 'gt'],
    ['https://codeberg.org/g/p.git', 'gt'],
    ['https://git.example.com/g/p.git', undefined],
  ]
  for (const [url, expected] of cases) {
    const calls = []
    const exec = async (file, args, options) => {
      calls.push({ file, args, options })
      if (file === 'git' && args.join(' ') === 'remote get-url origin') return { stdout: `${url}\n`, stderr: '' }
      throw cliError('unexpected')
    }
    assert.equal(await detectProvider('/w', undefined, exec), expected)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].file, 'git')
    assert.deepEqual(calls[0].args, ['remote', 'get-url', 'origin'])
    assert.equal(calls[0].options.cwd, '/w')
  }
  // No origin: fall back to `git remote -v` through the same injected exec.
  const fallbackCalls = []
  const fallbackExec = async (file, args, options) => {
    fallbackCalls.push(args.join(' '))
    if (args.join(' ') === 'remote -v') return { stdout: 'origin\thttps://gitlab.example/g/p.git (fetch)\norigin\thttps://gitlab.example/g/p.git (push)\n', stderr: '' }
    throw cliError('missing', 'fatal: No such remote')
  }
  assert.equal(await detectProvider('/w', undefined, { exec: fallbackExec }), 'glab')
  assert.deepEqual(fallbackCalls, ['remote get-url origin', 'remote get-url', 'remote -v'])
})

test('off and unknown modes skip without invoking any CLI', async () => {
  for (const mode of ['off', 'OFF', '', 'bogus']) {
    const { exec, calls } = fakeCli({})
    const { watch, runtime, emitted } = harness({
      issues: [issueOf({ mrWatch: mode })],
      mode,
      exec,
    })
    const result = await watch.scan()
    assert.equal(calls.length, 0)
    assert.equal(emitted.length, 0)
    assert.deepEqual(result, { at: result.at, ok: true, provider: null, issues: 0, links: 0, comments: 0, errors: [] })
    assert.equal(typeof result.at, 'number')
    assert.deepEqual(runtime.status.lastMrWatch, result)
  }
})

test('candidate filtering selects worktree / in_progress / awaiting_acceptance / accepted-with-links only', async () => {
  const issues = [
    issueOf({ id: 'issue-closed', state: 'closed', worktree: { branch: 'baton/issue-closed' } }),
    issueOf({ id: 'issue-pool', state: 'pool' }),
    issueOf({ id: 'issue-accepted-no-links', state: 'accepted' }),
    issueOf({ id: 'issue-accepted', state: 'accepted', links: { prs: [{ url: PR_URL }] } }),
    issueOf({ id: 'issue-awaiting', state: 'awaiting_acceptance' }),
    issueOf({ id: 'issue-progress' }),
    issueOf({ id: 'issue-worktree', state: 'ready', worktree: { branch: 'feature/custom-branch' } }),
    issueOf({ id: 'issue-missing-ws', state: 'in_progress', workspacePath: undefined }),
    issueOf({ id: 'issue-off', state: 'in_progress', mrWatch: 'off' }),
  ]
  const { exec, calls } = fakeCli({ 'gh pr list': [] })
  const { watch, runtime } = harness({ issues, mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(result.issues, 4)
  assert.equal(result.errors.length, 0)
  const heads = calls.map(call => call.args[call.args.indexOf('--head') + 1]).sort()
  assert.deepEqual(heads, ['baton/issue-accepted', 'baton/issue-awaiting', 'baton/issue-progress', 'feature/custom-branch'])
})

test('a gh scan emits the external.received PR event with exact args, cwd and timeout', async () => {
  const routes = {
    'gh pr list': [ghPr()],
    ...GH_COMMENTS,
  }
  const { exec, calls } = fakeCli(routes)
  const { watch, runtime, emitted } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const result = await watch.scan()

  assert.deepEqual(result, { at: result.at, ok: true, provider: 'gh', issues: 1, links: 1, comments: 3, errors: [] })
  assert.equal(calls[0].file, 'gh')
  assert.deepEqual(calls[0].args, [
    'pr', 'list', '--head', 'baton/issue-a', '--state', 'all', '--limit', '10',
    '--json', 'number,url,title,headRefName,headRefOid,state',
  ])
  assert.equal(calls[0].cwd, WORKSPACE)
  assert.equal(calls[0].timeoutMs, 15_000)
  assert.ok(calls.every(call => call.cwd === WORKSPACE && call.timeoutMs === 15_000))
  assert.deepEqual(calls.slice(1).map(call => call.args), [
    ['api', 'repos/o/r/issues/7/comments?per_page=100'],
    ['api', 'repos/o/r/pulls/7/comments?per_page=100'],
    ['api', 'repos/o/r/pulls/7/reviews?per_page=100'],
  ])

  const [prEvent] = emitted
  assert.deepEqual(
    { source: prEvent.source, type: prEvent.type, partition: prEvent.partition, dedupeKey: prEvent.dedupeKey },
    {
      source: 'mr-watch',
      type: 'external.received',
      partition: 'external:mr-watch',
      dedupeKey: `mr-watch:pr:gh:${PR_URL}:sha-1:open`,
    },
  )
  assert.deepEqual(prEvent.payload, {
    kind: 'pr',
    action: 'synchronize',
    state: 'open',
    url: PR_URL,
    number: 7,
    branch: 'baton/issue-a',
    sha: 'sha-1',
    title: 'Add login',
    issueId: 'issue-a',
  })
  const commentEvents = emitted.slice(1)
  assert.equal(commentEvents.length, 3)
  assert.deepEqual(commentEvents.map(event => event.dedupeKey), [
    `mr-watch:comment:gh:${PR_URL}:101`,
    `mr-watch:comment:gh:${PR_URL}:102`,
    `mr-watch:comment:gh:${PR_URL}:103`,
  ])
  assert.deepEqual(commentEvents[0].payload, {
    kind: 'mr_comment',
    action: 'created',
    url: PR_URL,
    branch: 'baton/issue-a',
    sha: 'sha-1',
    issueId: 'issue-a',
    number: 7,
    comment: { id: '101', body: 'please fix lint', author: 'alice', authorType: 'User' },
  })
  assert.ok(JSON.stringify(commentEvents[0].payload).length < 16 * 1024)
  assert.equal(commentEvents[1].payload.comment.author, 'bob')
  assert.deepEqual(runtime.status.lastMrWatch, result)
})

test('worktree.branch is preferred over the baton/<id> fallback for --head and payload branch', async () => {
  const { exec, calls } = fakeCli({
    'gh pr list': [ghPr({ headRefName: '', url: 'https://github.com/o/r/pull/8', number: 8 })],
    'gh api ': [],
  })
  const { watch, emitted } = harness({ issues: [issueOf({ worktree: { branch: 'feature/custom' } })], mode: 'gh', exec })
  await watch.scan()
  assert.equal(calls[0].args[calls[0].args.indexOf('--head') + 1], 'feature/custom')
  assert.equal(emitted[0].payload.branch, 'feature/custom')
  assert.equal(emitted[0].payload.url, 'https://github.com/o/r/pull/8')
})

test('same scan, second scan and new sha dedupe; merged/closed states emit action closed', async () => {
  let rows = [ghPr(), ghPr()]
  let comments = [{ id: 101, body: 'first', user: { login: 'alice' } }]
  const { exec, calls } = fakeCli({
    'gh pr list': () => rows,
    'gh api repos/o/r/issues/7/comments?per_page=100': () => comments,
    'gh api ': [],
  })
  const { watch, emitted } = harness({ issues: [issueOf()], mode: 'gh', exec })

  // Duplicate rows in the same scan emit once (local seen set) and a fake that
  // does not persist dedupe still cannot double-emit.
  const first = await watch.scan()
  assert.equal(first.links, 1)
  assert.equal(first.comments, 1)
  assert.equal(emitted.length, 2)

  // Same sha again: the store's dedupe precheck suppresses both emits.
  const second = await watch.scan()
  assert.equal(second.links, 0)
  assert.equal(second.comments, 0)
  assert.equal(emitted.length, 2)
  assert.ok(calls.length >= 5)

  // A new head sha is a new PR event; the unchanged comment stays deduped.
  rows = [ghPr({ headRefOid: 'sha-2' })]
  const third = await watch.scan()
  assert.equal(third.links, 1)
  assert.equal(third.comments, 0)
  assert.equal(emitted.length, 3)
  assert.equal(emitted[2].dedupeKey, `mr-watch:pr:gh:${PR_URL}:sha-2:open`)
  assert.equal(emitted[2].payload.sha, 'sha-2')

  // merged -> action closed, state merged; a further scan does not re-emit.
  rows = [ghPr({ headRefOid: 'sha-2', state: 'MERGED' })]
  const fourth = await watch.scan()
  assert.equal(fourth.links, 1)
  assert.equal(emitted.at(-1).payload.action, 'closed')
  assert.equal(emitted.at(-1).payload.state, 'merged')
  assert.equal(emitted.at(-1).dedupeKey, `mr-watch:pr:gh:${PR_URL}:sha-2:merged`)
  const fifth = await watch.scan()
  assert.equal(fifth.links, 0)
  assert.equal(fifth.comments, 0)
})

test('glab mode lists MRs and notes with exact args, skipping system and empty notes', async () => {
  const mr = {
    iid: 5,
    web_url: 'https://gitlab.example/g/p/-/merge_requests/5',
    title: 'GitLab MR',
    source_branch: 'baton/issue-a',
    sha: 'gl-sha-1',
    state: 'opened',
  }
  const notes = [
    { id: 21, body: 'please rebase', author: { username: 'bob' } },
    { id: 22, body: 'added label', author: { username: 'gitlab-bot' }, system: true },
    { id: 23, body: '   ', author: { username: 'empty' } },
  ]
  const { exec, calls } = fakeCli({
    'glab mr list': [mr],
    'glab api projects/:id/merge_requests/5/notes?per_page=100': notes,
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'glab', exec })
  const result = await watch.scan()
  assert.deepEqual(result, { at: result.at, ok: true, provider: 'glab', issues: 1, links: 1, comments: 1, errors: [] })
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], {
    file: 'glab',
    args: ['mr', 'list', '--source-branch', 'baton/issue-a', '--all', '--output', 'json'],
    cwd: WORKSPACE,
    timeoutMs: 15_000,
  })
  assert.deepEqual(calls[1].args, ['api', 'projects/:id/merge_requests/5/notes?per_page=100'])
  assert.equal(calls[1].cwd, WORKSPACE)
  assert.equal(emitted.length, 2)
  assert.equal(emitted[0].dedupeKey, `mr-watch:pr:glab:${mr.web_url}:gl-sha-1:open`)
  assert.equal(emitted[0].payload.branch, 'baton/issue-a')
  assert.equal(emitted[0].payload.issueId, 'issue-a')
  assert.equal(emitted[1].dedupeKey, `mr-watch:comment:glab:${mr.web_url}:21`)
  assert.deepEqual(emitted[1].payload.comment, { id: '21', body: 'please rebase', author: 'bob' })
  assert.equal(runtime.status.lastMrWatchError, undefined)
})

test('auto selects the CLI from the git remote instead of trying providers in a fixed order', async () => {
  const cases = [
    {
      remote: 'https://github.com/o/r.git',
      provider: 'gh',
      routes: {
        'gh pr list': [ghPr()],
        'gh api ': [],
      },
      url: PR_URL,
    },
    {
      remote: 'git@gitlab.com:g/p.git',
      provider: 'glab',
      routes: {
        'glab mr list': [{ iid: 5, web_url: 'https://gitlab.com/g/p/-/merge_requests/5', title: 'MR', source_branch: 'baton/issue-a', sha: 'gl-sha', state: 'opened' }],
        'glab api ': [],
      },
      url: 'https://gitlab.com/g/p/-/merge_requests/5',
    },
    {
      remote: 'https://gitea.com/g/p.git',
      provider: 'gt',
      routes: {
        'gt pr list': [{ number: 8, url: 'https://gitea.com/g/p/pulls/8', title: 'PR', state: 'open', head: 'baton/issue-a', head_sha: 'gt-sha' }],
        'gt pr comment list 8': [],
        'gt pr review comments 8': [],
        'gt pr review list 8': [],
      },
      url: 'https://gitea.com/g/p/pulls/8',
    },
  ]
  for (const item of cases) {
    const { exec, calls } = fakeCli({
      'git remote get-url origin': `${item.remote}\n`,
      ...item.routes,
    })
    const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'auto', exec })
    const result = await watch.scan()
    assert.equal(result.ok, true)
    assert.equal(result.provider, item.provider)
    assert.equal(result.links, 1)
    assert.equal(emitted[0].dedupeKey, `mr-watch:pr:${item.provider}:${item.url}:${item.provider === 'gh' ? 'sha-1' : item.provider === 'glab' ? 'gl-sha' : 'gt-sha'}:open`)
    assert.equal(calls[0].file, 'git')
    assert.deepEqual(calls[0].args, ['remote', 'get-url', 'origin'])
    assert.equal(calls[0].cwd, WORKSPACE)
    const providers = new Set(calls.slice(1).map(call => call.file))
    assert.deepEqual([...providers], [item.provider], 'only the remote-selected CLI is called')
    assert.equal(runtime.status.lastMrWatchError, undefined)
  }
})

test('auto probes an unknown self-hosted host gh→glab→gt and succeeds only with a parseable list', async () => {
  const { exec, calls } = fakeCli({
    'git remote get-url origin': 'https://git.example.com/g/p.git\n',
    'gh pr list': () => { throw cliError('spawn gh', 'gh: not logged in') },
    'glab mr list': () => { throw cliError('spawn glab', 'glab: not logged in') },
    'gt pr list': [{ number: 3, url: 'https://git.example.com/g/p/pulls/3', title: 'self hosted', state: 'open', head: 'baton/issue-a', head_sha: 'self-sha' }],
    'gt pr comment list 3': [],
    'gt pr review comments 3': [],
    'gt pr review list 3': [],
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'auto', exec })
  const result = await watch.scan()
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'gt')
  assert.equal(result.links, 1)
  assert.deepEqual(calls.slice(1, 4).map(call => call.file), ['gh', 'glab', 'gt'])
  assert.equal(emitted[0].payload.sha, 'self-sha')
  assert.equal(runtime.status.lastMrWatchError, undefined)
})

test('auto records a diagnostic and emits nothing when probing fails or the remote cannot be detected', async () => {
  const probe = fakeCli({
    'git remote get-url origin': 'https://git.example.com/g/p.git\n',
    'gh pr list': () => { throw cliError('spawn gh', 'gh: not logged in') },
    'glab mr list': () => { throw cliError('spawn glab', 'glab: missing') },
    'gt pr list': () => 'not json',
  })
  const probed = harness({ issues: [issueOf()], mode: 'auto', exec: probe.exec })
  const result = await probed.watch.scan()
  assert.equal(result.ok, false)
  assert.equal(result.links, 0)
  assert.equal(result.comments, 0)
  assert.equal(probed.emitted.length, 0)
  assert.equal(result.errors.length, 1)
  for (const needle of ['auto', WORKSPACE, 'gh: not logged in', 'glab: missing', 'gt pr list: malformed JSON']) {
    assert.ok(result.errors[0].includes(needle), `diagnostic mentions ${needle}`)
  }
  assert.equal(probed.runtime.status.lastMrWatchError, result.errors[0])
  assert.ok(result.errors[0].length <= 300)

  const noRemote = fakeCli({
    'git ': () => { throw cliError('git failed', 'fatal: not a git repository') },
  })
  const missing = harness({ issues: [issueOf()], mode: 'auto', exec: noRemote.exec })
  const failed = await missing.watch.scan()
  assert.equal(failed.ok, false)
  assert.equal(failed.links, 0)
  assert.equal(missing.emitted.length, 0)
  assert.equal(failed.errors.length, 1)
  assert.match(failed.errors[0], /auto \/work\/project: remote detection failed: fatal: not a git repository/)
  assert.ok(noRemote.calls.every(call => call.file === 'git'))
})

test('explicit provider ignores the git remote; a failed list or non-JSON stdout emits nothing', async () => {
  const explicit = fakeCli({
    'git remote get-url origin': 'https://github.com/o/r.git\n',
    'glab mr list': [{ iid: 5, web_url: 'https://gitlab.com/g/p/-/merge_requests/5', title: 'MR', source_branch: 'baton/issue-a', sha: 'gl-sha', state: 'opened' }],
    'glab api ': [],
  })
  const explicitRun = harness({ issues: [issueOf({ mrWatch: 'glab' })], mode: 'auto', exec: explicit.exec })
  const explicitResult = await explicitRun.watch.scan()
  assert.equal(explicitResult.provider, 'glab')
  assert.equal(explicitResult.links, 1)
  assert.equal(explicit.calls.some(call => call.file === 'git'), false)

  for (const [label, route] of [
    ['not logged in', () => { throw cliError('gh failed', 'gh: not logged in') }],
    ['non-JSON stdout', () => 'oops not json'],
  ]) {
    const broken = fakeCli({ 'gh pr list': route })
    const run = harness({ issues: [issueOf()], mode: 'gh', exec: broken.exec })
    const result = await run.watch.scan()
    assert.equal(result.ok, false, label)
    assert.equal(result.provider, 'gh')
    assert.equal(result.links, 0)
    assert.equal(result.comments, 0)
    assert.equal(run.emitted.length, 0, `${label}: zero emit`)
    assert.equal(broken.calls.length, 1, `${label}: comments are not read after a failed list`)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /gh \/work\/project/)
    assert.equal(run.runtime.status.lastMrWatchError, result.errors[0])
  }
})

test('a list failure on one branch skips every candidate in that workspace before emitting', async () => {
  const { exec, calls } = fakeCli({
    'gh pr list --head baton/issue-a': [ghPr()],
    'gh pr list --head baton/issue-b': () => { throw cliError('gh failed', 'network timeout') },
  })
  const issues = [issueOf({ id: 'issue-a' }), issueOf({ id: 'issue-b' })]
  const { watch, emitted, runtime } = harness({ issues, mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(calls.length, 2)
  assert.equal(emitted.length, 0)
  assert.equal(result.ok, false)
  assert.equal(result.provider, 'gh')
  assert.equal(result.issues, 2)
  assert.equal(result.links, 0)
  assert.equal(result.comments, 0)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /gh \/work\/project: .*network timeout/)
  assert.equal(runtime.status.lastMrWatchError, result.errors[0])
})

test('an explicit provider error or malformed JSON is recorded and scanning continues to the next issue', async () => {
  const { exec, calls } = fakeCli({
    'gh pr list --head baton/issue-bad': () => 'not json at all',
    'gh pr list --head baton/issue-fail': () => { throw cliError('failed', 'HTTP 500 internal\nsecond line') },
    'gh pr list': [ghPr({ url: 'https://github.com/o/r/pull/9', number: 9, headRefName: 'baton/issue-good' })],
    'gh api ': [],
  })
  const issues = [
    issueOf({ id: 'issue-bad', workspacePath: '/w/one' }),
    issueOf({ id: 'issue-fail', workspacePath: '/w/two' }),
    issueOf({ id: 'issue-good', workspacePath: '/w/three' }),
  ]
  const { watch, runtime, emitted } = harness({ issues, mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(calls.length >= 3, true)
  assert.equal(result.issues, 3)
  assert.equal(result.links, 1)
  assert.equal(result.errors.length, 2)
  assert.match(result.errors[0], /gh \/w\/one: gh pr list: malformed JSON/)
  assert.match(result.errors[1], /gh \/w\/two: HTTP 500 internal second line/)
  assert.equal(runtime.status.lastMrWatchError, result.errors[1])
  assert.ok(result.errors.every(error => typeof error === 'string' && error.length <= 300))
  assert.equal(emitted.length, 1)

  // A later clean scan clears the stale error.
  const clean = fakeCli({ 'gh pr list': [], 'gh api ': [] })
  const cleanHarness = harness({ issues: [issueOf()], mode: 'gh', exec: clean.exec })
  const first = cleanHarness.watch
  cleanHarness.runtime.status.lastMrWatchError = 'stale'
  await first.scan()
  assert.equal('lastMrWatchError' in cleanHarness.runtime.status, false)
})

test('one comment API failure records an error while other categories and later PRs still emit', async () => {
  const comments = [{ id: 101, body: 'keep me', user: { login: 'alice', type: 'User' } }]
  const reviews = [{ id: 103, body: 'review still here', user: { login: 'carol', type: 'Bot' } }]
  const { exec } = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments?per_page=100': comments,
    'gh api repos/o/r/pulls/7/comments?per_page=100': () => { throw cliError('boom', 'HTTP 502 bad gateway') },
    'gh api repos/o/r/pulls/7/reviews?per_page=100': reviews,
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(result.links, 1)
  assert.equal(result.comments, 2)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /gh api repos\/o\/r\/pulls\/7\/comments/)
  assert.match(result.errors[0], /HTTP 502 bad gateway/)
  assert.equal(runtime.status.lastMrWatchError, result.errors[0])
  assert.deepEqual(emitted.slice(1).map(event => event.payload.comment.id), ['101', '103'])
  assert.equal(emitted[2].payload.comment.authorType, 'Bot')
})

test('an unparseable GitHub PR url skips comments with an error but still emits the PR', async () => {
  const { exec, calls } = fakeCli({
    'gh pr list': [ghPr({ url: 'https://codeup.example/mr/7', number: 7 })],
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(calls.length, 1, 'no comments API is attempted')
  assert.equal(result.links, 1)
  assert.equal(result.comments, 0)
  assert.equal(emitted.length, 1)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /cannot parse pull url https:\/\/codeup\.example\/mr\/7/)
  assert.equal(runtime.status.lastMrWatchError, result.errors[0])
})

test('empty comment bodies are skipped and the emitted payload stays far below 16 KiB', async () => {
  const huge = 'b'.repeat(20_000)
  const { exec } = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments?per_page=100': [
      { id: 1, body: 'hi', user: { login: 'alice', type: 'User' } },
      { id: 2, body: '', user: { login: 'bob', type: 'User' } },
      { id: 3, body: '   ', user: { login: 'carol', type: 'User' } },
    ],
    'gh api repos/o/r/pulls/7/comments?per_page=100': [{ id: 4, body: huge, user: { login: 'a'.repeat(500), type: 'User' } }],
    'gh api repos/o/r/pulls/7/reviews?per_page=100': [],
  })
  const { watch, emitted } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const result = await watch.scan()
  assert.equal(result.comments, 2)
  const long = emitted.find(event => event.payload.comment?.id === '4')
  assert.equal(long.payload.comment.body.length, 4000)
  assert.equal(long.payload.comment.author.length, 200)
  assert.ok(JSON.stringify(long.payload).length < 16 * 1024)
  assert.equal(emitted.some(event => event.payload.comment?.id === '2' || event.payload.comment?.id === '3'), false)
})

test('emit failures are recorded, never thrown out of scan, and do not stop the remaining work', async () => {
  const { exec } = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments?per_page=100': [{ id: 1, body: 'first', user: { login: 'alice' } }],
    'gh api repos/o/r/pulls/7/comments?per_page=100': [{ id: 2, body: 'second', user: { login: 'bob' } }],
    'gh api repos/o/r/pulls/7/reviews?per_page=100': [{ id: 3, body: 'third', user: { login: 'carol' } }],
  })
  let attempts = 0
  const emit = async () => { attempts += 1; if (attempts === 1) throw new Error('disk full'); return { duplicate: false } }
  const { watch, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec, emit })
  const result = await watch.scan()
  assert.equal(attempts, 4, 'one PR emit plus three comment category emits')
  assert.equal(result.links, 0)
  assert.equal(result.comments, 3)
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0], /emit pr: disk full/)
  assert.equal(runtime.status.lastMrWatchError, result.errors[0])
})

test('gt scan emits the Gitea PR and comment events with exact --no-input commands', async () => {
  const url = 'https://gitea.example/g/p/pulls/12'
  const { exec, calls } = fakeCli({
    'gt pr list': [{ number: 12, url, title: 'Gitea MR', state: 'open', head: 'baton/issue-a', head_sha: 'gt-sha-1' }],
    'gt pr comment list 12': [
      { id: 301, author: 'alice', body: 'general note', created_at: '2026-12-19T00:00:00Z' },
      { id: 302, author: { login: 'bob' }, body: '   ' },
    ],
    'gt pr review comments 12': [{ id: 303, author: { username: 'carol' }, body: 'inline note', path: 'a.js', line: 3 }],
    'gt pr review list 12': [{ id: 304, author: 'dave', state: 'APPROVED', body: 'looks good' }],
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf({ mrWatch: 'gt' })], mode: 'gt', exec })
  const result = await watch.scan()
  assert.deepEqual(result, { at: result.at, ok: true, provider: 'gt', issues: 1, links: 1, comments: 3, errors: [] })
  assert.equal(calls.length, 4)
  assert.deepEqual(calls[0], {
    file: 'gt',
    args: ['pr', 'list', '--head', 'baton/issue-a', '--state', 'all', '-L', '10', '--no-input', '--json', 'number,url,title,state,head,head_sha'],
    cwd: WORKSPACE,
    timeoutMs: 15_000,
  })
  assert.deepEqual(calls[1].args, ['pr', 'comment', 'list', '12', '-L', '100', '--no-input', '--json', 'id,author,body,created_at'])
  assert.deepEqual(calls[2].args, ['pr', 'review', 'comments', '12', '--no-input', '--json', 'id,path,line,body,author'])
  assert.deepEqual(calls[3].args, ['pr', 'review', 'list', '12', '--no-input', '--json', 'id,author,state,body'])
  assert.ok(calls.every(call => call.cwd === WORKSPACE && call.timeoutMs === 15_000))
  assert.equal(emitted.length, 4)
  assert.equal(emitted[0].dedupeKey, `mr-watch:pr:gt:${url}:gt-sha-1:open`)
  assert.equal(emitted[0].payload.branch, 'baton/issue-a')
  assert.equal(emitted[0].payload.sha, 'gt-sha-1')
  assert.equal(emitted[0].payload.issueId, 'issue-a')
  assert.deepEqual(emitted.slice(1).map(event => event.dedupeKey), [
    `mr-watch:comment:gt:${url}:301`,
    `mr-watch:comment:gt:${url}:303`,
    `mr-watch:comment:gt:${url}:304`,
  ])
  assert.deepEqual(emitted[1].payload.comment, { id: '301', body: 'general note', author: 'alice' })
  assert.deepEqual(emitted[2].payload.comment, { id: '303', body: 'inline note', author: 'carol' })
  assert.deepEqual(emitted[3].payload.comment, { id: '304', body: 'looks good', author: 'dave' })
  assert.equal(runtime.status.lastMrWatchError, undefined)
})

test('a pre-existing dedupe row suppresses the matching emit before calling emit', async () => {
  const { exec } = fakeCli({ 'gh pr list': [ghPr()], 'gh api ': [] })
  const dedupe = new Map([[`mr-watch:pr:gh:${PR_URL}:sha-1:open`, { seq: 4 }]])
  let emitCalls = 0
  const emit = async () => { emitCalls += 1; return { duplicate: false } }
  const { watch } = harness({ issues: [issueOf()], mode: 'gh', exec, emit, dedupe })
  const result = await watch.scan()
  assert.equal(emitCalls, 0)
  assert.equal(result.links, 0)
})

test('scan() returns the same in-flight promise and stop() prevents later scans and kicks', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const calls = []
  const exec = async (file, args, options) => {
    calls.push({ file, args, options })
    await gate
    return { stdout: '[]', stderr: '' }
  }
  const { watch, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const first = watch.scan()
  const second = watch.scan()
  assert.strictEqual(first, second)
  release()
  const result = await first
  assert.equal(result.issues, 1)
  assert.ok(runtime.status.lastMrWatch)

  watch.stop()
  const before = calls.length
  await watch.scan()
  assert.equal(calls.length, before, 'scan after stop returns without running')
  watch.kick()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(calls.length, before, 'kick after stop does nothing')
})

test('kick coalesces and start kicks once then stops cleanly', async () => {
  let runs = 0
  const exec = async () => { runs += 1; return { stdout: '[]', stderr: '' } }
  const { watch } = harness({ issues: [issueOf()], mode: 'gh', exec, config: { mrWatchIntervalMs: 1 } })
  watch.kick()
  watch.kick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(runs, 1, 'repeated kicks merge into one scan')
  watch.start()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(runs, 2, 'start kicks once, interval is clamped to at least 5s')
  watch.stop()
  watch.kick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(runs, 2, 'stop clears the timer and blocks new kicks')
})
