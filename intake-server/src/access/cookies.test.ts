import { assert, describe, test } from 'vitest'
import { clearCookie, readCookie, setCookie } from './cookies.ts'

describe('sign-in cookies', () => {
  const http = 'http://127.0.0.1:4310'
  const https = 'https://bench.tailnet.example'
  const value = 'a'.repeat(43)

  test('page scripts can’t read either cookie, and HTTPS binds it to this host', () => {
    assert.strictEqual(
      setCookie('intake_session', value, http, 60),
      `intake_session=${value}; Max-Age=60; Path=/; HttpOnly; SameSite=Lax`,
    )
    assert.strictEqual(
      setCookie('intake_login', value, https, 60),
      `__Host-intake_login=${value}; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax`,
    )
  })

  test('a cookie is read back at the origin it was set for', () => {
    assert.strictEqual(
      readCookie(`other=1; intake_session=${value}`, 'intake_session', http),
      value,
    )
    assert.strictEqual(readCookie(`__Host-intake_session=${value}`, 'intake_session', https), value)
    // Another host could have set the unprefixed name.
    assert.isUndefined(readCookie(`intake_session=${value}`, 'intake_session', https))
  })

  test('only a value this server could have made is accepted', () => {
    for (const header of [
      undefined,
      '',
      'intake_session=',
      'intake_session=short',
      `intake_session=${value}a`,
      `intake_session=${'a'.repeat(42)}%00`,
    ]) {
      assert.isUndefined(readCookie(header, 'intake_session', http), header)
    }
  })

  test('clearing uses the same name and path, and expires at once', () => {
    assert.match(
      clearCookie('intake_session', https),
      /^__Host-intake_session=; Max-Age=0; Path=\//,
    )
  })
})
