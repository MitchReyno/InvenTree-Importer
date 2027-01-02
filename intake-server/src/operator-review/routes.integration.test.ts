import { randomUUID } from 'node:crypto'
import type { OperatorReviewDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { snapshotOf } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('operator-review routes', () => {
  test('a command is saved once under its key, and each refusal says what the page should do', async () => {
    const fixture = await manualFixture()
    try {
      const { batch } = await fixture.seedCapture()
      const stale = (await snapshotOf(fixture, batch.id)).revision
      const key = randomUUID()
      const instruct = (text: string, usedKey: ReturnType<typeof randomUUID>) =>
        fixture.http(
          `/batches/${batch.id}/instructions`,
          { expected_revision: stale, group_id: null, text, base: '' },
          usedKey,
        )

      const saved = await instruct('Separate packets.', key)
      assert.strictEqual(saved.status, 200, JSON.stringify(saved.value))
      assert.strictEqual((await instruct('Separate packets.', key)).status, 200)

      const reused = await instruct('Another text.', key)
      const { correlation_id: _reused, ...reusedBody } = reused.value
      assert.deepEqual(
        [reused.status, reusedBody],
        [
          409,
          {
            code: 'payload_conflict',
            message: 'This request key was already used for a different command.',
            recovery: 'none',
          },
        ],
      )

      const late = await instruct('Another text.', randomUUID())
      const { correlation_id: _late, ...lateBody } = late.value
      assert.deepEqual(
        [late.status, lateBody],
        [
          412,
          {
            code: 'revision_conflict',
            message: 'Another client saved first. Your unsaved input has not been applied.',
            recovery: 'refresh',
          },
        ],
      )

      const read = await fixture.http(`/batches/${batch.id}/operator-review`)
      assert.deepEqual(
        (read.value as OperatorReviewDto).instructions.map(({ text }) => text),
        ['Separate packets.'],
      )
      const over = async (base: string, text: string) =>
        fixture.http(`/batches/${batch.id}/instructions`, {
          expected_revision: (await snapshotOf(fixture, batch.id)).revision,
          group_id: null,
          text,
          base,
        })
      const changed = await over('', 'Another text.')
      const { correlation_id: _changed, ...changedBody } = changed.value
      assert.deepEqual(
        [changed.status, changedBody],
        [
          412,
          {
            code: 'instructions_changed',
            message: 'Other instructions were saved first. Yours have not been saved.',
            recovery: 'refresh',
          },
        ],
      )
      const replaced = await over('Separate packets.', 'Another text.')
      assert.strictEqual(replaced.status, 200, JSON.stringify(replaced.value))
      assert.deepEqual(
        (replaced.value as OperatorReviewDto).instructions.map(({ text }) => text),
        ['Another text.'],
      )
      const missing = await fixture.http(`/batches/${randomUUID()}/operator-review`)
      assert.strictEqual(missing.status, 404)
      assert.strictEqual(missing.value.recovery, 'review')
    } finally {
      await fixture.dispose()
    }
  })
})
