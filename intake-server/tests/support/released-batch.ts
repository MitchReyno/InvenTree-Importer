import type { TestContext } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { existingPartBatch } from './existing-part-batch.ts'
import { importRounds, type REFUSED_PRICE, type TAKEN_PRICE } from './rounds.ts'
import { snapshot } from './stage-preparation.ts'

/** Two lots for Part 144, whose price decides whether InvenTree takes their stock. */
export async function releasedBatch(
  t: TestContext,
  options?: Parameters<typeof existingPartBatch>[1],
) {
  const batch = await existingPartBatch(t, options)
  const { fixture, batchId, a, accepted } = batch
  const rounds = importRounds(fixture, batch)

  const price = async (to: typeof REFUSED_PRICE | typeof TAKEN_PRICE, id = a) => {
    const current = (await snapshot(fixture, batchId)) as CaptureSnapshotDto
    const held = current.stock?.lots.find((lot) => lot.lot_id === id)?.price
    const base = { price: held ?? { mode: 'inherit' } }
    await accepted({ kind: 'lot', id, stock: { price: to, base } })
  }
  const review = async (lots = [a]) => {
    const { revision } = await snapshot(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: lots }
    return fixture.http(`/batches/${batchId}/reviews`, scope)
  }
  /** The kinds of step the lots' next round would have. */
  const planned = async () =>
    (await batch.plan(await batch.prepared())).effects!.map(({ kind }) => kind)
  const made = async () => (await fixture.fake.items()).length
  return { ...batch, ...rounds, price, review, planned, made }
}
