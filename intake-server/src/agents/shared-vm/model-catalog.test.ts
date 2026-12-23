import { assert, describe, expect, test } from 'vitest'
import { guestCatalogAnswer } from './model-catalog.ts'

const VERSION_A = 'a1'.repeat(16)

describe('model-catalog', () => {
  test('only the worker finds a list not listed: a guest saying so is refused', () => {
    expect(() => guestCatalogAnswer({ model_catalog_failure: 'not_listed' })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
  })

  test('a version 2 catalogue answer names its version and source, with exact keys', () => {
    const read = { version_id: VERSION_A, source: 'api', cli_version: null, raw: [] }
    assert.deepEqual(guestCatalogAnswer({ model_catalog: read }), {
      kind: 'read',
      read: { versionId: VERSION_A, source: 'api', cliVersion: null, raw: [] },
    })
    const refused = [
      // A version 1 answer, which names a generation.
      { generation: 'rev-a', cli_version: null, raw: [] },
      { ...read, version_id: 'rev-a' },
      { ...read, source: 'host' },
      { ...read, extra: true },
      { version_id: VERSION_A, cli_version: null, raw: [] },
    ]
    for (const answer of refused) {
      expect(() => guestCatalogAnswer({ model_catalog: answer })).toThrow(
        expect.objectContaining({
          message: 'invalid_model_catalog',
        }),
      )
    }
    expect(() => guestCatalogAnswer({ model_catalog_generation: VERSION_A })).toThrow(
      expect.objectContaining({
        message: 'invalid_model_catalog',
      }),
    )
  })
})
