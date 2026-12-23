import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART, STREAM } from '#test/support/fake-manual-run.ts'
import { RUN } from '#test/support/fake-executor.ts'

useSystemClock()

describe('mark-reviewed.service', () => {
  test('every selected lot and its shared Part is reviewed as it stands, once', async () => {
    const { events, review, tables } = fakeManualBatch()

    const result = await review()

    assert.deepEqual(result, {
      reviewed_subject_ids: [PART, ...LOTS],
      cursor: { stream_id: STREAM, sequence: '1' },
    })
    assert.sameMembers(
      tables.manual_review!.map((row) => row.subject_id),
      [PART, ...LOTS],
    )
    assert.isTrue(tables.manual_review!.every((row) => row.actor_id === RUN.actorId))
    assert.deepEqual(events(), [['manual_reviewed', { batch_id: BATCH, selected_lot_ids: LOTS }]])

    assert.deepEqual(await review(), result, 'the same request again')
    assert.lengthOf(tables.manual_review!, 3)
    assert.lengthOf(events(), 1)
  })

  test('only the lots selected are reviewed, with their Part', async () => {
    const { review, scope } = fakeManualBatch()
    const selected_lot_ids = [LOTS[1]!]

    assert.deepInclude(await review('key', { ...scope, selected_lot_ids }), {
      reviewed_subject_ids: [PART, LOTS[1]],
    })
  })

  test('nothing is reviewed on an older revision or while something still needs a decision', async () => {
    const { events, review, scope, tables } = fakeManualBatch()

    await expect(review('old', { ...scope, expected_batch_revision: '2' })).rejects.toMatchObject({
      code: 'revision_conflict',
    })
    // Without its note, nothing supports the second lot.
    tables.capture_note!.pop()
    await expect(review()).rejects.toMatchObject({ code: 'warning_unresolved' })

    assert.lengthOf(tables.manual_review!, 0)
    assert.lengthOf(events(), 0)
  })
})
