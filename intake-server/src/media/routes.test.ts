import { assert, describe, test } from 'vitest'
import { matchesEntityTag } from './routes.ts'

describe('routes', () => {
  test('conditional requests use weak comparison over the whole If-None-Match list', () => {
    const etag = '"' + 'a'.repeat(64) + '"'
    assert.strictEqual(matchesEntityTag(undefined, etag), false)
    assert.strictEqual(matchesEntityTag(etag, etag), true)
    assert.strictEqual(matchesEntityTag(`W/${etag}`, etag), true)
    assert.strictEqual(matchesEntityTag(`"other", ${etag}`, etag), true)
    assert.strictEqual(matchesEntityTag('*', etag), true)
    assert.strictEqual(matchesEntityTag('"other"', etag), false)
  })
})
