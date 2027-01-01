import { assert, describe, test, type TestContext } from 'vitest'
import type { OperatorReviewDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE } from '#test/support/rounds.ts'

import { snapshotOf } from '#test/support/batch-routes.ts'
import { applyPreviewed } from '#test/support/previewed-commands.ts'

useSystemClock()

async function restructured(t: TestContext) {
  const batch = await releasedBatch(t)
  const { fixture, batchId, a, b } = batch
  /** The refusal of a change to the lots' structure, or null when it was made. */
  const restructure = async (change: object) => {
    const { revision } = await snapshotOf(fixture, batchId)
    const body = { expected_revision: revision, change }
    const { status, value } = await applyPreviewed(
      fixture.http,
      `/batches/${batchId}/restructures`,
      body,
    )
    return status === 200 ? null : (value.code as string)
  }
  const children = ['A1', 'A2'].map((label) => ({ label, quantity: '1' }))
  const lot = async () => {
    const { value } = await fixture.http(`/batches/${batchId}/operator-review`)
    return (value as OperatorReviewDto).lots.find(({ lot_id }) => lot_id === a)!
  }
  return {
    ...batch,
    lot,
    split: () => restructure({ kind: 'split_lot', lot_id: a, children }),
    merge: () =>
      restructure({
        kind: 'merge_lots',
        lot_ids: [a, b],
        label: 'Both',
        quantity: '2',
        part_subject_id: null,
        confirm_same_physical_contribution: true,
      }),
    move: () =>
      restructure({
        kind: 'move_lots',
        lot_ids: [a],
        destination: { kind: 'new', label: 'Another Part' },
      }),
    exclude: async () => {
      const { status, value } = await batch.edit({
        kind: 'lot_exclusion',
        lot_id: a,
        reason: 'Broken',
      })
      return status === 200 ? null : (value as { code: string }).code
    },
  }
}

describe('operator-review.service, after a round that never added a lot', () => {
  test('a refused lot isn’t approved any more, and can be split', async (t) => {
    const { exclude, lot, price, round, split } = await restructured(t)
    await price(REFUSED_PRICE)
    await round()

    assert.isFalse((await lot()).approved)
    assert.isNull(await split())
    // The lot is retired now, not claimed.
    assert.strictEqual(await exclude(), 'lot_retired')
  })

  test('a lot said not made can be moved or left out, but not split or merged', async (t) => {
    const { exclude, lot, merge, move, saidNotMade, split } = await restructured(t)
    await saidNotMade('drop_response')

    assert.isFalse((await lot()).approved)
    assert.strictEqual(await split(), 'lot_said_not_made')
    assert.strictEqual(await merge(), 'lot_said_not_made')
    assert.isNull(await move())
    assert.isNull(await exclude())
  })

  test('a lot its round added stays claimed', async (t) => {
    const { exclude, lot, move, round, split } = await restructured(t)
    await round()

    assert.isTrue((await lot()).approved)
    for (const change of [split, move, exclude]) {
      assert.strictEqual(await change(), 'lot_already_approved')
    }
  })
})
