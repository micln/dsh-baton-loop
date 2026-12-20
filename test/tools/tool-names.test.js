import assert from 'node:assert/strict'
import test from 'node:test'
import { legacyToolName, mcpToolName, normalizeToolNames, TOOL_PREFIX } from '../../src/tools/tool-names.js'

test('every wb_* tool name maps to its baton_* successor', () => {
  assert.equal(TOOL_PREFIX, 'baton_')
  assert.equal(legacyToolName('wb_issue_create'), 'baton_issue_create')
  assert.equal(legacyToolName('wb_progress_update'), 'baton_progress_update')
  assert.equal(legacyToolName('wb_stage_advance'), 'baton_stage_advance')
  assert.equal(legacyToolName('wb_bus_emit'), 'baton_bus_emit')
  assert.equal(legacyToolName('wb_task_dispatch'), 'baton_task_dispatch')
  assert.equal(legacyToolName('wb_bot_list'), 'baton_bot_list')
})

test('the older role tool names map to the bot tools', () => {
  assert.equal(legacyToolName('wb_role_list'), 'baton_bot_list')
  assert.equal(legacyToolName('wb_role_save'), 'baton_bot_save')
  assert.equal(legacyToolName('wb_role_bind'), 'baton_bot_bind')
})

test('non-legacy names pass through untouched', () => {
  for (const name of ['baton_issue_get', 'bash', 'future_tool', 'wb', '']) {
    assert.equal(legacyToolName(name), name)
  }
  assert.equal(legacyToolName(undefined), undefined)
})

test('normalizeToolNames drops blanks, dedupes after mapping and keeps order', () => {
  assert.deepEqual(normalizeToolNames(['wb_issue_get', 'baton_issue_get', '', 3, 'bash', 'wb_bot_save']), [
    'baton_issue_get', 'bash', 'baton_bot_save',
  ])
  assert.deepEqual(normalizeToolNames('not-an-array'), [])
  assert.deepEqual(normalizeToolNames(undefined), [])
  // The old and new spellings of one tool collapse to one entry.
  assert.deepEqual(normalizeToolNames(['wb_role_save', 'baton_bot_save', 'wb_bot_save']), ['baton_bot_save'])
})

test('MCP-facing names drop the baton_ prefix and leave other names alone', () => {
  assert.equal(mcpToolName('baton_issue_create'), 'issue_create')
  assert.equal(mcpToolName('baton_bus_emit'), 'bus_emit')
  assert.equal(mcpToolName('baton_'), 'baton_')
  assert.equal(mcpToolName('other_tool'), 'other_tool')
  assert.equal(mcpToolName(undefined), undefined)
})
