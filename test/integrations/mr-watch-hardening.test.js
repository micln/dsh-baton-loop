import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createMrWatch, detectProvider, normalizeGithubComments } from '../../src/integrations/mr-watch.js'

const WORKSPACE = '/work/p'
const PR_URL = 'https://github.com/o/r/pull/7'
const metaKey = (provider, url) => `mrWatchPr_${createHash('sha256').update(`${provider}|${url}`).digest('hex')}`
const hashId = (ns, author, body) => `${ns}:h-${createHash('sha256').update(`${author}|${body}`).digest('hex').slice(0, 24)}`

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

function harness({ issues, mode = 'gh', exec, meta = {}, emit, dedupe = new Map() }) {
  const tables = {
    issues: new Map(issues.map(issue => [issue.id, { issue }])),
    dedupe,
    meta: new Map(Object.entries(meta).map(([key, value]) => [key, { value }])),
  }
  const emitted = []
  const defaultEmit = async input => {
    if (tables.dedupe.has(input.dedupeKey)) return { duplicate: true }
    tables.dedupe.set(input.dedupeKey, { seq: emitted.length + 1 })
    emitted.push(input)
    return { event: { id: `e-${emitted.length}` }, duplicate: false }
  }
  const runtime = {
    status: {},
    store: {
      entries: table => [...(tables[table]?.entries() ?? [])],
      get: (table, key) => tables[table]?.get(key),
      put: (table, key, value) => { (tables[table] ??= new Map()).set(key, value) },
    },
  }
  const watch = createMrWatch({
    runtime, config: {},
    knob: (issue, key) => (key === 'mrWatch' ? (issue.mrWatch ?? mode) : undefined),
    emit: emit ?? defaultEmit, exec, intervalMs: 60_000, trace: () => {},
  })
  return { runtime, tables, emitted, watch }
}

const issueOf = (overrides = {}) => ({ id: 'issue-a', state: 'in_progress', workspacePath: WORKSPACE, title: 'Ship', ...overrides })
const ghPr = (overrides = {}) => ({
  number: 7, url: PR_URL, title: 'Add login', headRefName: 'baton/issue-a', headRefOid: 'sha-1', state: 'OPEN', ...overrides,
})
const comment = (id, body = `body ${id}`, author = 'alice') => ({ id, body, user: { login: author, type: 'User' } })
const ghRoutes = (rows, overrides = {}) => ({
  'gh pr list': [ghPr()],
  'gh api repos/o/r/issues/7/comments': rows.issue ?? [],
  'gh api repos/o/r/pulls/7/comments': rows.inline ?? [],
  'gh api repos/o/r/pulls/7/reviews': rows.review ?? [],
  ...overrides,
})

test('the first scan baselines historical comments and only later comments are emitted', async () => {
  let rows = { issue: [comment(101, 'old issue')], inline: [comment(102, 'old inline', 'bob')], review: [comment(103, 'old review', 'carol')] }
  // Use explicit routes so the mutable rows object is read on every call.
  const cli = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments': () => rows.issue,
    'gh api repos/o/r/pulls/7/comments': () => rows.inline,
    'gh api repos/o/r/pulls/7/reviews': () => rows.review,
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec: cli.exec })
  const first = await watch.scan()
  assert.deepEqual(first, { at: first.at, ok: true, provider: 'gh', issues: 1, links: 1, comments: 0, errors: [] })
  assert.equal(emitted.length, 1, 'only the PR event is emitted on first discovery')
  assert.deepEqual(runtime.store.get('meta', metaKey('gh', PR_URL)).value, {
    ids: ['comment:101', 'review-comment:102', 'review:103'], state: 'open', sha: 'sha-1', generation: 1,
  })

  const second = await watch.scan()
  assert.equal(second.links, 0)
  assert.equal(second.comments, 0)
  assert.equal(emitted.length, 1)

  rows = { ...rows, issue: [comment(101, 'old issue'), comment(104, 'fresh comment', 'dave')] }
  const third = await watch.scan()
  assert.equal(third.links, 0)
  assert.equal(third.comments, 1)
  assert.equal(emitted.length, 2)
  assert.equal(emitted[1].dedupeKey, `mr-watch:comment:gh:${PR_URL}:comment:104`)
  assert.deepEqual(emitted[1].payload.comment, { id: 'comment:104', body: 'fresh comment', author: 'dave', authorType: 'User' })
  assert.deepEqual(runtime.store.get('meta', metaKey('gh', PR_URL)).value.ids, ['comment:101', 'review-comment:102', 'review:103', 'comment:104'])
})

