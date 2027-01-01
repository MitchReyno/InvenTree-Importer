import type { MediaSnapshotDto, OperatorLotDto, OperatorReviewDto } from '@invimport/contracts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { editMedia } from '#/media/edit.service.ts'
import { mediaService } from '#/media/media.service.ts'
import { transaction } from '#/db/database.ts'
import { materializeWithMedia } from './media-material.service.ts'
import { prepare, snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { seedLinkedPhotos } from '#test/support/stage-images.ts'

useSystemClock()

/** One photo more than the 64 a Part or lot takes. */
const ONE_TOO_MANY = 65

describe('a Part or lot with more media than one takes', () => {
  const codes = (lot: OperatorLotDto) => lot.issues.map((found) => found.code)

  async function seeded(t: TestHooks) {
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch, partId, a, b } = await fixture.seedCapture()

    async function review() {
      const read = await fixture.http(`/batches/${batch.id}/operator-review`)
      assert.strictEqual(read.status, 200, JSON.stringify(read.value))
      const { lots } = read.value as OperatorReviewDto
      const of = (lotId: string) => lots.find((lot) => lot.lot_id === lotId)!
      return { a: of(a.id), b: of(b.id) }
    }

    /** What Review says of each lot's media being over the limit. */
    async function limits() {
      const lots = await review()
      const messages = (lot: OperatorLotDto) =>
        lot.issues.filter(({ code }) => code === 'media_scope_limit').map(({ message }) => message)
      return { a: messages(lots.a), b: messages(lots.b) }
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

    return { fixture, batchId: batch.id, partId, a, b, limits, review, unlink }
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

  test('is told beside media still being prepared, and an earlier review doesn’t count', async (t) => {
    const { fixture, batchId, partId, a, b, review } = await seeded(t)
    await prepare(fixture, batchId, [a.id, b.id])
    assert.strictEqual((await review()).a.review_state, 'reviewed')
    await seedLinkedPhotos(fixture, batchId, partId, ONE_TOO_MANY)
    await seedLinkedPhotos(fixture, batchId, partId, 1, { decoded: false })
    await seedLinkedPhotos(fixture, batchId, a.id, 1, { decoded: false })

    const lots = await review()

    assert.deepEqual(codes(lots.a), ['media_scope_limit', 'media_not_ready'])
    assert.deepEqual(codes(lots.b), ['media_scope_limit', 'media_not_ready'])
    assert.deepEqual(
      [lots.a.review_state, lots.b.review_state],
      ['changed_after_review', 'changed_after_review'],
    )
  })

  test('a change to the media of a Part over the limit changes what a dismissal was made on', async (t) => {
    const { fixture, batchId, partId, a, unlink } = await seeded(t)
    const [photo] = await seedLinkedPhotos(fixture, batchId, partId, ONE_TOO_MANY + 1)
    const { pool } = fixture.api
    const capture = await snapshotOf(fixture, batchId)

    async function facts() {
      const { subjects } = await transaction(pool, (client) =>
        materializeWithMedia(client, fixture.config, capture, [a.id], false),
      )
      return subjects.find((subject) => subject.subjectId === partId)!.factDigest.toString('hex')
    }

    const before = await facts()
    assert.strictEqual(await facts(), before)

    await unlink(photo!, partId)

    assert.notStrictEqual(await facts(), before)
  })

  test('a lot too much only together with its Part is told while one photo is prepared', async (t) => {
    const { fixture, batchId, partId, a, b, review } = await seeded(t)
    await seedLinkedPhotos(fixture, batchId, partId, 40)
    await seedLinkedPhotos(fixture, batchId, a.id, 24)
    await seedLinkedPhotos(fixture, batchId, a.id, 1, { decoded: false })

    const lots = await review()

    assert.deepEqual(codes(lots.a), ['media_not_ready', 'media_scope_limit'])
    assert.isEmpty(codes(lots.b), b.label)
  })
})
