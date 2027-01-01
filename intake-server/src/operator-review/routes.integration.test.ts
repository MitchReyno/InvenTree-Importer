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
          { expected_revision: stale, group_id: null, text },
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
      const missing = await fixture.http(`/batches/${randomUUID()}/operator-review`)
      assert.strictEqual(missing.status, 404)
      assert.strictEqual(missing.value.recovery, 'review')
    } finally {
      await fixture.dispose()
    }
  })
})