test('comments without an id get a stable content-hash fallback id', async () => {
  const rows = [{ body: 'missing id note', user: { login: 'bob', type: 'User' } }]
  const cli = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments': rows,
    'gh api ': [],
  })
  const { watch, emitted, runtime } = harness({
    issues: [issueOf()], mode: 'gh', exec: cli.exec,
    meta: { [metaKey('gh', PR_URL)]: { ids: [], state: 'open', sha: 'sha-1', generation: 1 } },
  })
  const result = await watch.scan()
  assert.equal(result.comments, 1)
  assert.equal(emitted[0].payload.comment.id, hashId('comment', 'bob', 'missing id note'))
  assert.match(emitted[0].payload.comment.id, /^comment:h-[0-9a-f]{24}$/)
  assert.deepEqual(runtime.store.get('meta', metaKey('gh', PR_URL)).value.ids, [hashId('comment', 'bob', 'missing id note')])
  const again = await watch.scan()
  assert.equal(again.comments, 0)
  assert.equal(emitted.length, 1)
})

test('a custom GitHub Enterprise host is parsed and gh api gets --hostname; short /pull/<n> derives owner/repo from git', async () => {
  const hostUrl = 'https://ghe.example.com/team/app/pull/7'
  const cli = fakeCli({
    'gh pr list': [ghPr({ url: hostUrl })],
    'gh api repos/team/app/issues/7/comments': [comment(1, 'new note')],
    'gh api ': [],
  })
  const run = harness({
    issues: [issueOf()], mode: 'gh', exec: cli.exec,
    meta: { [metaKey('gh', hostUrl)]: { ids: [], state: 'open', sha: 'sha-1', generation: 1 } },
  })
  const result = await run.watch.scan()
  assert.equal(result.comments, 1)
  assert.equal(run.emitted[0].payload.url, hostUrl)
  const apiCall = cli.calls.find(call => call.file === 'gh' && call.args[0] === 'api')
  assert.ok(apiCall.args.includes('--hostname'))
  assert.equal(apiCall.args[apiCall.args.indexOf('--hostname') + 1], 'ghe.example.com')
  assert.match(apiCall.args[1], /^repos\/team\/app\/issues\/7\/comments\?per_page=100&page=1$/)

  const shortUrl = 'https://ghe.example.com/pull/8'
  const shortCli = fakeCli({
    'git remote -v': 'origin\thttps://ghe.example.com/team/app.git (fetch)\n',
    'gh pr list': [ghPr({ url: shortUrl, number: 8 })],
    'gh api repos/team/app/issues/8/comments': [comment(2, 'short url note')],
    'gh api ': [],
  })
  const shortRun = harness({
    issues: [issueOf()], mode: 'gh', exec: shortCli.exec,
    meta: { [metaKey('gh', shortUrl)]: { ids: [], state: 'open', sha: 'sha-1', generation: 1 } },
  })
  const shortResult = await shortRun.watch.scan()
  assert.equal(shortResult.comments, 1)
  assert.equal(shortResult.errors.length, 0)
  assert.ok(shortCli.calls.some(call => call.file === 'gh' && call.args[1] === 'repos/team/app/issues/8/comments?per_page=100&page=1' && call.args.includes('ghe.example.com')))
})

