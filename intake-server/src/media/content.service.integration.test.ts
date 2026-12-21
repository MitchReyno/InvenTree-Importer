import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { publishedFieldFigure, temporaryStore } from '#test/support/field-figures.ts'
import { transaction } from '#/db/database.ts'
import { mediaContent } from './content.service.ts'
import { mediaEditor } from '#test/support/media-removal.ts'

useSystemClock()

describe('media content', () => {
  test('a field-question figure is served once rendered, refused while preparing or failed, and gone with its photo', async (t) => {
    const { batch, proposalId, reel } = await publishedFieldFigure(t)
    const { fixture, batchId } = batch
    const store = await temporaryStore(t, fixture.db.pool)
    // The web app's role holds the media grants only when it serves media.
    await fixture.stop()
    await fixture.start({ mediaStore: store })
    const content = mediaContent(fixture.api.pool, fixture.config, store)
    const shown = (field = 'quantity') =>
      content.proposalFigure(batchId, { proposalId, field, index: 1 }, 'view')
    const setRender = (state: string, digest: string | null) =>
      fixture.db.pool.query(
        `UPDATE processing_figure_render r SET state=$2, settled_at=now(),
             view_digest=decode($3,'hex'), thumb_digest=decode($3,'hex')
           FROM processing_proposal_figure f
          WHERE f.proposal_id=$1 AND r.purpose='view' AND r.recipe_digest=f.recipe_digest`,
        [proposalId, state, digest],
      )

    await expect(shown()).rejects.toMatchObject({ code: 'figure_preparing' })
    await expect(shown('packaging')).rejects.toMatchObject({ code: 'not_found' })
    await setRender('failed', null)
    await expect(shown()).rejects.toMatchObject({ code: 'figure_render_failed' })

    const bytes = Buffer.from('field figure view')
    const blob = await transaction(fixture.db.pool, async (client) => {
      const published = await store.publish(client, bytes)
      await client.query(
        "INSERT INTO media_blob(digest,byte_size) VALUES(decode($1,'hex'),$2) ON CONFLICT DO NOTHING",
        [published.digest, bytes.length],
      )
      return published
    })
    await setRender('ready', blob.digest)
    const served = await shown()
    assert.deepEqual([served.mediaType, served.bytes.equals(bytes)], ['image/webp', true])

    await mediaEditor(fixture.api.pool, fixture.config, batchId).applied({
      kind: 'remove',
      evidence_ids: [reel.source.evidence_id],
    })
    await expect(shown()).rejects.toMatchObject({ code: 'not_found' })
  })
})
