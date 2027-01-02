import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE } from '#test/support/rounds.ts'
import { processing, settle } from '#test/support/stage-preparation.ts'
import { answer } from '#test/support/match-lots.ts'
import { matchOf } from '#test/support/batch-routes.ts'
import { requestDriftedSearches } from './match.service.ts'
import { matchSearch } from './search.service.ts'
import { settlePendingSearches } from './settle.service.ts'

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

    const { questions } = await matchOf(fixture, batchId)
    const asked = questions.find(({ lot_id, state }) => lot_id === a && state === 'open')!
    await apply(runId)

    // What it asks is over, so an answer waits for the search that asks afresh.
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${asked.id}/answers`,
      answer(asked, 'already_imported'),
    )
    assert.strictEqual(answered.status, 409, JSON.stringify(answered.value))
    assert.strictEqual((answered.value as { code: string }).code, 'match_waiting')

    assert.notStrictEqual(await question(), 'contribution')
  })

  test('a lot left out as already added is asked about once its round is over', async (t) => {
    const { fixture, batchId, a, price, prepared, approved, apply } = await releasedBatch(t)
    const open = async () => {
      const { questions } = await matchOf(fixture, batchId)
      return questions.find(({ lot_id, state }) => lot_id === a && state === 'open')
    }
    const decide = async (option: string) => {
      const question = (await open())!
      const path = `/batches/${batchId}/match/questions/${question.id}/answers`
      const answered = await fixture.http(path, answer(question, option))
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    }
    const sweep = () => requestDriftedSearches(fixture.api.pool, processing(fixture))
    await price(REFUSED_PRICE)
    const runId = await approved(await prepared())
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
    await settle(fixture)
    await decide('already_imported')
    assert.isEmpty((await sweep()).searched, 'its round still has it')

    await apply(runId)
    assert.deepEqual((await sweep()).searched, [a])
    await settle(fixture)
    const asked = (await open())!
    assert.notStrictEqual(asked.kind, 'contribution')
    assert.include(asked.reason, 'is over and never added it')
    assert.isEmpty((await sweep()).searched)

    // Left out again, on what it was now asked, it stays so.
    await decide('already_imported')
    assert.isEmpty((await sweep()).searched)
    await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
    await settle(fixture)
    assert.isUndefined(await open())
  })

  for (const leftOut of [false, true]) {
    test(`with InvenTree away it is searched again once, and Check again asks it afresh${leftOut ? ', also when left out' : ''}`, async (t) => {
      const { fixture, batchId, a, price, prepared, approved, apply } = await releasedBatch(t)
      const { pool } = fixture.api
      const config = processing(fixture)
      const check = async () => {
        const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [a] })
        assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
      }
      const sweepOffline = async () => {
        const { searched } = await requestDriftedSearches(pool, config)
        await settlePendingSearches(pool, config, matchSearch(pool, config, undefined))
        return searched
      }
      await price(REFUSED_PRICE)
      const runId = await approved(await prepared())
      await check()
      await settle(fixture)
      if (leftOut) {
        const { questions: open } = await matchOf(fixture, batchId)
        const asked = open.find(({ lot_id, state }) => lot_id === a && state === 'open')!
        const path = `/batches/${batchId}/match/questions/${asked.id}/answers`
        const answered = await fixture.http(path, answer(asked, 'already_imported'))
        assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      }
      await apply(runId)

      assert.deepEqual(await sweepOffline(), [a])
      assert.deepEqual(await sweepOffline(), [])

      await check()
      await settle(fixture)
      const { questions } = await matchOf(fixture, batchId)
      const kinds = questions.filter(({ state }) => state === 'open').map(({ kind }) => kind)
      assert.notInclude(kinds, 'contribution')
      if (leftOut) {
        assert.isNotEmpty(kinds)
      }
    })
  }
})