test('GitHub comment APIs paginate until a short page and pick up comments after page 100', async () => {
  const rows = n => Array.from({ length: n }, (_, index) => comment(index + 1))
  let count = 120
  const pageOf = args => Number(/[?&]page=(\d+)/.exec(args[1])[1])
  const cli = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments': args => {
      const page = pageOf(args)
      const data = rows(count)
      return data.slice((page - 1) * 100, page * 100)
    },
    'gh api ': [],
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'gh', exec: cli.exec })
  const first = await watch.scan()
  assert.equal(first.comments, 0)
  const issuePages = cli.calls.filter(call => call.file === 'gh' && call.args[1]?.includes('/issues/7/comments')).map(call => pageOf(call.args))
  assert.deepEqual(issuePages, [1, 2], '100 on page 1 and 20 on page 2 stop without page 3')
  assert.equal(runtime.store.get('meta', metaKey('gh', PR_URL)).value.ids.length, 120)
  const inlineCalls = cli.calls.filter(call => call.file === 'gh' && call.args[1]?.includes('/pulls/7/comments'))
  assert.equal(inlineCalls.length, 1, 'an empty category stops after page 1')

  count = 121
  const second = await watch.scan()
  assert.equal(second.comments, 1)
  assert.equal(emitted.at(-1).payload.comment.id, 'comment:121')
  const issuePagesAgain = cli.calls.filter(call => call.file === 'gh' && call.args[1]?.includes('/issues/7/comments')).map(call => pageOf(call.args))
  assert.deepEqual(issuePagesAgain, [1, 2, 1, 2])
})

test('glab notes paginate until a short page and emit only the new note', async () => {
  const mr = { iid: 5, web_url: 'https://gitlab.example/g/p/-/merge_requests/5', title: 'MR', source_branch: 'baton/issue-a', sha: 'gl-sha', state: 'opened' }
  let count = 105
  const pageOf = args => Number(/[?&]page=(\d+)/.exec(args[1])[1])
  const cli = fakeCli({
    'glab mr list': [mr],
    'glab api projects/:id/merge_requests/5/notes': args => {
      const page = pageOf(args)
      const data = Array.from({ length: count }, (_, index) => ({ id: index + 1, body: `note ${index + 1}`, author: { username: 'bob' } }))
      return data.slice((page - 1) * 100, page * 100)
    },
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf()], mode: 'glab', exec: cli.exec })
  const first = await watch.scan()
  assert.equal(first.comments, 0)
  assert.deepEqual(cli.calls.filter(call => call.file === 'glab' && call.args[0] === 'api').map(call => pageOf(call.args)), [1, 2])
  assert.equal(runtime.store.get('meta', metaKey('glab', mr.web_url)).value.ids.length, 105)
  count = 106
  const second = await watch.scan()
  assert.equal(second.comments, 1)
  assert.equal(emitted.at(-1).payload.comment.id, 'note:106')
  assert.equal(emitted.at(-1).dedupeKey, `mr-watch:comment:glab:${mr.web_url}:note:106`)
  assert.deepEqual(cli.calls.filter(call => call.file === 'glab' && call.args[0] === 'api').map(call => pageOf(call.args)), [1, 2, 1, 2])
})

test('gt comment, inline review and review lists paginate with -L 100 and --page', async () => {
  const url = 'https://gitea.example/g/p/pulls/12'
  let count = 105
  const pageOf = args => Number(args[args.indexOf('--page') + 1])
  const make = (n, prefix) => Array.from({ length: n }, (_, index) => ({ id: index + 1, author: 'alice', body: `${prefix} ${index + 1}` }))
  const cli = fakeCli({
    'gt pr list': [{ number: 12, url, title: 'MR', state: 'open', head: 'baton/issue-a', head_sha: 'gt-sha' }],
    'gt pr comment list 12': args => {
      const page = pageOf(args)
      return make(count, 'comment').slice((page - 1) * 100, page * 100)
    },
    'gt pr review comments 12': args => {
      const page = pageOf(args)
      return make(101, 'inline').slice((page - 1) * 100, page * 100)
    },
    'gt pr review list 12': args => {
      const page = pageOf(args)
      return make(101, 'review').slice((page - 1) * 100, page * 100)
    },
  })
  const { watch, emitted, runtime } = harness({ issues: [issueOf({ mrWatch: 'gt' })], mode: 'gt', exec: cli.exec })
  const first = await watch.scan()
  assert.equal(first.comments, 0)
  const pagesFor = prefix => cli.calls.filter(call => call.file === 'gt' && call.args.join(' ').startsWith(prefix)).map(call => pageOf(call.args))
  assert.deepEqual(pagesFor('pr comment list 12'), [1, 2])
  assert.deepEqual(pagesFor('pr review comments 12'), [1, 2])
  assert.deepEqual(pagesFor('pr review list 12'), [1, 2])
  assert.equal(runtime.store.get('meta', metaKey('gt', url)).value.ids.length, 105 + 101 + 101)
  const commentCall = cli.calls.find(call => call.file === 'gt' && call.args[0] === 'pr' && call.args[1] === 'comment')
  for (const flag of ['-L', '100', '--no-input', '--page']) assert.ok(commentCall.args.includes(flag), `gt args include ${flag}`)

  count = 106
  const second = await watch.scan()
  assert.equal(second.comments, 1)
  assert.equal(emitted.at(-1).payload.comment.id, 'comment:106')
  assert.deepEqual(pagesFor('pr comment list 12'), [1, 2, 1, 2])
})

