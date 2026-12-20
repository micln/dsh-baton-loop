import assert from 'node:assert/strict'
import test from 'node:test'
import { client, memoryStorage } from '../helpers/wire-fixture.js'

test('the panel reducer only opens, closes, and selects', () => {
  const state = { open: false, issueId: null }
  assert.equal(client.core.reduceUi(state, { type: 'open' }).open, true)
  assert.equal(client.core.reduceUi({ open: true }, { type: 'close' }).open, false)
  assert.equal(client.core.reduceUi(state, { type: 'select', issueId: 'issue-1' }).issueId, 'issue-1')
  assert.deepEqual(client.core.reduceUi(state, { type: 'unknown' }), state)
})

test('every state chip but "accepted" counts the rows it opens', () => {
  const issues = [
    { id: 'i1', state: 'pool', title: 'pooled' },
    { id: 'i2', state: 'open', title: 'legacy open' },
    { id: 'i3', state: 'ready', title: 'queued' },
    { id: 'i4', state: 'in_progress', title: 'working', leadSessionId: 's-live' },
    { id: 'i5', state: 'blocked', title: 'stuck' },
    { id: 'i6', state: 'awaiting_acceptance', title: 'review me' },
    { id: 'i7', state: 'accepted', title: 'accepted' },
    { id: 'i8', state: 'done', title: 'legacy done' },
    { id: 'i9', state: 'closed', title: 'closed' },
  ]
  const agents = [{ sessionId: 's-live', status: 'running' }]
  const counts = client.core.filterCounts(issues, new Map([['i5', 'blocked'], ['i6', 'review']]))
  assert.deepEqual(counts, { all: 9, needs_me: 2, pool: 2, ready: 1, active: 2, review: 1, done: 3 })
  assert.deepEqual(client.core.COUNTED_CHIPS, ['all', 'needs_me', 'pool', 'ready', 'active', 'review'])
  assert.ok(!client.core.COUNTED_CHIPS.includes('done'), 'accepted chips stay unnumbered')
  for (const chip of [...client.core.COUNTED_CHIPS, 'done']) {
    const { visible } = client.core.visibleOf({ issues, agents, filter: chip, query: '' })
    assert.equal(visible.length, counts[chip], `the ${chip} chip must count what it shows`)
  }
  // The number answers "how many are in this state", so a search narrows the
  // list without rewriting the other chips.
  const searched = client.core.visibleOf({ issues, agents, filter: 'all', query: 'working' })
  assert.equal(searched.visible.length, 1)
  assert.equal(client.core.filterCounts(searched.visible, new Map()).all, 1)
})

test('the resizable split keeps both panes usable', () => {
  assert.equal(client.core.clampListWidth(500, 1000), 500)
  assert.equal(client.core.clampListWidth(10, 1000), 240, 'the list cannot collapse')
  assert.equal(client.core.clampListWidth(990, 1000), 760, 'the detail cannot collapse')
  assert.equal(client.core.clampListWidth(320, 400), 200, 'a narrow page splits evenly')
  assert.equal(client.core.clampListWidth(500, 0), 500, 'no measurement keeps the request')
  assert.equal(client.core.clampListWidth(null, 1000), null, 'no stored width means the stylesheet default')
  assert.equal(client.core.clampListWidth(undefined, 1000), null)
  assert.equal(client.core.clampListWidth('nope', 1000), null)
})

test('issue rows repeat the project only while no project is selected', () => {
  assert.equal(client.core.showsProjectLabel({}), true, 'no filter = all projects')
  assert.equal(client.core.showsProjectLabel({ project: '' }), true, 'the "all projects" option')
  assert.equal(client.core.showsProjectLabel({ project: 'workspace:abc' }), false, 'a selected project needs no per-row label')
})

test('the footer holds one input while the verdict is pending', () => {
  assert.equal(client.core.showsCommentBox(undefined), true, 'no selection, nothing to hide')
  assert.equal(client.core.showsCommentBox({ state: 'in_progress' }), true, 'working requirements keep the comment box')
  assert.equal(client.core.showsCommentBox({ state: 'blocked' }), true, 'a blocked requirement still needs a way to talk')
  assert.equal(client.core.showsCommentBox({ state: 'awaiting_acceptance' }), false, 'the review card is the only input')
  assert.equal(client.core.showsCommentBox({ state: 'accepted' }), true, 'after the verdict the comment box is back')
})

