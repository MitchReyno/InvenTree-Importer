import { testId } from '@invimport/contracts/testing'
import type { TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { ownedProfile } from '#test/support/executor-run.ts'
import {
  fakeExecutor,
  journalCreate,
  RUN,
  STOCK_PLAN,
  stockLine,
} from '#test/support/fake-executor.ts'
import { fakeStockServer } from '#test/support/fake-stock-server.ts'
import { verifyKnownStock } from './verification.service.ts'

useSystemClock()

const LINE = stockLine(1)
const CREATE = testId('9', 1)
const ITEM = {
  pk: '7101',
  part: LINE.part,
  location: LINE.location,
  quantity: LINE.quantity,
  barcode: LINE.barcode,
}

/** A run whose first line went as `creates` say, and a server holding `item`. */
async function verify(
  t: TestHooks,
  {
    creates = [{ id: CREATE }],
    answer,
    actorId = RUN.actorId,
    targetId = STOCK_PLAN.targetId,
  }: {
    creates?: Parameters<typeof journalCreate>[2][]
    answer?: Parameters<typeof fakeStockServer>[1]
    actorId?: string
    targetId?: string
  } = {},
) {
  const server = await fakeStockServer(t, answer ?? (() => ({ status: 200, body: ITEM })))
  const db = fakeExecutor({ origin: server.origin })
  for (const create of creates) {
    journalCreate(db.tables, LINE.operationKey, create)
  }
  const run = () =>
    verifyKnownStock(db.pool, ownedProfile(server.origin, { ...STOCK_PLAN, targetId }), {
      runId: RUN.runId,
      operationKey: LINE.operationKey,
      actorId,
    })
  return { ...db, server, run }
}

describe('verification.service', () => {
  test('the item a line created is read once and compared with the approval', async (t) => {
    const { run, server, tables } = await verify(t)

    const { intentId, ...found } = await run()

    assert.deepEqual(found, { remotePk: '7101', outcome: 'matches' })
    assert.deepEqual(
      server.requests.map(({ method, url }) => [method, url]),
      [['GET', '/api/stock/7101/']],
    )
    assert.deepInclude(tables.executor_verification![0], {
      intent_id: intentId,
      effect_intent_id: CREATE,
      outcome: 'matches',
    })
  })

  test('an item that is gone or changed says so, and an answer that proves neither does not', async (t) => {
    for (const [answer, outcome] of [
      [{ status: 404, body: {} }, 'missing_or_changed'],
      [{ status: 200, body: { ...ITEM, quantity: '9' } }, 'missing_or_changed'],
      [{ status: 200, body: { ...ITEM, pk: '7102' } }, 'missing_or_changed'],
      [{ status: 503, body: {} }, 'unavailable'],
      ['drop', 'unavailable'],
    ] as const) {
      const { run, tables } = await verify(t, { answer: () => answer })

      assert.strictEqual((await run()).outcome, outcome)
      const result = tables.executor_result!.at(-1)!
      assert.strictEqual(result.outcome, answer === 'drop' ? 'transport_loss' : 'response')
    }
  })

  test('each look at the item is its own attempt', async (t) => {
    const { run, tables } = await verify(t)

    await run()
    await run()

    const reads = tables.executor_intent!.filter((row) => row.kind === 'get_stock')
    assert.deepEqual(
      reads.map((row) => row.attempt),
      [1, 2],
    )
  })

  test('only a line with one proven create can be checked', async (t) => {
    const later = { id: testId('9', 2), attempt: 2 }
    const refused = [
      [],
      [{ id: CREATE, certainty: 'unknown' as const, remotePk: '7101' }],
      [{ id: CREATE }, later],
      [{ id: CREATE, inFlight: true }, later],
      // A refusal after the create does not explain it.
      [{ id: CREATE }, { ...later, certainty: 'none' as const }],
    ]
    for (const creates of refused) {
      const { run, server } = await verify(t, { creates })
      await expect(run()).rejects.toThrow('known_output_required')
      assert.lengthOf(server.requests, 0)
    }

    const resumed = await verify(t, { creates: [{ id: CREATE, certainty: 'none' }, later] })
    assert.strictEqual((await resumed.run()).outcome, 'matches')
  })

  test('another operator, or a server that is not the run’s, reads nothing', async (t) => {
    const stranger = await verify(t, { actorId: testId('7', 3) })
    const elsewhere = await verify(t, { targetId: testId('b', 9) })

    await expect(stranger.run()).rejects.toThrow('verification_actor_mismatch')
    await expect(elsewhere.run()).rejects.toThrow('verification_binding_mismatch')
    assert.lengthOf([...stranger.server.requests, ...elsewhere.server.requests], 0)
  })
})
