import { assert, describe, test } from 'vitest'
import type { TestHooks } from '@invimport/test-kit'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { processingService } from '#/processing/processing.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { grantManual } from '#/review/grants.ts'
import { manualService } from '#/review/manual.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { poolUse } from '#test/support/pool-use.ts'
import { recordsWithProcessing } from '#test/support/records-read.ts'
import { projectAttention } from './projection.ts'
import { attentionReader } from './reader.service.ts'

useSystemClock()

const ONE_ITEM = '16 MHz crystal'
const FIVE_ITEMS = `${ONE_ITEM}; LED 0603 red ×500; LED 0603 blue ×40; 8 MHz crystal; 12 MHz crystal`

/** A batch whose lead formed a lot from each item of the note, each with its sessions queued. */
async function queuedBatch(t: TestHooks, note: string) {
  const batch = await formedBatch(t, { note })
  const { fixture, batchId } = batch
  await grantManual(fixture.db.pool, fixture.api.name, 'api')
  const { lots } = await batch.read()
  let sessions = 0
  for (const lot of lots) {
    sessions += (await batch.successors(lot.id)).length
  }
  const pool = fixture.api.pool
  const config = { ...fixture.config, mediaEnabled: true } as ManualConfig
  const records = recordsReader(pool, fixture.config, fixture.config, true)
  const read = attentionReader(pool, config, records.withProcessing)
  return { pool, config, fixture, batchId, lots, sessions, read: () => read(batchId) }
}

describe('the attention read of a batch', () => {
  test('holds one connection, and asks little more for each lot the batch adds', async (t) => {
    const few = await queuedBatch(t, ONE_ITEM)
    const many = await queuedBatch(t, FIVE_ITEMS)
    const added = many.lots.length - few.lots.length
    assert.strictEqual(added, 4)
    assert.strictEqual(many.sessions - few.sessions, 2 * added)

    const small = await poolUse(few.pool, few.read)
    const large = await poolUse(many.pool, many.read)

    assert.deepEqual([small.mostHeld, large.mostHeld], [1, 1])
    // 7 when written, most of them Match's. Asking how each session goes on makes it 28, and a
    // transaction for each projection 42.
    const perLot = (large.sent.length - small.sent.length) / added
    assert.isAtMost(perLot, 15, `${small.sent.length} then ${large.sent.length} statements`)
  })

  test('says what the screens’ own reads say', async (t) => {
    const { pool, config, fixture, batchId, read } = await queuedBatch(t, FIVE_ITEMS)
    const { records, fieldQuestions, flags, match, matchWork, stageWork } =
      await recordsWithProcessing(pool, fixture.config, batchId, { mediaEnabled: true })
    // The Processing screen's read, which also says how each session goes on.
    const processing = await processingService(pool, fixture.config, lockCaptureForEdit).read(
      batchId,
    )
    assert.isTrue(processing.jobs.some((job) => job.continuation))

    const expected = projectAttention({
      batchId,
      processing,
      fieldQuestions,
      flags,
      review: await operatorReviewService(pool, config).read(batchId),
      manual: await manualService(pool, config, undefined, undefined).workspace(batchId),
      records,
      match,
      matchWork,
      stageWork,
    })
    assert.deepEqual(await read(), expected)
  })
})