test('project chips never repeat the project already on the trigger', () => {
  assert.deepEqual(client.core.otherRecentProjects(['a', 'b'], 'a'), ['b'], 'the selected project is on the trigger, not in the chips')
  assert.deepEqual(client.core.otherRecentProjects(['a', 'b'], ''), ['a', 'b'], '"all projects" hides nothing')
  assert.deepEqual(client.core.otherRecentProjects(['a', 'b'], 'c'), ['a', 'b'], 'an unrelated selection leaves the row alone')
  assert.deepEqual(client.core.otherRecentProjects(undefined, 'a'), [], 'no stored chips is an empty row')
  assert.deepEqual(client.core.otherRecentProjects(['', 'a', 3], 'b'), ['a'], 'junk entries are dropped')
})

test('the review card offers reject only once there is a note', () => {
  assert.deepEqual(client.core.reviewButtons(''), ['accept'], 'accepting needs no note')
  assert.deepEqual(client.core.reviewButtons('   '), ['accept'], 'whitespace is not a note')
  assert.deepEqual(client.core.reviewButtons(undefined), ['accept'], 'an untyped draft is still empty')
  assert.deepEqual(client.core.reviewButtons('按钮位置不对'), ['reject', 'accept'], 'typing a reason adds the reject button')
})


test('recent projects stay pinned in the toolbar, newest first', () => {
  assert.deepEqual(client.core.pushRecentProject([], 'a'), ['a'])
  assert.deepEqual(client.core.pushRecentProject(['a', 'b'], 'c'), ['c', 'a', 'b'])
  assert.deepEqual(client.core.pushRecentProject(['a', 'b', 'c'], 'b'), ['b', 'a', 'c'], 're-picking moves to the front')
  assert.deepEqual(client.core.pushRecentProject(['a', 'b', 'c'], 'd'), ['d', 'a', 'b'], 'only three stay pinned')
  assert.deepEqual(client.core.pushRecentProject(['a'], ''), ['a'], 'all-projects is not a recent project')
  assert.deepEqual(client.core.pushRecentProject(null, 'a'), ['a'])

  const storage = memoryStorage({ [client.core.RECENT_PROJECTS_KEY]: JSON.stringify(['x', '', 3, 'y', 'z', 'w']) })
  assert.deepEqual(client.core.readRecentProjects(storage), ['x', 'y', 'z'], 'bad entries are dropped and the list is capped')
  client.core.persistRecentProjects(storage, ['m', 'n'])
  assert.deepEqual(client.core.readRecentProjects(storage), ['m', 'n'])

  const broken = memoryStorage({ [client.core.RECENT_PROJECTS_KEY]: '{oops' })
  assert.deepEqual(client.core.readRecentProjects(broken), [], 'corrupt JSON reads as no history')
  assert.deepEqual(client.core.readRecentProjects(undefined), [])
})

test('the project filter survives a reload', () => {
  const storage = memoryStorage()
  assert.equal(client.core.readProject(storage), '', 'no stored filter means all projects')
  client.core.persistProject(storage, 'p1')
  assert.equal(client.core.readProject(storage), 'p1')
  client.core.persistProject(storage, '')
  assert.equal(storage.getItem(client.core.PROJECT_KEY), null, 'all projects clears the stored filter')
  assert.equal(client.core.readProject(memoryStorage({ [client.core.PROJECT_KEY]: 42 })), '')
  assert.equal(client.core.readProject(undefined), '')
})

test('filter and search survive reload and invalid values fall back', () => {
  const storage = memoryStorage()
  assert.deepEqual(client.core.readFilter(storage), { filter: 'all', query: '' })
  client.core.persistFilter(storage, { filter: 'active', query: '中文 test' })
  assert.deepEqual(client.core.readFilter(storage), { filter: 'active', query: '中文 test' })
  globalThis.window.localStorage = storage
  const store = client.core.createPanelStore()
  assert.equal(store.get().filter, 'active')
  assert.equal(store.get().query, '中文 test')
  store.set({ query: 'new' })
  assert.equal(client.core.readFilter(storage).query, 'new')
  client.core.persistFilter(storage, { filter: 'all', query: '' })
  assert.equal(storage.getItem(client.core.FILTER_KEY), null)
  assert.deepEqual(client.core.readFilter(memoryStorage({ [client.core.FILTER_KEY]: '{bad' })), { filter: 'all', query: '' })
  assert.deepEqual(client.core.readFilter(memoryStorage({ [client.core.FILTER_KEY]: '{"filter":"bad","query":7}' })), { filter: 'all', query: '' })
  delete globalThis.window.localStorage
})

