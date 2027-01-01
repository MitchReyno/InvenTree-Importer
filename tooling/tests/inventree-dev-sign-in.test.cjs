const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, generateKeyPairSync, sign } = require('node:crypto')
const { consentFields, pkce, totp, verifiedClaims } = require('../inventree-dev/oidc-client.cjs')
const { report } = require('../inventree-dev/sign-in-check.cjs')

test('one-time codes match RFC 6238', () => {
  // Appendix B's SHA-1 secret in base32, and the last six of its eight digits.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  assert.equal(totp(secret, 59_000), '287082')
  assert.equal(totp(secret, 1_111_111_109_000), '081804')
  assert.equal(totp(secret, 20_000_000_000_000), '353130')
})

test('a PKCE challenge is the SHA-256 of its verifier', () => {
  const { verifier, challenge } = pkce()
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(challenge, createHash('sha256').update(verifier).digest('base64url'))
})

test('only the consent form yields its hidden fields', () => {
  const form = `<form method="post">
    <input type="hidden" name="scope" value="openid g:read" id="id_scope">
    <input type="hidden" name="state" value="a&amp;b">
    <input type="hidden" name="nonce" id="id_nonce">
    <input type="submit" name="allow" value="Authorize"></form>`
  assert.deepEqual(consentFields(form), { scope: 'openid g:read', state: 'a&b', nonce: '' })
  assert.equal(consentFields('<form><input type="hidden" name="scope"></form>'), undefined)
})

test('ID token claims need a signature from a published key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] }
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const token = (header, claims) => {
    const body = `${encode(header)}.${encode(claims)}`
    return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`
  }
  const good = token({ alg: 'RS256', kid: 'one' }, { sub: '4' })
  assert.deepEqual(verifiedClaims(good, jwks), { sub: '4' })

  const [header, , signature] = good.split('.')
  assert.equal(verifiedClaims(`${header}.${encode({ sub: '1' })}.${signature}`, jwks), undefined)
  assert.equal(verifiedClaims(token({ alg: 'RS256', kid: 'two' }, {}), jwks), undefined)
  assert.equal(verifiedClaims(token({ alg: 'none', kid: 'one' }, {}), jwks), undefined)
})

test('the report names only the checks that differ', () => {
  const lines = []
  const results = report((line) => lines.push(line))
  results.check('same', { a: [1] }, { a: [1] })
  results.check('different', 200, 500)
  results.note('for the record', 36000)
  assert.deepEqual(results.failed, ['different'])
  assert.match(lines[1], /FAIL {2}different: expected 200, got 500/)
})
