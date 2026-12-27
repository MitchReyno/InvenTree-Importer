import { assert, describe, test, vi } from 'vitest'
import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto, SessionInputDto } from '@invimport/contracts'
import { withoutRemovedMedia } from '#/processing/brief/brief-removal.service.ts'
import { openingManifest } from './turn-opening.service.ts'

vi.mock('#/processing/brief/brief-removal.service.ts', () => ({
  withoutRemovedMedia: vi.fn(async (_client, _batch, entries: unknown[]) => entries.slice(1)),
}))

describe('turn-opening', () => {
  const client = {} as PoolClient

  test('an input before /7 opens as it was sealed', async () => {
    const manifest = { schema_version: 'bench-intake-input/6' } as SessionInputDto
    assert.strictEqual(await openingManifest(client, manifest), manifest)
    assert.strictEqual(vi.mocked(withoutRemovedMedia).mock.calls.length, 0)
  })

  test('a /7 opening drops removed evidence from its inline pages, and leaves the sealed input', async () => {
    const pages = [{ sha256: 'inline', entries: ['removed', 'kept'] }, { sha256: 'stored' }]
    const manifest = {
      schema_version: 'bench-intake-input/7',
      batch_id: 'batch',
      brief: { version: 'sealed', pages },
    } as unknown as ProcessingInputV7Dto
    const sealed = structuredClone(manifest)
    const opening = await openingManifest(client, manifest)
    assert.deepEqual(opening, {
      ...sealed,
      brief: { version: 'sealed', pages: [{ sha256: 'inline', entries: ['kept'] }, pages[1]] },
    } as unknown as ProcessingInputV7Dto)
    assert.deepEqual(manifest, sealed)
  })
})
