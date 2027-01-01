import { assert, describe, test } from 'vitest'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { sessionManifest } from './session-manifest.ts'

describe('session-manifest', () => {
  test('a sealed manifest is returned as it was sent', () => {
    const { manifest } = sessionPrincipal({ stage: 'examine' })

    assert.strictEqual<unknown>(sessionManifest(manifest), manifest)
  })

  test('a value that is no session manifest is refused', () => {
    const { manifest } = sessionPrincipal({ stage: 'examine' })
    for (const value of [
      { ...manifest, schema_version: 'bench-intake-input/8' },
      { schema_version: 'bench-intake-input/7' },
      {},
      null,
      'text',
    ]) {
      assert.throws(() => sessionManifest(value), 'invalid_contract')
    }
  })
})
