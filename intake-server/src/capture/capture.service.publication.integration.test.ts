import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingFixture } from '#test/support/processing.ts'
import { lockCaptureForEdit, captureService } from '#/capture/capture.service.ts'
import { verifyBytes } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { shownRegion } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { manualFixture } from '#test/support/manual.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'

import { snapshotOf, edit } from '#test/support/batch-routes.ts'

useSystemClock()

describe('capture edit publication', () => {
  const EXACT_REVISION = '9007199254740993'
  const NEXT_REVISION = '9007199254740994'
  const REOPENED_REVISION = '9007199254740995'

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

  test('an edit isn’t published with a same-item notice still to send', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const lots = [await batch.lot('led 0603 red'), await batch.lot('16 mhz crystal')]
    const [first, second] = lots.map((lot) => lot.evidence_observation_ids[0])
    await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: second,
      lot_id: lots[0].id,
    })
    const { revision, evidence_observations: shown } = await snapshotOf(fixture, batchId)
    const mark = (told: boolean) =>
      transaction(fixture.api.pool, async (client) => {
        const locked = await lockCaptureForEdit(client, fixture.config, batchId, revision)
        await locked.apply({
          expected_revision: revision,
          change: {
            kind: 'observation_same_item',
            observation_id: second,
            same_as: first,
            shown: shownRegion(shown, second)!,
            same_as_shown: shownRegion(shown, first),
          },
        })
        if (told) {
          await locked.tellLater()
        }
        await locked.publish()
      })

    await expect(mark(false)).rejects.toThrow(/capture_edit_publication_order/)
    assert.strictEqual((await snapshotOf(fixture, batchId)).revision, revision)
    await mark(true)
    assert.notStrictEqual((await snapshotOf(fixture, batchId)).revision, revision)
  })

  test('an omitted title and an explicit false keep exact capture history and JSON selections', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        EXACT_REVISION,
      ])
      const archive = {
        expected_revision: EXACT_REVISION,
        change: { kind: 'batch', archived: true },
      }
      const archived = await fixture.http(`/batches/${capture.batch.id}/edits`, archive)
      assert.strictEqual(archived.status, 200)
      assert.strictEqual(archived.value.revision, NEXT_REVISION)
      assert.strictEqual(archived.value.archived, true)
      assert.strictEqual(archived.value.title, capture.batch.title)
      const reopen = {
        expected_revision: NEXT_REVISION,
        change: { kind: 'batch', archived: false },
      }
      const reopened = await fixture.http(`/batches/${capture.batch.id}/edits`, reopen)
      assert.strictEqual(reopened.status, 200)
      assert.strictEqual(reopened.value.revision, REOPENED_REVISION)
      assert.strictEqual(reopened.value.archived, false)
      assert.strictEqual(reopened.value.title, capture.batch.title)
      assert.deepEqual(reopened.value.lots, capture.batch.lots)
      assert.deepEqual(reopened.value.parts, capture.batch.parts)
      const history = await fixture.db.pool.query(
        'SELECT revision,command_bytes,command_digest FROM capture_revision WHERE batch_id=$1 AND revision>=$2 ORDER BY revision',
        [capture.batch.id, NEXT_REVISION],
      )
      assert.deepEqual(
        history.rows.map((row) => row.revision),
        [NEXT_REVISION, REOPENED_REVISION],
      )
      for (const [index, row] of history.rows.entries()) {
        verifyBytes(row.command_bytes, row.command_digest)
        assert.strictEqual(
          row.command_bytes.toString('utf8'),
          canonical(index === 0 ? archive : reopen),
        )
      }
    } finally {
      await fixture.dispose()
    }
  })
})
