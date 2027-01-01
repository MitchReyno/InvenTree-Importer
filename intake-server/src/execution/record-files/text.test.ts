import { assert, describe, test } from 'vitest'
import { boundedName, boundedText, safeUrl, TEXT_LIMITS } from './text.ts'

describe('text', () => {
  test('text over its limit is cut by whole characters and says so', () => {
    assert.deepEqual(boundedText('abc', 3), { text: 'abc', cut: false })
    assert.deepEqual(boundedText('😀😀😀😀', 3), { text: '😀😀…', cut: true })
    assert.lengthOf([...boundedName('n'.repeat(400))], TEXT_LIMITS.name)
  })

  test('characters that hide or reorder text are left out, and lines stay', () => {
    const hidden = [
      '\u0000',
      '\u001b',
      '\u200b',
      '\u202e',
      '\u2066',
      '\ufeff',
      '\u{e0041}',
      '\ufe0f',
    ]
    assert.strictEqual(boundedText(`one${hidden.join('')}\n\ttwo`, 50).text, 'one\n\ttwo')
    assert.strictEqual(boundedName('  a\n\u202eb  c '), 'a b c')
  })

  test('an address keeps an ordinary query and loses its user and fragment', () => {
    assert.deepEqual(safeUrl('https://ann:pw@example.com/p?part=NE555P&lang=en#top'), {
      url: 'https://example.com/p?part=NE555P&lang=en',
    })
  })

  test('a query that may hold a credential is left out whole, and says so', () => {
    for (const query of [
      'X-Amz-Signature=ab&X-Amz-Date=1',
      'access_token=x',
      'apiKey=x',
      'Expires=1',
      'doc=1&q=eyJhbGciOiJIUzI1NiJ9abcdefgh',
      'eyJhbGciOiJIUzI1NiJ9abcdefgh',
      'doc=1&eyJhbGciOiJIUzI1NiJ9abcdefgh=',
      'hmac=ab12',
      'x_hmac=ab12',
      'access=ab12',
    ]) {
      assert.deepEqual(
        safeUrl(`https://files.example.com/ds.pdf?${query}`),
        { url: 'https://files.example.com/ds.pdf', query_left_out: true },
        query,
      )
    }
    assert.isUndefined(safeUrl('https://example.com/?q=keyboard+encoder')?.query_left_out)
  })

  test('only a web address is kept, and a long one is cut', () => {
    for (const value of ['not a url', 'file:///etc/passwd', 'javascript:alert(1)']) {
      assert.isNull(safeUrl(value), value)
    }
    const long = safeUrl(`https://example.com/${'a'.repeat(900)}`)!
    assert.lengthOf(long.url, TEXT_LIMITS.url)
    assert.isTrue(long.cut)
  })
})
