import { randomBytes } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { processRedactor } from '#/redaction/secrets.ts'
import { sessionKeys } from './keys.ts'

describe('session keys', () => {
  const secret = randomBytes(32)
  const keys = sessionKeys(secret)
  const tokens = { accessToken: 'access-1', refreshToken: 'refresh-1' }
  const session = randomBytes(32)

  test('tokens open only for the session they were sealed for, with the same key', () => {
    const sealed = keys.seal(tokens, session)
    assert.deepStrictEqual(sessionKeys(secret).open(sealed, session), tokens)
    assert.notInclude(processRedactor().redact('got refresh-1'), 'refresh-1')
    assert.isUndefined(keys.open(sealed, randomBytes(32)))
    assert.isUndefined(sessionKeys(randomBytes(32)).open(sealed, session))
  })

  test('a changed or shortened value never opens', () => {
    const sealed = keys.seal(tokens, session)
    for (let index = 0; index < sealed.length; index += 1) {
      const changed = Buffer.from(sealed)
      changed[index]! ^= 1
      assert.isUndefined(keys.open(changed, session), `byte ${index}`)
    }
    for (const length of [0, 12, 28, sealed.length - 1]) {
      assert.isUndefined(keys.open(sealed.subarray(0, length), session), `${length} bytes`)
    }
  })

  test('sealing the same tokens twice gives different bytes, holding neither token', () => {
    const [one, two] = [keys.seal(tokens, session), keys.seal(tokens, session)]
    assert.isFalse(one.equals(two))
    assert.isFalse(one.includes(tokens.refreshToken))
  })

  test('a command token is stable for a session and differs between sessions and keys', () => {
    const token = keys.csrfToken('session-a')
    assert.match(token, /^[0-9a-f]{64}$/)
    assert.strictEqual(sessionKeys(secret).csrfToken('session-a'), token)
    assert.notStrictEqual(keys.csrfToken('session-b'), token)
    assert.notStrictEqual(sessionKeys(randomBytes(32)).csrfToken('session-a'), token)
  })

  test('the key’s name identifies it without being any part of it', () => {
    assert.isTrue(sessionKeys(secret).id.equals(keys.id))
    assert.isFalse(sessionKeys(randomBytes(32)).id.equals(keys.id))
    assert.isFalse(secret.includes(keys.id))
  })
})
