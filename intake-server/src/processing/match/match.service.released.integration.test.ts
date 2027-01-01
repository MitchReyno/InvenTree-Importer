import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE } from '#test/support/rounds.ts'
import { settle } from '#test/support/stage-preparation.ts'
import { matchOf } from '#test/support/batch-routes.ts'

useSystemClock()

describe('match.service, after a round that never added a lot', () => {
  test('a lot asked about as already added is searched again once its round is over', async (t) => {
    const { fixture, batchId, a, price, prepared, approved, apply } = await releasedBatch(t)
    const question = async () => {
      await settle(fixture)
      const { questions } = await matchOf(fixture, batchId)
      return questions.find(({ lot_id, state }) => lot_id === a && state === 'open')?.kind
    }
    await price(REFUSED_PRICE)
    const runId = await approved(await prepared())
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [a],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.strictEqual(await question(), 'contribution')

    await apply(runId)

    assert.notStrictEqual(await question(), 'contribution')
  })
})