test('unsent comments and review notes survive a reload, per requirement', () => {
  const storage = memoryStorage()
  assert.deepEqual(client.core.readDrafts(storage), {})
  let drafts = client.core.writeDraft({}, 'iss-a', 'c', 'hello')
  drafts = client.core.writeDraft(drafts, 'iss-a', 'r', 'note')
  assert.deepEqual(drafts['iss-a'], { c: 'hello', r: 'note' })
  drafts = client.core.writeDraft(drafts, 'iss-b', 'c', 'other')
  assert.deepEqual(Object.keys(drafts).sort(), ['iss-a', 'iss-b'], 'drafts never leak between requirements')
  client.core.persistDrafts(storage, drafts)
  assert.deepEqual(client.core.readDrafts(storage), drafts)
  drafts = client.core.writeDraft(drafts, 'iss-a', 'c', '')
  drafts = client.core.writeDraft(drafts, 'iss-a', 'r', '')
  assert.equal(drafts['iss-a'], undefined, 'emptying both fields drops the entry')
  const bad = memoryStorage({ [client.core.DRAFTS_KEY]: '{"x":{"c":7,"r":"keep"},"y":"no","z":{"c":"","r":""}}' })
  assert.deepEqual(client.core.readDrafts(bad), { x: { c: '', r: 'keep' } }, 'bad entries are dropped, good fields kept')
  assert.deepEqual(client.core.readDrafts(memoryStorage({ [client.core.DRAFTS_KEY]: '[1,2]' })), {})
  client.core.persistDrafts(storage, {})
  assert.equal(storage.getItem(client.core.DRAFTS_KEY), null, 'no drafts clears the stored map')
  assert.deepEqual(client.core.readDrafts(undefined), {})
})

test('typing survives the bundle being replaced under the user', () => {
  // The client bundle is swapped whenever the host (or a sibling agent editing
  // this plugin) touches it. Anything half-typed must come back.
  const storage = memoryStorage()

  assert.deepEqual(client.core.readCompose(storage), { composing: false, title: '', body: '', workspace: '', assignee: '', criteria: '' })
  client.core.persistCompose(storage, { composing: true, newTitle: '标题', newBody: '正文', newWorkspace: 'ws-1', newAssignee: 'dev' })
  assert.deepEqual(client.core.readCompose(storage), { composing: true, title: '标题', body: '正文', workspace: 'ws-1', assignee: 'dev', criteria: '' })
  client.core.persistCompose(storage, { composing: true, newTitle: '标题', newWorktree: false })
  assert.equal(client.core.readCompose(storage).worktree, false, 'an explicit worktree toggle survives an HMR draft')
  client.core.persistCompose(storage, { composing: true, newTitle: '标题', newWorktree: true })
  assert.equal(client.core.readCompose(storage).worktree, true)
  client.core.persistCompose(storage, { composing: true, newTitle: '标题' })
  assert.equal('worktree' in client.core.readCompose(storage), false, 'no toggle keeps the old draft shape')
  client.core.persistCompose(storage, { composing: false, newTitle: '', newBody: '' })
  assert.notEqual(storage.getItem(client.core.COMPOSE_KEY), null, 'a stale empty form never erases what the user typed')
  client.core.persistCompose(storage, undefined, true)
  assert.equal(storage.getItem(client.core.COMPOSE_KEY), null, 'only an explicit close or submit clears it')
  assert.equal(client.core.readCompose(memoryStorage({ [client.core.COMPOSE_KEY]: '"x"' })).title, '')
  assert.equal(client.core.readCompose(undefined).composing, false)

  assert.deepEqual(client.core.readSelection(storage), { issueId: null, tab: 'req' })
  client.core.persistSelection(storage, { issueId: 'iss-7', tab: 'roles' })
  assert.deepEqual(client.core.readSelection(storage), { issueId: 'iss-7', tab: 'roles' })
  client.core.persistSelection(storage, { issueId: null, tab: 'req' })
  assert.equal(storage.getItem(client.core.SELECTION_KEY), null, 'the default view stores nothing')
  assert.deepEqual(client.core.readSelection(memoryStorage({ [client.core.SELECTION_KEY]: '{"issueId":7,"tab":"bogus"}' })), { issueId: null, tab: 'req' })
  client.core.persistSelection(storage, { issueId: 'iss-7', tab: 'settings' })
  assert.deepEqual(client.core.readSelection(storage), { issueId: 'iss-7', tab: 'settings' }, 'the settings tab survives a reload')
  assert.equal(client.core.tabOf('settings'), 'settings')
  assert.deepEqual(
    client.core.settingsFormValues({ agentLoadDefault: 3, maxDepth: 4 }, { agentLoadDefault: 5 }, 'project'),
    { agentLoadDefault: '5', maxDepth: '4' },
    'a project form shows its override on top of the global layer',
  )
  const globalLayer = { agentLoadDefault: 3, maxDepth: 4 }
  const projectLayer = { values: { agentLoadDefault: 5 } }
  assert.equal(client.core.settingsOverridden(globalLayer, projectLayer, 'agentLoadDefault', { agentLoadDefault: '5' }), true, 'a stored value that differs from global is custom')
  assert.equal(client.core.settingsOverridden(globalLayer, projectLayer, 'agentLoadDefault', { agentLoadDefault: '3' }), false, 'typing the global value back drops the custom state on save')
  assert.equal(client.core.settingsOverridden(globalLayer, projectLayer, 'maxDepth', { maxDepth: '9' }), false, 'a field the project file does not hold always inherits')
  assert.equal(client.core.settingsOverridden(globalLayer, null, 'agentLoadDefault', { agentLoadDefault: '5' }), false, 'the global layer has no overrides')

  assert.equal(client.core.readRoleDraft(storage), null)
  client.core.persistRoleDraft(storage, { id: 'dev', name: '开发', avatar: '🛠', prompt: '做开发', allow: ['a', 7, 'b'], deny: [], model: 'm', load: 2 })
  assert.deepEqual(client.core.readRoleDraft(storage), { id: 'dev', name: '开发', avatar: '🛠', prompt: '做开发', allow: ['a', 'b'], deny: [], mcp: null, skills: null, model: 'm', load: 2, scope: 'global', workspace: '', disabled: false })
  client.core.persistRoleDraft(storage, { id: '', name: '', prompt: '', allow: [], deny: [], load: 3 })
  assert.equal(client.core.readRoleDraft(storage).name, '开发', 'a stale empty draft cannot erase another copy')
  client.core.persistRoleDraft(storage, null)
  assert.equal(client.core.readRoleDraft(storage).name, '开发', 'an absent draft is not an explicit clear')
  client.core.persistRoleDraft(storage, null, true)
  assert.equal(storage.getItem(client.core.ROLE_DRAFT_KEY), null, 'only an explicit clear removes a draft')
  assert.equal(client.core.readRoleDraft(memoryStorage({ [client.core.ROLE_DRAFT_KEY]: '{"load":0}' })).load, '', 'a bad capacity falls back to "follow the default"')
  assert.equal(client.core.readRoleDraft(memoryStorage({ [client.core.ROLE_DRAFT_KEY]: '[]' })), null)
})

