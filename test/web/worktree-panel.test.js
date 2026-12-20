import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { DICTS } from '../helpers/client-chunks.mjs'

/** Load client.js with a React stub that keeps the tree inspectable. */
function loadClientBundle() {
  const source = readFileSync(new URL('../../src/web/client.js', import.meta.url), 'utf8')
  let captured
  globalThis.window = globalThis.window ?? {}
  globalThis.window.__ModuleLoader__ = { load: definition => { captured = definition } }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children } }
    },
    useState: value => [value, () => {}],
    useEffect: () => {},
    useSyncExternalStore: () => ({}),
    useRef: () => ({ current: null }),
  }
  const require = id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  }
  // eslint-disable-next-line no-new-func -- the bundle is a script, not a module
  new Function('window', source)(globalThis.window)
  assert.ok(captured !== undefined, 'client bundle must call __ModuleLoader__.load')
  return captured.factory(require).core
}

const core = loadClientBundle()
const t = lang => key => (Object.hasOwn(DICTS[lang], key) ? DICTS[lang][key] : key)

function tree(node, out = { text: '', elements: [] }) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const child of node) tree(child, out)
    return out
  }
  if (typeof node === 'string' || typeof node === 'number') {
    out.text += String(node)
    return out
  }
  out.elements.push(node)
  tree(node?.props?.children, out)
  return out
}

const WORKTREE_KEYS = [
  'worktreeMergeTitle', 'worktreeMergeLocal', 'worktreeMergedLocal', 'worktreeMergeConflict',
  'worktreeDirtyWorktree', 'worktreeDirtyMain', 'worktreeNotOnTarget', 'worktreeMissingBranch',
  'worktreeNoMethod', 'worktreeLocalUnavailable', 'worktreeNotAccepted',
  'worktreeCreatePr', 'worktreeRecreatePr', 'worktreeMergePr', 'worktreePrCannotMerge',
  'worktreePrMerged', 'worktreePrClosed', 'worktreePrUnavailable', 'worktreeViewPr',
  'worktreeRefresh', 'worktreeStatusLoading', 'worktreeActionsNeedsRestart',
  'worktreeMergedNotice', 'worktreeActionDone', 'worktreePrCreatedNotice',
  'worktreePrMergedNotice', 'worktreePrMergeRequestedNotice',
]

test('every worktree merge string exists in both dictionaries', () => {
  for (const lang of ['en', 'zh']) {
    for (const key of WORKTREE_KEYS) assert.equal(typeof DICTS[lang][key], 'string', `${lang}.${key}`)
  }
})

const status = (overrides = {}) => ({
  available: true, accepted: true, branch: 'baton/issue-1', path: '.baton/worktrees/issue-1',
  local: { state: 'ready', canMerge: true, reason: null, branch: 'baton/issue-1', target: 'master', head: 'abc', method: 'squash' },
  pr: { state: 'none', provider: 'gh', term: 'PR', canCreate: true, canMerge: false, action: 'create', method: null, reason: null, url: null, number: null },
  ...overrides,
})

test('only a ready local branch enables the merge button; conflicts stay red and disabled', () => {
  const zh = t('zh')
  const ready = core.worktreeView(status(), zh)
  assert.equal(ready.local.label, '合并到 master')
  assert.equal(ready.local.enabled, true)
  assert.equal(ready.local.tone, undefined)
  assert.equal(ready.pr.label, '创建 PR')
  assert.equal(ready.pr.enabled, true)
  assert.equal(ready.pr.action, 'create-pr')

  const conflict = core.worktreeView(status({
    local: { state: 'conflict', canMerge: false, reason: '与 master 有冲突，需要先解决冲突', target: 'master' },
  }), zh)
  assert.equal(conflict.local.label, '与 master 有冲突')
  assert.equal(conflict.local.enabled, false)
  assert.equal(conflict.local.tone, 'danger')
  assert.match(conflict.local.reason, /冲突/)

  const merged = core.worktreeView(status({
    local: { state: 'merged', canMerge: false, reason: '分支已合并到 master', target: 'master' },
    pr: { state: 'merged', provider: 'gh', term: 'PR', canCreate: false, canMerge: false, action: 'none', reason: '已通过 PR 合并', url: 'https://github.com/o/r/pull/1', number: 1 },
  }), zh)
  assert.equal(merged.local.label, '已合并到 master')
  assert.equal(merged.local.tone, 'success')
  assert.equal(merged.pr.label, 'PR 已合并')
  assert.equal(merged.pr.tone, 'success')

  for (const state of ['dirty-worktree', 'dirty-main', 'not-on-target', 'missing-branch', 'no-method', 'unavailable']) {
    const view = core.worktreeView(status({ local: { state, canMerge: false, reason: 'reason', target: 'master' } }), zh)
    assert.equal(view.local.enabled, false, state)
    assert.equal(view.local.tone, 'danger', state)
  }
  const pending = core.worktreeView(status({
    accepted: false, local: { state: 'not-accepted', canMerge: false, reason: '验收通过后才能合并到主分支', target: null },
    pr: { state: 'not-accepted', term: 'MR', canCreate: false, canMerge: false, action: 'none', reason: '验收通过后可操作' },
  }), zh)
  assert.equal(pending.local.label, '验收后可用')
  assert.equal(pending.local.enabled, false)
  assert.equal(pending.local.tone, 'muted')
})

