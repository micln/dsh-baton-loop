/**
 * Guard for the generic event entry points (the `baton_bus_emit` tool and HTTP
 * ingress). Those entries are for external signals and custom events only.
 * Built-in lifecycle events must go through their command/tool, which checks
 * evidence, self-review and the acceptance gates before emitting.
 *
 * `external.received` stays allowed: it is the normalized external signal the
 * CI/MR linkers and rules consume. Any non-built-in event type also stays
 * allowed, so schedule ticks and other integrations keep working.
 *
 * @module dsh-workbench/raw-events
 */
import { EVENT_DEFINITIONS } from './flows.js'

const RAW_ALLOWED_BUILTINS = new Set(['external.received'])

/** Built-in lifecycle event types that a raw entry must never emit. */
export const RAW_EVENT_BLOCKED_TYPES = Object.freeze([
  ...new Set(EVENT_DEFINITIONS.map(definition => definition.type).filter(type => !RAW_ALLOWED_BUILTINS.has(type))),
])

const BLOCKED = new Set(RAW_EVENT_BLOCKED_TYPES)

/**
 * Throw before an event is appended when a raw entry tries to inject one of
 * the built-in lifecycle events. The returned value is the same type so callers
 * can use it inline.
 */
export function assertRawEventType(type) {
  if (BLOCKED.has(type)) {
    throw Object.assign(
      new Error(`raw entry cannot emit built-in lifecycle event "${type}"; use the matching workbench tool/command`),
      { code: 'raw_event_forbidden' },
    )
  }
  return type
}
