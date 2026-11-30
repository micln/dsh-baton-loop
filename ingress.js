/**
 * Ingress signature rules, kept free of host types so they can be unit-tested.
 * The host half calls these from the HTTP handlers; nothing here touches the bus.
 *
 * @module dsh-workbench/ingress
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Header a source signs with. GitHub uses its own name; generic senders have no
 * convention, so the plugin's header is the fallback.
 * @param source - ingress source name.
 * @returns header name.
 */
export function signatureHeaderFor(source) {
  return source === 'github' ? 'x-hub-signature-256' : 'x-workbench-signature'
}

/**
 * Resolve a configured secret: `env:NAME` reads `process.env.NAME` at call
 * time, anything else is the literal secret. The host does not expand `env:`
 * in plugin config, so the plugin does it; a missing variable is `undefined`
 * (callers treat that as "no usable secret", never as an empty key).
 * @param value - configured secret.
 * @param env - environment to read (tests pass their own).
 * @returns the secret, or undefined when it cannot be resolved.
 */
export function resolveSecret(value, env = process.env) {
  if (typeof value !== 'string' || value === '') return undefined
  if (!value.startsWith('env:')) return value
  const resolved = env[value.slice(4)]
  return typeof resolved === 'string' && resolved !== '' ? resolved : undefined
}

/**
 * Compare a body's HMAC against the header a sender provided.
 *
 * Accepts the `sha256=` prefix GitHub uses, and compares in constant time so a
 * wrong signature cannot be discovered byte by byte.
 * @param options - secret, raw body, header value, and header name.
 * @returns whether the signature matches.
 */
export function signatureMatches({ secret, body, header }) {
  if (typeof secret !== 'string' || secret === '') return false
  const given = String(header ?? '')
  const hex = given.startsWith('sha256=') ? given.slice(7) : given
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false
  const expected = createHmac('sha256', secret).update(body).digest('hex')
  return timingSafeEqual(Buffer.from(hex.toLowerCase(), 'utf8'), Buffer.from(expected, 'utf8'))
}
