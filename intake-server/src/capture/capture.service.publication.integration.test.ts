import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingFixture } from '#test/support/processing.ts'
import { lockCaptureForEdit, captureService } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'

useSystemClock()

describe('capture edit publication', () => {
  test('capture lock/apply/publish enforces one edit and one final event, with rollback on missing publication', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const before = await fixture.http(`/batches/${capture.batch.id}`)
      const edit = {
        expected_revision: capture.batch.revision,
        change: {
          kind: 'lot' as const,
          id: capture.packetA.id,
          quantity: { mode: 'set' as const, value: '41' },
        },
      }
      await expect(() =>
        transaction(fixture.api.pool, async (client) => {
          const locked = await lockCaptureForEdit(
            client,
            fixture.config,
            capture.batch.id,
            capture.batch.revision,
          )
          await locked.apply(edit)
        }),
      ).rejects.toThrow(/capture_publication_required/)
      assert.deepEqual((await fixture.http(`/batches/${capture.batch.id}`)).value, before.value)

      await expect(() =>
        transaction(fixture.api.pool, async (client) => {
          const locked = await lockCaptureForEdit(
            client,
            fixture.config,
            capture.batch.id,
            capture.batch.revision,
          )
          await locked.publish()
        }),
      ).rejects.toThrow(/capture_edit_publication_order/)
      await expect(() =>
        transaction(fixture.api.pool, async (client) => {
          const locked = await lockCaptureForEdit(
            client,
            fixture.config,
            capture.batch.id,
            capture.batch.revision,
          )
          await locked.apply(edit)
          await locked.apply(edit)
        }),
      ).rejects.toThrow(/capture_edit_already_applied/)
      await expect(() =>
        transaction(fixture.api.pool, async (client) => {
          const locked = await lockCaptureForEdit(
            client,
            fixture.config,
            capture.batch.id,
            capture.batch.revision,
          )
          await locked.apply(edit)
          await locked.publish()
          await locked.publish()
        }),
      ).rejects.toThrow(/capture_edit_publication_order/)
      assert.deepEqual((await fixture.http(`/batches/${capture.batch.id}`)).value, before.value)

      const saved = await captureService(fixture.api.pool, fixture.config).edit(
        capture.batch.id,
        randomUUID(),
        edit,
      )
      const final = await fixture.http(`/batches/${capture.batch.id}`)
      assert.deepEqual(saved, final.value, 'public response cursor reflects the committed event')
      assert.strictEqual(
        BigInt(final.value.cursor.sequence),
        BigInt(before.value.cursor.sequence) + 1n,
      )
      assert.strictEqual(
        (await fixture.db.pool.query('SELECT count(*) FROM capture_edit_publication')).rows[0]
          .count,
        '0',
      )
    } finally {
      await fixture.dispose()
    }
  })
})
