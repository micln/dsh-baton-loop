import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'

import { signatureHeaderFor, signatureMatches } from '../../src/integrations/ingress.js'

const sign = (secret, body) => createHmac('sha256', secret).update(body).digest('hex')

test('GitHub deliveries read their own signature header', () => {
  assert.equal(signatureHeaderFor('github'), 'x-hub-signature-256')
  assert.equal(signatureHeaderFor('generic'), 'x-workbench-signature')
})

test('a correctly signed body matches, with or without the sha256 prefix', () => {
  const body = '{"action":"opened"}'
  const header = sign('shh', body)
  assert.equal(signatureMatches({ secret: 'shh', body, header }), true)
  assert.equal(signatureMatches({ secret: 'shh', body, header: `sha256=${header}` }), true)
})

test('a wrong signature, wrong secret, or missing header never matches', () => {
  const body = '{"action":"opened"}'
  assert.equal(signatureMatches({ secret: 'shh', body, header: sign('other', body) }), false)
  assert.equal(signatureMatches({ secret: 'other', body, header: sign('shh', body) }), false)
  assert.equal(signatureMatches({ secret: 'shh', body, header: undefined }), false)
  assert.equal(signatureMatches({ secret: 'shh', body, header: 'sha256=' }), false)
})

test('a body change invalidates the signature', () => {
  const header = sign('shh', '{"n":1}')
  assert.equal(signatureMatches({ secret: 'shh', body: '{"n":2}', header }), false)
})

test('a missing secret refuses instead of accepting everything', () => {
  const body = '{}'
  assert.equal(signatureMatches({ secret: undefined, body, header: sign('shh', body) }), false)
  assert.equal(signatureMatches({ secret: '', body, header: sign('', body) }), false)
})