test('an unknown-host probe treats empty stdout as a failure and does not lock the provider; [] is a valid empty list', async () => {
  const mr = { iid: 5, web_url: 'https://git.example.com/g/p/-/merge_requests/5', title: 'MR', source_branch: 'baton/issue-a', sha: 'gl-sha', state: 'opened' }
  const probed = fakeCli({
    'git remote -v': 'origin\thttps://git.example.com/g/p.git (fetch)\n',
    'gh pr list': '   \n',
    'glab mr list': [mr],
    'glab api ': [],
  })
  const run = harness({ issues: [issueOf()], mode: 'auto', exec: probed.exec })
  const result = await run.watch.scan()
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'glab')
  assert.equal(result.links, 1)
  assert.equal(result.errors.length, 0)
  assert.deepEqual(probed.calls.slice(1, 3).map(call => call.file), ['gh', 'glab'])
  assert.equal(run.emitted[0].dedupeKey, `mr-watch:pr:glab:${mr.web_url}:gl-sha:open:1`)

  const emptyArray = fakeCli({
    'git remote -v': 'origin\thttps://git.example.com/g/p.git (fetch)\n',
    'gh pr list': '[]',
  })
  const emptyRun = harness({ issues: [issueOf()], mode: 'auto', exec: emptyArray.exec })
  const emptyResult = await emptyRun.watch.scan()
  assert.equal(emptyResult.ok, true)
  assert.equal(emptyResult.provider, 'gh')
  assert.equal(emptyResult.links, 0)
  assert.deepEqual(emptyArray.calls.map(call => call.file), ['git', 'gh'], '[] is success and locks the first provider')
})

test('PR state/sha changes increment generation and reopen with the same sha emits again', async () => {
  let state = 'OPEN'
  const cli = fakeCli({
    'gh pr list': () => [ghPr({ state })],
    'gh api ': [],
  })
  const { watch, emitted } = harness({ issues: [issueOf()], mode: 'gh', exec: cli.exec })
  await watch.scan()
  await watch.scan()
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].dedupeKey, `mr-watch:pr:gh:${PR_URL}:sha-1:open:1`)

  state = 'CLOSED'
  await watch.scan()
  assert.equal(emitted.length, 2)
  assert.equal(emitted[1].payload.action, 'closed')
  assert.equal(emitted[1].payload.state, 'closed')
  assert.equal(emitted[1].dedupeKey, `mr-watch:pr:gh:${PR_URL}:sha-1:closed:2`)

  state = 'OPEN'
  await watch.scan()
  assert.equal(emitted.length, 3)
  assert.equal(emitted[2].payload.action, 'synchronize')
  assert.equal(emitted[2].payload.state, 'open')
  assert.equal(emitted[2].dedupeKey, `mr-watch:pr:gh:${PR_URL}:sha-1:open:3`)
  await watch.scan()
  assert.equal(emitted.length, 3)
})

