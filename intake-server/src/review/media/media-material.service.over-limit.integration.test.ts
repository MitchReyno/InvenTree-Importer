import type { MediaSnapshotDto, OperatorReviewDto } from '@invimport/contracts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { editMedia } from '#/media/edit.service.ts'
import { mediaService } from '#/media/media.service.ts'
import { prepare } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { seedLinkedPhotos } from '#test/support/stage-images.ts'

useSystemClock()

/** One photo more than the 64 a Part or lot takes. */
const ONE_TOO_MANY = 65

describe('a Part or lot with more media than one takes', () => {
  async function seeded(t: TestHooks) {
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch, partId, a, b } = await fixture.seedCapture()

    /** Each lot's problems with its media, as Review words them. */
    async function limits() {
      const read = await fixture.http(`/batches/${batch.id}/operator-review`)
      assert.strictEqual(read.status, 200, JSON.stringify(read.value))
      const { lots } = read.value as OperatorReviewDto
      const messages = (lotId: string) =>
        lots
          .find((lot) => lot.lot_id === lotId)!
          .issues.filter((found) => found.code === 'media_scope_limit')
          .map((found) => found.message)
      return { a: messages(a.id), b: messages(b.id) }
    }

    async function unlink(evidenceId: string, subjectId: string) {
      const { pool } = fixture.api
      const media = mediaService(pool, fixture.config, fixture.store!)
      const { revision } = (await media.snapshot(batch.id)) as MediaSnapshotDto
      await editMedia(pool, fixture.config, batch.id, randomUUID(), {
        expected_revision: revision,
        change: { kind: 'link', evidence_id: evidenceId, subject_id: subjectId, linked: false },
      })
    }

    return { fixture, batchId: batch.id, partId, a, b, limits, unlink }
  }

  test('blocks the lot alone until enough of its media is unlinked', async (t) => {
    const { fixture, batchId, a, b, limits, unlink } = await seeded(t)
    const [photo] = await seedLinkedPhotos(fixture, batchId, a.id, ONE_TOO_MANY)

    const over = await limits()

    assert.lengthOf(over.a, 1)
    assert.include(over.a[0], `“${a.label}”`)
    assert.isEmpty(over.b)
    const scope = {
      expected_batch_revision: (await fixture.http(`/batches/${batchId}`)).value.revision as string,
      selected_lot_ids: [a.id],
    }
    const reviewed = await fixture.http(`/batches/${batchId}/reviews`, scope)
    assert.deepEqual([reviewed.status, reviewed.value.code], [409, 'media_scope_limit'])
    const refused = await fixture.http(`/batches/${batchId}/preparations`, scope)
    assert.strictEqual(refused.value.status, 'blocked')
    assert.include(
      refused.value.issues.map((found: { code: string }) => found.code),
      'media_scope_limit',
    )
    assert.strictEqual((await prepare(fixture, batchId, [b.id])).status, 'prepared')

    await unlink(photo!, a.id)

    assert.isEmpty((await limits()).a)
    assert.strictEqual((await prepare(fixture, batchId, [a.id])).status, 'prepared')
  })

  test('names the Part to each of its lots, beside a lot’s own', async (t) => {
    const { fixture, batchId, partId, a, limits } = await seeded(t)
    await seedLinkedPhotos(fixture, batchId, partId, ONE_TOO_MANY)
    await seedLinkedPhotos(fixture, batchId, a.id, ONE_TOO_MANY)

    const over = await limits()

    assert.lengthOf(over.a, 2)
    assert.lengthOf(over.b, 1)
    assert.include(over.a, over.b[0])
    assert.match(over.b[0]!, /^The shared Part “/)
  })
})