test('a mutation that leaves the drafts alone writes nothing', () => {
  // localStorage itself batches disk commits, but re-serialising the same three
  // payloads on every refresh/busy-flag change is pure waste. Counting setItem
  // calls is the honest way to pin that.
  const storage = memoryStorage()
  let writes = 0
  const counted = {
    getItem: key => storage.getItem(key),
    setItem: (key, value) => { writes += 1; storage.setItem(key, value) },
    removeItem: key => { writes += 1; storage.removeItem(key) },
  }
  const typed = { composing: true, newTitle: '标题', newBody: '正文', newWorkspace: 'ws', newAssignee: '', issueId: null, tab: 'req', roleDraft: null }
  client.core.persistDraftState(typed, counted)
  const afterFirst = writes
  assert.ok(afterFirst > 0, 'the first pass stores the drafts')
  client.core.persistDraftState({ ...typed, busy: true, notice: '已刷新', error: undefined, issues: [{ id: 'x' }] }, counted, typed)
  assert.equal(writes, afterFirst, 'unrelated mutations never touch localStorage')
  client.core.persistDraftState({ ...typed, newBody: '正文二' }, counted, typed)
  assert.ok(writes > afterFirst, 'an actual keystroke does')
  assert.equal(client.core.draftSignature(typed), client.core.draftSignature({ ...typed, busy: true }), 'the signature only covers drafts')
})

test('stale store filter and compose edits do not overwrite another copy selection or role', () => {
  const storage = memoryStorage()
  globalThis.window.localStorage = storage
  const stale = client.core.createPanelStore()
  const fresh = client.core.createPanelStore()
  fresh.set({ issueId: 'new', tab: 'roles', roleDraft: { id: 'new-role', name: 'New' } })
  const selection = storage.getItem(client.core.SELECTION_KEY)
  const role = storage.getItem(client.core.ROLE_DRAFT_KEY)
  stale.set({ filter: 'active', query: 'needle' })
  stale.set({ composing: true, newTitle: 'draft' })
  stale.set({ busy: true })
  assert.equal(storage.getItem(client.core.SELECTION_KEY), selection)
  assert.equal(storage.getItem(client.core.ROLE_DRAFT_KEY), role)
  delete globalThis.window.localStorage
})
