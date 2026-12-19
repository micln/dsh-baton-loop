/**
 * Pure tool-catalog helpers shared by the DSH adapter and the role policy.
 *
 * No host imports and no `ctx`: callers pass the host's tool registry (or the
 * definitions it returns) in, so this file stays unit-testable on its own.
 * The DSH spelling fallbacks (0.3 `getAll(scope)` vs 0.2 `schemas()` /
 * `definitions()`) live here and nowhere else.
 */

/** Definitions from whichever read spelling the registry exposes. */
export function toolDefinitions(tools) {
  if (tools === undefined || tools === null) return []
  try {
    if (typeof tools.getAll === 'function') return tools.getAll() ?? []
    if (typeof tools.schemas === 'function') return tools.schemas() ?? []
    if (typeof tools.definitions === 'function') return tools.definitions() ?? []
  } catch {
    // An unavailable registry is an empty catalog, never a failed panel.
  }
  return []
}

/** Sorted, de-duplicated names from a tool registry. */
export function toolNames(tools) {
  return [...new Set(toolDefinitions(tools)
    .map(definition => definition?.name)
    .filter(name => typeof name === 'string' && name !== ''))].sort()
}

/**
 * `mcp__<server>__<tool>` (also the on-demand loader) → server name, else null.
 * Server names may contain single underscores, so prefer the longest known
 * server whose `mcp__<server>__` prefix matches; fall back to the namespace
 * up to the next `__`.
 */
export function mcpServerOfTool(name, known = []) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null
  const rest = name.slice(5)
  let best = null
  for (const server of Array.isArray(known) ? known : []) {
    if (typeof server !== 'string' || server === '' || !rest.startsWith(`${server}__`)) continue
    if (best === null || server.length > best.length) best = server
  }
  if (best !== null) return best
  const match = /^([A-Za-z0-9_-]{1,32})__/.exec(rest)
  return match === null ? null : match[1]
}

/** Names in the MCP tool namespace (`mcp__<server>__<tool>`). */
export function isMcpToolName(name) {
  return typeof name === 'string' && name.startsWith('mcp__')
}

/**
 * MCP server names: the manager's configured list plus any server only visible
 * through its `mcp__<server>__` tool names (e.g. one mounted by a plugin outside
 * the manager).
 * @param manager - the host's MCP manager (optional, may be undefined).
 * @param tools - the host tool registry.
 */
export function mcpServerNames(manager, tools) {
  const names = new Set()
  try {
    if (manager !== undefined && typeof manager.list === 'function') {
      for (const row of manager.list() ?? []) {
        if (typeof row?.name === 'string' && row.name !== '') names.add(row.name)
      }
    }
  } catch {
    // Same contract as the tool registry: a failing probe is an empty list.
  }
  for (const tool of toolNames(tools)) {
    const server = mcpServerOfTool(tool, [...names])
    if (server !== null) names.add(server)
  }
  return [...names].sort()
}
