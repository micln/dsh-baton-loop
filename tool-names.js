/**
 * Tool names have a domain prefix in the DSH registry (`baton_*`) and no
 * prefix on the MCP surface (the client namespaces by server name).
 *
 * Bot policies written before the rename carry `wb_*` (and older `wb_role_*`)
 * names. Every read and write of a policy runs through `normalizeToolNames`,
 * so old stored roles keep working without an offline migration.
 *
 * @module dsh-baton-loop/tool-names
 */

/** Prefix of every tool this plugin registers in the DSH tool registry. */
export const TOOL_PREFIX = 'baton_'

/** Names that changed word, not just prefix: role -> bot. */
const ROLE_ALIASES = Object.freeze({
  wb_role_list: 'baton_bot_list',
  wb_role_save: 'baton_bot_save',
  wb_role_bind: 'baton_bot_bind',
})

/** Map one legacy name to its current name; unknown names pass through unchanged. */
export function legacyToolName(name) {
  if (typeof name !== 'string') return name
  if (Object.hasOwn(ROLE_ALIASES, name)) return ROLE_ALIASES[name]
  if (name.startsWith('wb_')) return `${TOOL_PREFIX}${name.slice(3)}`
  return name
}

/** Normalize a tool-name list: drop blanks, map legacy names, drop duplicates (order kept). */
export function normalizeToolNames(names) {
  if (!Array.isArray(names)) return []
  return [...new Set(names.filter(name => typeof name === 'string' && name !== '').map(legacyToolName))]
}

/** The MCP-facing name of a registered DSH tool (drops the `baton_` prefix). */
export function mcpToolName(name) {
  if (typeof name !== 'string' || !name.startsWith(TOOL_PREFIX)) return name
  const bare = name.slice(TOOL_PREFIX.length)
  return bare === '' ? name : bare
}
