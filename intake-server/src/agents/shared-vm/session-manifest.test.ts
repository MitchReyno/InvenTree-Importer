import { assert, describe, test } from 'vitest'
import { sessionLeadInputManifest } from '#/processing/session-input.ts'
import { notedMedia } from '#test/support/noted-media.ts'
import { sessionManifest } from './session-manifest.ts'

describe('session-manifest', () => {
  test('a sealed manifest is returned as it was sent', () => {
    const { capture, descriptor } = notedMedia()
    const manifest = sessionLeadInputManifest(capture, descriptor, {
      id: 'synthetic-session/1',
      web: { public_pages: false, prefer_datasheets: false },
    })

    assert.strictEqual<unknown>(sessionManifest(manifest), manifest)
  })

  test('a value that is no manifest of the version it names is refused', () => {
    for (const value of [
      { schema_version: 'bench-intake-input/7' },
      { schema_version: 'bench-intake-input/6' },
      {},
      null,
      'text',
    ]) {
      assert.throws(() => sessionManifest(value), 'invalid_contract')
    }
  })
})
