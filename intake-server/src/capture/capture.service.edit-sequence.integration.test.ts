import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import type { CaptureEditDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { lockCaptureForEdit } from '#/capture/capture.service.ts'
import { withSessions } from '#test/support/session-questions.ts'
import { captureRevision } from '#test/support/batch-routes.ts'

useSystemClock()

describe('capture edit sequences', () => {
  test('several capture edits under one lock may only set a quantity or add a note', async () => {
    await withSessions(async ({ fixture, capture }) => {
      const revision = await captureRevision(fixture, capture.batch.id)
      // An archive then a note would check the note against the batch as it was before the archive.
      const archiveThenNote: CaptureEditDto[] = [
        { expected_revision: revision, change: { kind: 'batch', archived: true } },
        { expected_revision: revision, change: { kind: 'note', subject_id: null, text: 'Late.' } },
      ]
      await expect(
        transaction(fixture.api.pool, async (client) => {
          const locked = await lockCaptureForEdit(
            client,
            fixture.config,
            capture.batch.id,
            revision,
          )
          return locked.applyInOrder(archiveThenNote)
        }),
      ).rejects.toSatisfy(
        (value) =>
          ((error: { code?: string }) => error.code === 'capture_edit_sequence_unsupported')(
            value,
          ) === true,
      )
      assert.strictEqual(await captureRevision(fixture, capture.batch.id), revision)
    })
  })
})
