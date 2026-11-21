/**
 * Host Typert manifest, exported as `./typert` so the harness's typert loader
 * registers the `workbench` Remote surface when this plugin mounts.
 *
 * @module dsh-baton-loop/typert
 */

import { WORKBENCH_INVOCATIONS } from './wire.js'

/** Host-side Typert manifest. */
export const TYPERT = Object.freeze({
  package: 'dsh-baton-loop',
  face: 'host',
  schemas: Object.freeze([]),
  invocations: WORKBENCH_INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([]),
  }),
})
