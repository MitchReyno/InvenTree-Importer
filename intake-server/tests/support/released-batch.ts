import { settingsSave } from '@invimport/contracts/testing'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { existingPartBatch } from './existing-part-batch.ts'
import { importRounds, type REFUSED_PRICE, type TAKEN_PRICE } from './rounds.ts'

import { snapshotOf, observe } from './batch-routes.ts'

/** Two lots for Part 144, whose price decides whether InvenTree takes their stock. */
export async function releasedBatch(
  t: TestContext,
  options?: Parameters<typeof existingPartBatch>[1],
) {
  const batch = await existingPartBatch(t, options)
  const { fixture, batchId, a, accepted } = batch
  const rounds = importRounds(fixture, batch)

  const price = async (to: typeof REFUSED_PRICE | typeof TAKEN_PRICE, id = a) => {
    const current = (await snapshotOf(fixture, batchId)) as CaptureSnapshotDto
    const held = current.stock.lots.find((lot) => lot.lot_id === id)?.price
    const base = { price: held ?? { mode: 'inherit' } }
    await accepted({ kind: 'lot', id, stock: { price: to, base } })
  }
  const review = async (lots = [a]) => {
    const { revision } = await snapshotOf(fixture, batchId)
    const scope = { expected_batch_revision: revision, selected_lot_ids: lots }
    return fixture.http(`/batches/${batchId}/reviews`, scope)
  }
  /** The kinds of step the lots' next round would have. */
  const planned = async () =>
    (await batch.plan(await batch.prepared())).effects!.map(({ kind }) => kind)
  const made = async () => (await fixture.fake.items()).length
  const shelf = randomUUID()
  /** Puts the batch's lots in one new location, inside the one InvenTree has as `parent`. */
  const inNewLocation = async (parent: string) =>
    accepted(
      settingsSave(await snapshotOf(fixture, batchId), {
        title: 'Two packets',
        default_location: { mode: 'draft', draft_id: shelf },
        intent: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [
          {
            draft_id: shelf,
            kind: 'location',
            value: {
              name: 'Shelf',
              description: '',
              parent: await observe(fixture, batchId, 'location', parent),
            },
          },
        ],
      }),
    )
  return { ...batch, ...rounds, price, review, planned, made, inNewLocation }
}
