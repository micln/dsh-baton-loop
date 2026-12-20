import assert from 'node:assert/strict'
import { test, boot } from '../helpers/plugin-fixture.js'

test('the panel can list a dead letter with its event and retry it through the API', async () => {
  const { api } = await boot()
  const first = await api.emit({ source: 'github', type: 'external.received', partition: 'repo:a', payload: { n: 1 } })
  await api.pumpNow()
  const seq = first.event.seq
  const key = `dispatch-${seq}`
  api.runtime.store.put('dead', key, { attempts: 3, lastError: 'boom', at: Date.now() })

  const row = api.deadLetters().find(letter => letter.key === key)
  assert.equal(row.type, 'external.received')
  assert.equal(row.seq, seq)
  assert.equal(row.subscriptionId, 'dispatch')
  assert.equal(row.lastError, 'boom')
  assert.equal(api.runtime.bus.cursorOf('dispatch'), seq)

  const result = await api.retryDeadLetter(key)
  assert.equal(result.retried, true)
  assert.equal(api.deadLetters().some(letter => letter.key === key), false)
  assert.equal(api.runtime.bus.cursorOf('dispatch'), seq)
})