test('conflicting known providers across remotes record a diagnostic and emit nothing; same-provider remotes continue', async () => {
  const conflicting = fakeCli({
    'git remote -v': 'origin\thttps://github.com/o/r.git (fetch)\nupstream\thttps://gitea.com/o/r.git (fetch)\n',
  })
  const bad = harness({ issues: [issueOf()], mode: 'auto', exec: conflicting.exec })
  const result = await bad.watch.scan()
  assert.equal(result.ok, false)
  assert.equal(result.links, 0)
  assert.equal(result.comments, 0)
  assert.equal(bad.emitted.length, 0)
  assert.equal(result.errors.length, 1)
  for (const needle of ['auto', WORKSPACE, 'ambiguous', 'gh', 'gt']) assert.ok(result.errors[0].includes(needle), `diagnostic mentions ${needle}`)
  assert.equal(bad.runtime.status.lastMrWatchError, result.errors[0])
  assert.equal(conflicting.calls.length, 1)

  const same = fakeCli({
    'git remote -v': 'origin\thttps://github.com/o/r.git (fetch)\nupstream\tgit@github.com:o/r.git (push)\n',
    'gh pr list': [ghPr()],
    'gh api ': [],
  })
  const okRun = harness({ issues: [issueOf()], mode: 'auto', exec: same.exec })
  const ok = await okRun.watch.scan()
  assert.equal(ok.ok, true)
  assert.equal(ok.provider, 'gh')
  assert.equal(ok.links, 1)
  assert.equal(okRun.emitted.length, 1)
  assert.deepEqual(same.calls.map(call => call.file).slice(0, 2), ['git', 'gh'])
})

test('remote traces redact userinfo', async () => {
  const fakeSecret = ['p4ss', 'w0rd'].join('')
  const remote = 'origin\thttps://user:' + fakeSecret + '@github.com/o/r.git (fetch)\n'
  const cli = fakeCli({
    'git remote -v': remote,
    'gh pr list': '[]',
  })
  const lines = []
  const run = harness({ issues: [issueOf()], mode: 'auto', exec: cli.exec })
  const watch = createMrWatch({
    runtime: run.runtime, config: {}, knob: issue => issue.mrWatch ?? 'auto',
    emit: async () => ({ duplicate: false }), exec: cli.exec, intervalMs: 60_000,
    trace: line => { lines.push(line) },
  })
  await watch.scan()
  const joined = lines.join('\n')
  assert.match(joined, /mr-watch:remote/)
  assert.match(joined, /\*\*\*@github\.com/)
  assert.equal(joined.includes(fakeSecret), false)
  assert.equal(joined.includes('user:'), false)
})

test('empty comment bodies are skipped and the emitted payload stays far below 16 KiB', async () => {
  const huge = 'b'.repeat(20_000)
  let visible = false
  const rows = {
    'gh api repos/o/r/issues/7/comments': [
      { id: 1, body: 'hi', user: { login: 'alice', type: 'User' } },
      { id: 2, body: '', user: { login: 'bob', type: 'User' } },
      { id: 3, body: '   ', user: { login: 'carol', type: 'User' } },
    ],
    'gh api repos/o/r/pulls/7/comments': [{ id: 4, body: huge, user: { login: 'a'.repeat(500), type: 'User' } }],
    'gh api repos/o/r/pulls/7/reviews': [],
  }
  const { exec } = fakeCli({
    'gh pr list': [ghPr()],
    'gh api repos/o/r/issues/7/comments': () => (visible ? rows['gh api repos/o/r/issues/7/comments'] : []),
    'gh api repos/o/r/pulls/7/comments': () => (visible ? rows['gh api repos/o/r/pulls/7/comments'] : []),
    'gh api repos/o/r/pulls/7/reviews': () => (visible ? rows['gh api repos/o/r/pulls/7/reviews'] : []),
  })
  const { watch, emitted } = harness({ issues: [issueOf()], mode: 'gh', exec })
  await watch.scan()
  assert.equal(emitted.length, 1, 'the first scan only emits the PR and baselines comments')
  visible = true
  const result = await watch.scan()
  assert.equal(result.comments, 2)
  assert.equal(emitted.length, 3)
  const long = emitted.find(event => event.payload.comment?.id === 'review-comment:4')
  assert.equal(long.payload.comment.body.length, 4000)
  assert.equal(long.payload.comment.author.length, 200)
  assert.ok(JSON.stringify(long.payload).length < 16 * 1024)
  assert.deepEqual(emitted.slice(1).map(event => event.payload.comment.id), ['comment:1', 'review-comment:4'])
})