test('PR/MR terms follow the host and an unmergeable PR is a red disabled button with a link', () => {
  const zh = t('zh')
  const blockedPr = {
    state: 'open', provider: 'gh', term: 'PR', canCreate: false, canMerge: false, action: 'none',
    reason: '与目标分支有冲突', url: 'https://github.com/o/r/pull/7', number: 7,
  }
  const view = core.worktreeView(status({ pr: blockedPr }), zh)
  assert.equal(view.pr.label, 'PR 无法合并')
  assert.equal(view.pr.enabled, false)
  assert.equal(view.pr.tone, 'danger')
  assert.equal(view.pr.url, 'https://github.com/o/r/pull/7')
  assert.equal(view.pr.reason, '与目标分支有冲突')
  const readyPr = core.worktreeView(status({ pr: { ...blockedPr, canMerge: true, action: 'merge', reason: null } }), zh)
  assert.equal(readyPr.pr.label, '合并 PR')
  assert.equal(readyPr.pr.enabled, true)
  assert.equal(readyPr.pr.action, 'merge-pr')
  const glab = core.worktreeView(status({
    pr: { state: 'none', provider: 'glab', term: 'MR', canCreate: true, canMerge: false, action: 'create', reason: null, url: null, number: null },
  }), zh)
  assert.equal(glab.term, 'MR')
  assert.equal(glab.pr.label, '创建 MR')
  const closed = core.worktreeView(status({
    pr: { state: 'closed', provider: 'gh', term: 'PR', canCreate: true, canMerge: false, action: 'create', reason: '上一个 PR 已关闭，可重新创建', url: 'https://github.com/o/r/pull/8', number: 8 },
  }), zh)
  assert.equal(closed.pr.label, '重新创建 PR')
  assert.equal(closed.pr.enabled, true)
  const missing = core.worktreeView(status({ available: false }), zh)
  assert.equal(missing, null)
})

test('the section renders both buttons, reasons, external link and the disabled states', () => {
  const zh = t('zh')
  const issue = { id: 'issue-1', worktree: { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1' } }
  const rendered = tree(core.WorktreeMergeSection({
    t: zh, issue, status: status({
      pr: {
        state: 'open', provider: 'gh', term: 'PR', canCreate: false, canMerge: false, action: 'none',
        reason: '与目标分支有冲突', url: 'https://github.com/o/r/pull/7', number: 7,
      },
    }),
    loading: false, error: undefined, unsupported: false, busy: false,
    onAction: () => {}, onRefresh: () => {},
  }))
  assert.match(rendered.text, /代码合入/)
  assert.match(rendered.text, /合并到 master/)
  assert.match(rendered.text, /PR 无法合并/)
  assert.match(rendered.text, /与目标分支有冲突/)
  assert.match(rendered.text, /查看 PR #7/)
  const buttons = rendered.elements.filter(node => node?.type === 'button')
  assert.equal(buttons.length, 3, 'local merge, PR action, refresh')
  const prButton = buttons.find(button => String(button.props.children).includes('PR 无法合并'))
  assert.equal(prButton.props.disabled, true)
  assert.equal(prButton.props['data-tone'], 'danger')
  const localButton = buttons.find(button => String(button.props.children).includes('合并到 master'))
  assert.equal(localButton.props.disabled, false)
  const link = rendered.elements.find(node => node?.type === 'a')
  assert.equal(link.props.href, 'https://github.com/o/r/pull/7')
  assert.equal(core.WorktreeMergeSection({ t: zh, issue: { id: 'plain' }, status: undefined, loading: false, unsupported: false, busy: false }), null)
  const unsupported = tree(core.WorktreeMergeSection({ t: zh, issue, status: undefined, loading: false, error: undefined, unsupported: true, busy: false }))
  assert.match(unsupported.text, /重启 DSH/)
})

test('opening a worktree requirement loads its live status; an old host degrades to restart', async () => {
  const tKey = key => key
  const issue = { id: 'issue-1', worktree: { path: '.baton/worktrees/issue-1', branch: 'baton/issue-1' } }
  core.panel.set({ issueId: null, issue: undefined, worktreeStatus: undefined, worktreeStatusFor: null })
  const live = status()
  const remote = {
    getIssue: async () => ({ issue, comments: [], decisions: [] }),
    worktreeStatus: async id => { assert.equal(id, 'issue-1'); return live },
    worktreeAction: async () => live,
  }
  await core.openIssue(remote, tKey, 'issue-1')
  assert.equal(core.panel.get().worktreeStatus, live)
  assert.equal(core.panel.get().worktreeStatusFor, 'issue-1')
  assert.equal(core.panel.get().worktreeStatusLoading, false)
  assert.equal(core.panel.get().worktreeUnsupported, false)

  const old = { getIssue: async () => ({ issue, comments: [], decisions: [] }) }
  await core.openIssue(old, tKey, 'issue-1')
  assert.equal(core.panel.get().worktreeStatus, undefined)
  assert.equal(core.panel.get().worktreeUnsupported, true)
  assert.equal(core.panel.get().worktreeStatusFor, 'issue-1')

  const plain = { getIssue: async () => ({ issue: { id: 'plain' }, comments: [], decisions: [] }) }
  await core.openIssue(plain, tKey, 'plain')
  assert.equal(core.panel.get().worktreeStatusFor, null)
  assert.equal(core.panel.get().worktreeUnsupported, false)
})
