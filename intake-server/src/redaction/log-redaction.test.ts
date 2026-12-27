import { assert, describe, test } from 'vitest'
import { LogRedactor } from './log-redaction.ts'

describe('log-redaction', () => {
  test('the logging policy keeps detail that holds no credential, byte for byte', () => {
    const redactor = new LogRedactor()
    const samples = [
      'Bearer authentication failed because the header was empty',
      `upload ${'QUJD'.repeat(800)} rejected`,
      'payload {"name":"caf\\u00e9","path":"a\\/b"} refused',
      'Token authentication refused for user mitch',
    ]
    for (const sample of samples) {
      assert.strictEqual(redactor.redact(sample), sample)
    }
  })

  test('a key shape inside a longer word is not a key', () => {
    const redactor = new LogRedactor()
    const text = 'risk-0123456789abcdef0123 and disk-inv-abcdefgh-20261231 stay'
    assert.strictEqual(redactor.redact(text), text)
    assert.strictEqual(redactor.redact('key sk-0123456789abcdef0123'), 'key [redacted: api key]')
  })

  test('a known value holding an escape is redacted raw and JSON-escaped', () => {
    const password = 'pa\\tss-word'
    const key = 'dev\\key\nline-two'
    const redactor = new LogRedactor([
      { value: password, kind: 'database password' },
      { value: key, kind: 'api key' },
    ])
    const startup = `could not connect to postgresql://intake:${password}@db.internal/intake`
    const header = `Invalid character in header content ["x-api-key": ${JSON.stringify(key)}]`
    for (const text of [startup, JSON.stringify(startup), header, JSON.stringify(header)]) {
      const redacted = redactor.redact(text)
      for (const secret of [password, key]) {
        assert.strictEqual(redacted.includes(secret), false, redacted)
        assert.strictEqual(redacted.includes(JSON.stringify(secret).slice(1, -1)), false, redacted)
      }
      assert.match(redacted, /\[redacted: /)
    }
    assert.match(redactor.redact(startup), /db\.internal\/intake$/)
  })

  test('the logging policy removes credentials by value, by shape and after a credential word', () => {
    const redactor = new LogRedactor([{ value: 'ready', kind: 'api key' }])
    assert.strictEqual(
      redactor.redact('Authorization: Token inv-0123456789abcdef0123-20261231'),
      'Authorization: Token [redacted: inventory token]',
    )
    // InvenTree 1.7's form, met without a credential word before it.
    const current = `inv-2-${'0123456789abcdef0123'}.${'0123456789'.repeat(4)}`
    for (const token of [current, `${current}-20261227`]) {
      assert.strictEqual(
        redactor.redact(`saw ${token}, once`),
        'saw [redacted: inventory token], once',
      )
    }
    assert.strictEqual(
      redactor.redact('header Bearer abcd1234efgh5678ijkl ended'),
      'header Bearer [redacted: bearer token] ended',
    )
    assert.strictEqual(
      redactor.redact('postgres://intake:s3cret@localhost/intake?password=other1'),
      'postgres://intake:[redacted: database password]@localhost/intake?password=[redacted: database password]',
    )
    assert.strictEqual(redactor.redact('key is ready now'), 'key is [redacted: api key] now')
  })
})
