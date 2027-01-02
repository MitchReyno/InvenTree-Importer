import type { BatchRecordsDto, RecordConfirmChangeDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { grantMedia } from '#/media/grants.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { records } from '#test/support/records-proposed.ts'

useSystemClock()

/** The first change a lot's own record offers. */
const offered = ({ records: all }: BatchRecordsDto, lotId: string) =>
  all
    .find(({ key }) => key === `stock_item:${lotId}`)
    ?.proposed_values?.flatMap(({ confirm }) => confirm ?? [])[0]

describe('confirming a proposed value', () => {
  test('is refused once its photo is removed, which leaves the Capture revision as it was', async (t) => {
    const formed = await formedBatch(t)
    const { fixture, batchId } = formed
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const led = await formed.lot('led 0603 red')
    const change = offered(await records(fixture, batchId), led.id)
    assert.ok(change, 'the lot offers nothing to confirm')
    const send = async (sent: RecordConfirmChangeDto, extra: object) =>
      fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: (await snapshotOf(fixture, batchId)).revision,
        change: sent,
        ...extra,
      })

    const photos = await fixture.db.pool.query<{ id: string }>(
      'SELECT id FROM media_evidence WHERE batch_id=$1',
      [batchId],
    )
    const { revision } = await snapshotOf(fixture, batchId)
    await mediaEditor(fixture.api.pool, fixture.config, batchId).applied({
      kind: 'remove',
      evidence_ids: photos.rows.map(({ id }) => id),
    })
    const before = await snapshotOf(fixture, batchId)
    assert.strictEqual(before.revision, revision)

    const refused = await send(change, { confirms_proposed: true })
    assert.strictEqual(refused.status, 409, JSON.stringify(refused.value))
    assert.strictEqual(refused.value.code, 'proposal_changed')
    assert.deepEqual(await snapshotOf(fixture, batchId), before)

    // The same value given by hand names no proposal, so only the revision is checked.
    const typed = await send(change, {})
    assert.strictEqual(typed.status, 200, JSON.stringify(typed.value))
  })
})
