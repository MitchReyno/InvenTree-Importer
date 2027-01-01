import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { transaction } from '#/db/database.ts'
import { answerEffect } from '#test/support/create-answers.ts'
import { fifthEffectsFixture, type FourthEffects } from '#test/support/fourth-effects.ts'
import { cancelRun } from './authority.service.ts'
import { claimsReader } from './claims.service.ts'

useSystemClock()

/** A currency InvenTree doesn't offer, so it refuses the stock with a 400. */
const REFUSED = {
  details: { purchase_price: '1', purchase_price_currency: 'XAU' },
}
const ALREADY = 'original_contribution_already_approved'

async function setUp(t: TestContext) {
  const f = await fifthEffectsFixture()
  testCleanup(t).after(() => f.dispose())
  return f
}

/** The claims on one lot, oldest first, and the live one's run. */
async function lotClaims(f: FourthEffects, lot: 'a' | 'b' = 'a') {
  const key = f.capture[lot].contribution_key
  const chain = await transaction(f.fixture.db.pool, async (client) =>
    (await claimsReader(client).lots(f.input({}).targetId, [key])).get(key),
  )
  return {
    runs: chain?.claims.map(({ runId, live, outcome }) => ({ runId, live, outcome })) ?? [],
    live: chain?.live?.runId ?? null,
  }
}

const posts = async (f: FourthEffects) => (await f.requests('POST', '/api/stock/')).length

describe('claims.service', () => {
  describe('a lot whose run settled', () => {
    test('can be approved again once InvenTree refused its stock, and is then claimed once', async (t) => {
      const f = await setUp(t)
      const first = await f.reserve({ operations: [f.stock('a', REFUSED)] })
      assert.strictEqual((await lotClaims(f)).live, first.runId)
      assert.strictEqual((await f.apply(first.runId)).state, 'settled_incomplete')
      assert.isNull((await lotClaims(f)).live)

      const second = await f.reserve({ operations: [f.stock('a', { ...REFUSED, quantity: '18' })] })
      assert.strictEqual((await f.apply(second.runId)).state, 'settled_incomplete')
      const third = await f.reserve()
      assert.strictEqual((await f.apply(third.runId)).state, 'settled_complete')

      assert.deepEqual(await lotClaims(f), {
        runs: [
          { runId: first.runId, live: false, outcome: 'not_made' },
          { runId: second.runId, live: false, outcome: 'not_made' },
          { runId: third.runId, live: true, outcome: 'made' },
        ],
        live: third.runId,
      })
      await expect(f.reserve()).rejects.toThrow(ALREADY)
      assert.lengthOf(await f.fixture.fake.items(), 1)
      // Each earlier run still reads back whole.
      assert.strictEqual((await f.snapshot(first.runId)).state, 'settled_incomplete')
    })

    test('stays claimed while its step can be resumed, and once its item is made, even if deleted', async (t) => {
      const f = await setUp(t)
      const { runId } = await f.reserve({ operations: [f.stock('a'), f.stock('b')] })
      // Cancelled once A is made, so B is never sent and nothing rules it out.
      const cancel = () =>
        transaction(f.fixture.db.pool, (client) =>
          cancelRun(client, runId, f.fixture.identity.actor),
        )
      await f.apply(runId, {
        checkpoint: async (name) => {
          if (name === 'result_committed' && (await posts(f)) === 1) {
            await cancel()
          }
        },
      })
      assert.strictEqual((await f.snapshot(runId)).state, 'settled_incomplete')
      assert.deepEqual((await lotClaims(f, 'b')).runs, [{ runId, live: true, outcome: 'waiting' }])
      await expect(f.reserve({ operations: [f.stock('b')] })).rejects.toThrow(ALREADY)

      const [item] = await f.fixture.fake.items()
      await f.fixture.fake.deleteItem(item!.pk)
      await f.apply(runId, {
        recoveryIds: [await f.recover(runId, f.capture.a.id, 'verify_effect')],
      })
      assert.deepEqual((await lotClaims(f)).runs, [{ runId, live: true, outcome: 'gone' }])
      await expect(f.reserve()).rejects.toThrow(ALREADY)
    })

    test('stays claimed while its result is unknown, and is released once nothing was made', async (t) => {
      const f = await setUp(t)
      const { runId } = await f.reserve()
      await f.fixture.fake.fault('drop_response')
      assert.strictEqual((await f.apply(runId)).state, 'recovery_required')
      await f.fixture.fake.fault('none')
      const [item] = await f.fixture.fake.items()
      assert.deepEqual((await lotClaims(f)).runs, [{ runId, live: true, outcome: 'unknown' }])
      await expect(f.reserve()).rejects.toThrow('source_')

      await f.fixture.fake.deleteItem(item!.pk)
      await answerEffect(f, runId, f.capture.a.id, { kind: 'settle_not_made', shownPks: [] })
      assert.deepEqual((await lotClaims(f)).runs, [{ runId, live: false, outcome: 'not_made' }])
      const again = await f.reserve()
      assert.strictEqual((await f.apply(again.runId)).state, 'settled_complete')
      assert.strictEqual(await posts(f), 2)
    })
  })

  test('two approvals racing for one released lot can’t both claim it', async (t) => {
    const f = await setUp(t)
    const first = await f.reserve({ operations: [f.stock('a', REFUSED)] })
    await f.apply(first.runId)
    const results = await Promise.allSettled([f.reserve(), f.reserve()])
    assert.sameMembers(
      results.map(({ status }) => status),
      ['fulfilled', 'rejected'],
    )
    assert.lengthOf((await lotClaims(f)).runs, 2)
  })
})
