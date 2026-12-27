import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { answerEffect } from '#test/support/create-answers.ts'
import { fifthEffectsFixture } from '#test/support/fourth-effects.ts'
import type { EffectsStockOperation } from './effects-plan.ts'
import { resumable } from './state-rules.ts'

useSystemClock()

/** Rounds of one lot, each of which the operator can say made nothing. */
async function rounds(t: TestContext) {
  const f = await fifthEffectsFixture()
  testCleanup(t).after(() => f.dispose())
  const { fake } = f.fixture
  const key = f.capture.a.id
  const stateOf = async (runId: string) =>
    (await f.states(runId)).find((state) => state.operationKey === key)!

  const round = async (
    fields: Partial<EffectsStockOperation> = {},
    options?: Parameters<typeof f.apply>[1],
  ) => {
    const { runId } = await f.reserve({ operations: [f.stock('a', fields)] })
    await f.apply(runId, options)
    return { runId, own: await stateOf(runId) }
  }
  /** A round whose create got no answer, and which the operator then says made nothing. */
  const saidNotMade = async (
    fields: Partial<EffectsStockOperation> = {},
    { landed = false } = {},
  ) => {
    await fake.fault('drop_response')
    const { runId } = await round(fields)
    await fake.fault('none')
    const pk = (await fake.items()).at(-1)!.pk
    if (landed) {
      // The answer is contradicted once, and the operator says the item isn't this lot's.
      await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })
      await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [pk] })
    } else {
      await fake.deleteItem(pk)
      await answerEffect(f, runId, key, { kind: 'settle_not_made', shownPks: [] })
    }
    assert.strictEqual((await stateOf(runId)).conflict, 'create_not_made')
    return { runId, pk }
  }
  /** The lost create's item lands after the answer, as `/api/stock/` stores it. */
  const land = (part = '144', quantity = '17') => fake.addItem({ part, location: '43', quantity })
  const posts = async () => (await f.requests('POST', '/api/stock/')).length
  return { f, fake, key, stateOf, round, saidNotMade, land, posts }
}

describe('earlier-stock.service', () => {
  test('stock an earlier round made after all stops each later round, until it is gone', async (t) => {
    const { f, fake, round, saidNotMade, land, posts } = await rounds(t)
    await saidNotMade()
    const landed = await land()

    // A corrected quantity doesn't hide it: the look is for what the first round sent.
    for (const quantity of ['17', '18']) {
      const { runId, own } = await round({ quantity })
      assert.deepInclude(own, { certainty: 'none', conflict: 'earlier_stock_found' })
      assert.deepEqual(own.existingRecord, { pk: landed, value: null })
      assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
    }
    assert.strictEqual(await posts(), 1)

    await fake.deleteItem(landed)
    const { own } = await round({ quantity: '18' })
    assert.strictEqual(own.certainty, 'confirmed')
    assert.strictEqual(await posts(), 2)
  })

  test('every earlier round is looked for, on the Part it was sent to', async (t) => {
    const { fake, round, saidNotMade, land } = await rounds(t)
    await fake.seedMatch({ parts: [{ pk: 145, name: 'RES-0145', image: null }] })
    await saidNotMade()
    await saidNotMade()
    await saidNotMade({ part: '145', quantity: '18' })
    const landed = await land()

    const { own } = await round({ part: '145', quantity: '18' })

    assert.strictEqual(own.conflict, 'earlier_stock_found')
    assert.strictEqual(own.existingRecord?.pk, landed)
  })

  test('an item the operator ruled out, or one that isn’t the lot’s, doesn’t stop it', async (t) => {
    const { round, saidNotMade, land } = await rounds(t)
    await saidNotMade({}, { landed: true })
    await land('144', '5')

    assert.strictEqual((await round()).own.certainty, 'confirmed')
  })

  test('a look InvenTree doesn’t answer sends nothing, and the line can be resumed', async (t) => {
    const { f, fake, key, stateOf, round, saidNotMade, posts } = await rounds(t)
    await saidNotMade()
    await fake.fault('stock_list_unavailable')
    const { runId, own } = await round()
    await fake.fault('none')
    assert.isTrue(resumable(own))
    assert.strictEqual(await posts(), 1)

    await f.apply(runId, { recoveryIds: [await f.recover(runId, key, 'resume_effect')] })

    assert.strictEqual((await stateOf(runId)).certainty, 'confirmed')
    assert.strictEqual(await posts(), 2)
  })

  test('a Part deleted since took its stock with it, so there is nothing to find', async (t) => {
    const { fake, round, saidNotMade } = await rounds(t)
    await fake.seedMatch({ parts: [{ pk: 145, name: 'RES-0145', image: null }] })
    await saidNotMade()
    await fake.deletePart('144')

    assert.strictEqual((await round({ part: '145' })).own.certainty, 'confirmed')
  })
})
