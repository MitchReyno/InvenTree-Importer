import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CaptureSnapshotDto, CaptureObservationDto } from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'

useSystemClock()

describe('observing a target record', () => {
  test('a proposed location absent from Capture is retained through a scoped read, and refused after a context change', async () => {
    const fixture = await manualFixture({ effects: true })
    try {
      const seeded = await fixture.seedCapture()
      const batchId = seeded.batch.id
      const context = fixture.config.targetContextId
      const observed = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '44',
        target_context_id: context,
      })
      assert.strictEqual(observed.status, 201, JSON.stringify(observed.value))
      const location = observed.value as CaptureObservationDto
      assert.strictEqual(location.target_context_id, context)
      assert.strictEqual(location.label, 'Location 44')
      // A proposal made in another context is refused before any target read.
      const other = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '45',
        target_context_id: randomUUID(),
      })
      assert.strictEqual(other.status, 409, JSON.stringify(other.value))
      assert.strictEqual((other.value as { code: string }).code, 'target_context_changed')
      // Binding the lot is the operator's lot edit with that observation.
      const batch = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const lot = batch.lots[0]
      const bound = await fixture.http(`/batches/${batchId}/edits`, {
        expected_revision: batch.revision,
        change: {
          kind: 'lot',
          id: lot.id,
          location: {
            mode: 'set',
            value: {
              observation_id: location.id,
              target_context_id: context,
              model: 'location',
              pk: '44',
            },
          },
        },
      })
      assert.strictEqual(bound.status, 200, JSON.stringify(bound.value))
      // Once the target context rotates, the proposal's context is no longer current: refused.
      const next = randomUUID()
      await fixture.db.pool.query('INSERT INTO target_context VALUES ($1,$2,2,$3)', [
        next,
        fixture.identity.target,
        Buffer.alloc(32, 1),
      ])
      await fixture.db.pool.query('UPDATE target SET current_context_id=$1 WHERE id=$2', [
        next,
        fixture.identity.target,
      ])
      const rotated = await fixture.http(`/batches/${batchId}/observations`, {
        model: 'location',
        pk: '46',
        target_context_id: context,
      })
      assert.strictEqual(rotated.status, 409, JSON.stringify(rotated.value))
      assert.strictEqual((rotated.value as { code: string }).code, 'target_context_changed')
    } finally {
      await fixture.dispose()
    }
  })
})
