import { assert, describe, test } from 'vitest'
import { answer } from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { researchingLot } from '#test/support/research-lot.ts'
import { transaction } from '#/db/database.ts'
import { heldAmendments } from './reads.service.ts'

useSystemClock()

describe('selectHeldAmendments', () => {
  test('an amendment is held until Match drops it, and one that asks until it is answered', async (t) => {
    const lot = await researchingLot(t)
    const { fixture, batchId } = lot.batch
    const held = async () => [
      ...(await transaction(fixture.db.pool, (client) => heldAmendments(client, batchId))),
    ]
    assert.deepEqual(await held(), [])

    const amended = await lot.amend('LTST-C190KRKT')
    assert.deepEqual(await held(), [amended])
    await lot.settle()
    assert.deepEqual(await held(), [amended])
    await lot.identify('LTST-C190KGKT')
    await lot.settle()
    assert.deepEqual(await held(), [])

    await lot.end('failed')
    await lot.fresh(true)
    const asking = await lot.amend('LTST-C190KRKT')
    await lot.settle()
    assert.deepEqual(await held(), [asking])
    const question = openQuestion(await matchOf(fixture, batchId), lot.lotId)!
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      answer(question, 'new_part'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(await held(), [])

    // Decide again asks the same question under another ID.
    const again = await fixture.http(`/batches/${batchId}/match/lots/${lot.lotId}/question`, {})
    assert.strictEqual(again.status, 200, JSON.stringify(again.value))
    assert.deepEqual(await held(), [asking])
  })
})
