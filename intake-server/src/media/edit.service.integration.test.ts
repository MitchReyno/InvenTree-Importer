import { randomUUID } from 'node:crypto'
import type { MediaReceiptDto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { mediaService } from './media.service.ts'

useSystemClock()

describe('edit.service', () => {
  test('a PDF too long to preview can be cut once per range, and a failed cut says why', async (t) => {
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch } = await fixture.seedCapture()
    const media = mediaEditor(fixture.api.pool, fixture.config, batch.id)
    const uploaded = (await mediaService(fixture.api.pool, fixture.config, fixture.store!).upload(
      batch.id,
      randomUUID(),
      (await media.snapshot()).revision,
      'Data book',
      Buffer.from('%PDF-1.7 long'),
    )) as MediaReceiptDto
    const { id, digest } = uploaded.version
    const extract = (derivation_id: string) =>
      ({
        kind: 'derive',
        evidence_id: uploaded.evidence_id,
        derivation_id,
        recipe: {
          version: 'pdf-page-extract/1',
          source_version_id: id,
          source_digest: digest,
          first_page: 140,
          last_page: 142,
        },
      }) as const
    /** Records what the decoder made of the original, or of this derivation. */
    const settled = (command: string, state: string, reason: string | null) =>
      fixture.db.pool.query(
        `INSERT INTO media_decode_result(command_id,state,decoder_build,reason)
         SELECT id,$2,'edit-fixture/1',$3 FROM media_decode_command
         WHERE coalesce(derivation_id,version_id)=$1`,
        [command, state, reason],
      )
    const [first, again] = [randomUUID(), randomUUID()]

    // Until it is decoded nothing says the document opens at all.
    assert.deepInclude(await media.edit(extract(first)), { refused: 'invalid_recipe_source' })
    await settled(id, 'limit_exceeded', null)
    await media.applied(extract(first))
    const waiting = await media.applied(extract(again))
    assert.deepEqual(
      waiting.derivations.map((item) => [item.id, item.state]),
      [[first, 'queued']],
    )
    await expect(settled(first, 'ready', 'page_range_out_of_bounds')).rejects.toMatchObject({
      constraint: 'media_decode_result_reason_state_check',
    })
    await settled(first, 'unsupported', 'page_range_out_of_bounds')

    const { derivations } = await media.applied(extract(again))
    assert.deepEqual(
      derivations.map((item) => [item.id, item.state, item.extract_failure]).sort(),
      [
        [first, 'unsupported', 'page_range_out_of_bounds'],
        [again, 'queued', undefined],
      ].sort(),
    )
  })
})