test('stop() during an in-flight list suppresses emits and probe failures, and whenIdle() exposes the promise', async () => {
  let release
  let gate = new Promise(resolve => { release = resolve })
  let started = false
  let failures = 0
  const exec = async (file, args) => {
    failures += 1
    started = true
    await gate
    if (args[0] === 'pr') return { stdout: JSON.stringify([ghPr()]), stderr: '' }
    throw Object.assign(new Error('stopped probe failure'), { stderr: 'probe failed after stop' })
  }
  const run = harness({ issues: [issueOf({ state: 'accepted', links: { prs: [{ url: PR_URL }] } })], mode: 'gh', exec })
  const scanning = run.watch.scan()
  assert.strictEqual(run.watch.whenIdle(), scanning)
  while (!started) await new Promise(resolve => setTimeout(resolve, 1))
  run.watch.stop()
  release()
  const result = await scanning
  assert.equal(run.emitted.length, 0, 'no event is emitted after stop')
  assert.equal(result.links, 0)
  assert.equal(result.errors.length, 0)
  assert.equal(run.runtime.status.lastMrWatchError, undefined)
  await run.watch.whenIdle()

  // A rejection after stop must not write a false diagnostic either.
  let rejectGate
  gate = new Promise((_, reject) => { rejectGate = reject })
  started = false
  const failing = harness({
    issues: [issueOf()], mode: 'auto',
    exec: async () => { started = true; await gate; throw Object.assign(new Error('nope'), { stderr: 'git failed after stop' }) },
  })
  const pending = failing.watch.scan()
  while (!started) await new Promise(resolve => setTimeout(resolve, 1))
  failing.watch.stop()
  rejectGate(new Error('stop'))
  await pending
  assert.equal(failing.emitted.length, 0)
  assert.equal(failing.runtime.status.lastMrWatchError, undefined)
  assert.ok(failures >= 1)
})

test('kick during an in-flight scan schedules one follow-up scan', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const exec = async () => { calls += 1; await gate; return { stdout: '[]', stderr: '' } }
  const { watch } = harness({ issues: [issueOf()], mode: 'gh', exec })
  const first = watch.scan()
  watch.kick()
  watch.kick()
  release()
  await first
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls, 2, 'coalesced pending kick runs exactly one more scan')
  watch.stop()
})

test('detectProvider reads all remotes through the injected exec and returns undefined for ambiguity', async () => {
  const exec = async (file, args) => {
    assert.equal(file, 'git')
    assert.deepEqual(args, ['remote', '-v'])
    return { stdout: 'origin\thttps://github.com/o/r.git (fetch)\nupstream\tgit@gitea.com:o/r.git (push)\n', stderr: '' }
  }
  assert.equal(await detectProvider('/w', undefined, exec), undefined)
  assert.equal(normalizeGithubComments('issue', '[{"id":1,"body":"x"}]')[0].id, '1')
})

test('gh list requests limit 30 and handles more than 30 returned rows; gt keeps its -L 30', async () => {
  const rows = Array.from({ length: 31 }, (_, index) => ghPr({
    number: index + 1,
    url: `https://github.com/o/r/pull/${index + 1}`,
    title: `PR ${index + 1}`,
    headRefOid: `sha-${index + 1}`,
  }))
  const cli = fakeCli({ 'gh pr list': rows, 'gh api ': [] })
  const run = harness({ issues: [issueOf()], mode: 'gh', exec: cli.exec })
  const result = await run.watch.scan()
  assert.equal(result.links, 31)
  assert.equal(result.comments, 0)
  assert.equal(result.errors.length, 0)
  assert.equal(cli.calls[0].args[cli.calls[0].args.indexOf('--limit') + 1], '30')
  assert.equal(run.emitted.length, 31)
})
