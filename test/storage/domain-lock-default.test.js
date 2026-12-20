import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../../src/index.js'
import { normalizeConfig } from '../../src/host/plugin-config.js'
import { test, fixture, fakeContext, memoryStorageDomain } from '../helpers/plugin-fixture.js'

const waitBoot = async api => {
  for (let attempt = 0; attempt < 500 && api.runtime.status.ready !== true && api.runtime.status.bootError === undefined; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}

test('the default host-storage backend refuses a second live instance', async t => {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'baton-dsh-home-'))
  process.env.DSH_HOME = home
  const storage = memoryStorageDomain()
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const config = { cwd: fixture().root, autoAssignRole: null, reliveSweepMs: 0 }
  const firstHarness = fakeContext({ storage })
  const first = apply(firstHarness.ctx, normalizeConfig(config))
  try {
    await waitBoot(first)
    assert.equal(first.runtime.status.ready, true, first.runtime.status.bootError)
    const secondHarness = fakeContext({ storage })
    const second = apply(secondHarness.ctx, normalizeConfig(config))
    try {
      await waitBoot(second)
      assert.notEqual(second.runtime.status.ready, true)
      assert.match(second.runtime.status.bootError, /domain already owned/)
    } finally {
      await secondHarness.dispose()
    }
  } finally {
    await firstHarness.dispose()
  }
})
