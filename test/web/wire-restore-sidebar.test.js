import assert from 'node:assert/strict'
import test from 'node:test'
import { client, memoryStorage, fakeLayout, fakeShell, withObservers, sidebarLayout } from '../helpers/wire-fixture.js'

test('the workbench page is restored after a restart only if it was visible', () => {
  const storage = memoryStorage({ [client.core.LAST_VIEW_KEY]: 'workbench' })
  const layout = fakeLayout(null)
  const stop = client.core.restoreLastView(layout, storage)
  assert.deepEqual(layout.selected, ['workbench'], 'the stored page is selected on boot')
  layout.show('conversation')
  assert.equal(storage.getItem(client.core.LAST_VIEW_KEY), null, 'leaving the page forgets it')
  layout.show('workbench')
  assert.equal(storage.getItem(client.core.LAST_VIEW_KEY), 'workbench', 'a visit is remembered')
  stop()
  layout.show(null)
  assert.equal(storage.getItem(client.core.LAST_VIEW_KEY), 'workbench', 'teardown drops the mirror')
})

test('a first run, a foreign panel, and a missing layout never jump', () => {
  const empty = fakeLayout(null)
  client.core.restoreLastView(empty, memoryStorage())
  assert.deepEqual(empty.selected, [])

  const foreign = fakeLayout(null)
  client.core.restoreLastView(foreign, memoryStorage({ [client.core.LAST_VIEW_KEY]: 'plugins' }))
  assert.deepEqual(foreign.selected, [], 'only the workbench page is restored')

  assert.equal(typeof client.core.restoreLastView(undefined, memoryStorage()), 'function')
  assert.equal(typeof client.core.restoreLastView({}, memoryStorage()), 'function')
})

test('a failed jump keeps the stored value for the next boot', () => {
  const storage = memoryStorage({ [client.core.LAST_VIEW_KEY]: 'workbench' })
  const layout = fakeLayout(null)
  layout.selectPanel = () => {
    throw new Error('layout.selectPanel: main panel "workbench" is not registered')
  }
  const stop = client.core.restoreLastView(layout, storage)
  assert.equal(storage.getItem(client.core.LAST_VIEW_KEY), 'workbench')
  stop()
})

test('a broken localStorage never breaks the panel', () => {
  const broken = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
    removeItem() { throw new Error('denied') },
  }
  assert.equal(client.core.readLastView(broken), null)
  assert.doesNotThrow(() => client.core.persistLastView(broken, 'workbench'))
  const layout = fakeLayout(null)
  const stop = client.core.restoreLastView(layout, broken)
  layout.show('workbench')
  stop()
})

/** A shell frame whose state attributes the plugin reads, plus its observers. */
test('a collapsed sidebar is replayed on boot and every later toggle is recorded', () => {
  const shell = fakeShell()
  const layout = sidebarLayout(shell)
  const storage = memoryStorage({ [client.core.SIDEBAR_KEY]: 'collapsed' })
  withObservers(shell.Observer, () => {
    const stop = client.core.watchSidebar(layout, storage, shell.doc)
    assert.equal(layout.toggled, 1, 'the stored collapse is replayed once the frame renders')
    assert.equal(shell.frame.collapsed, true)
    shell.frame.toggle()
    assert.equal(storage.getItem(client.core.SIDEBAR_KEY), 'expanded', 'expanding the sidebar is remembered')
    shell.frame.toggle()
    assert.equal(storage.getItem(client.core.SIDEBAR_KEY), 'collapsed', 'collapsing it again is remembered')
    stop()
    shell.frame.toggle()
    assert.equal(storage.getItem(client.core.SIDEBAR_KEY), 'collapsed', 'teardown stops mirroring the frame')
  })
})

test('a narrow frame neither replays nor records the sidebar, until it widens', () => {
  const shell = fakeShell({ collapsed: true, width: 900 })
  const layout = sidebarLayout(shell)
  const storage = memoryStorage({ [client.core.SIDEBAR_KEY]: 'expanded' })
  withObservers(shell.Observer, () => {
    const stop = client.core.watchSidebar(layout, storage, shell.doc)
    assert.equal(layout.toggled, 0, 'the shell collapsed it for space, so nothing is replayed')
    assert.equal(storage.getItem(client.core.SIDEBAR_KEY), 'expanded', 'the responsive collapse is not a preference')
    shell.resize(1440)
    assert.equal(layout.toggled, 1, 'the stored preference applies once the frame is wide')
    assert.equal(shell.frame.collapsed, false)
    stop()
  })
})

test('the sidebar restore waits for the frame and tolerates a missing layout', () => {
  const shell = fakeShell({ mounted: false })
  const layout = sidebarLayout(shell)
  const storage = memoryStorage({ [client.core.SIDEBAR_KEY]: 'collapsed' })
  withObservers(shell.Observer, () => {
    const stop = client.core.watchSidebar(layout, storage, shell.doc)
    assert.equal(layout.toggled, 0, 'nothing happens before the shell renders')
    shell.frame.mounted = true
    shell.flush()
    assert.equal(layout.toggled, 1, 'the mount is picked up')
    stop()
  })
  assert.equal(typeof client.core.watchSidebar(undefined, memoryStorage()), 'function')
  assert.equal(typeof client.core.watchSidebar({}, memoryStorage()), 'function', 'no toggle means no teardown to run')
  assert.equal(client.core.sidebarState(undefined), null)
  assert.equal(client.core.sidebarState({}), null)
})

test('a broken localStorage never breaks the sidebar restore', () => {
  const broken = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
    removeItem() { throw new Error('denied') },
  }
  assert.equal(client.core.readSidebarPreference(broken), null)
  assert.doesNotThrow(() => client.core.persistSidebarPreference(broken, true))
  const shell = fakeShell()
  const layout = sidebarLayout(shell)
  withObservers(shell.Observer, () => {
    const stop = client.core.watchSidebar(layout, broken, shell.doc)
    shell.frame.toggle()
    stop()
  })
})
