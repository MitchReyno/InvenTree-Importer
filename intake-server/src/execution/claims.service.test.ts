import { DecodeError } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test, vi } from 'vitest'
import { cataloguePlan, DRAFTS, SMALL } from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun, LATER_RUN, newRecordsRun } from '#test/support/effects-run.ts'
import { fakeExecutor, journalCreate, RUN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { ORDER_DRAFT, orderLot, orderOf, orderPlan } from '#test/support/order-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderStepKey } from './effects/purchase-order-plan.ts'
import { claimsReader, saidNotMade, uploadClaimKey } from './claims.service.ts'

useSystemClock()

/** A `/5` run of two stock lines, whose creates InvenTree refuses or takes. */
async function stockRun({ refused = false } = {}) {
  const run = await newRecordsRun({ version: 5, makes: 'stock' }, ([method, kind]) =>
    method === 'sendSupported' && refused && kind === 'create_stock'
      ? caseNamed('stock_create_currency_unsupported').response
      : undefined,
  )
  const { targetId, operations } = run.plan
  const key = operations[0]!.contributionKey
  const hold = (runId: string | null) => {
    run.tables.executor_guard![0]!.active_run = runId
  }
  const lot = async () => (await claimsReader(run.client).lots(targetId, [key])).get(key)!
  /** The lot's claim by a second run, which follows the first's unless `replaces` says otherwise. */
  const claimAgain = async (replaces: string | null = RUN.runId) => {
    await run.approveLater(newRecordsPlan({ version: 5, makes: 'stock' }).plan)
    for (const row of run.tables.executor_operation!) {
      if (row.run_id === LATER_RUN.runId) {
        row.replaces_run_id = replaces
      }
    }
  }
  return { ...run, claimAgain, hold, lot }
}

describe('claims.service', () => {
  test('a refused step is released once its run is over, and not before', async () => {
    const { apply, hold, lot } = await stockRun({ refused: true })
    await apply()
    // The run is recovering another of its steps.
    hold(RUN.runId)
    assert.deepInclude((await lot()).last, { live: true, outcome: 'not_made' })
    hold(null)
    const { live, last } = await lot()
    assert.isNull(live)
    assert.deepInclude(last, { live: false, outcome: 'not_made', runId: RUN.runId })
  })

  test('what a run made, or can still send, stays claimed after it', async () => {
    const [made, waiting] = [await stockRun(), await stockRun()]
    await made.apply()
    made.hold(null)
    waiting.hold(null)
    assert.strictEqual((await made.lot()).live?.outcome, 'made')
    assert.strictEqual((await waiting.lot()).live?.outcome, 'waiting')
  })

  test('only the last claim of a chain can be live', async () => {
    const { apply, claimAgain, hold, lot } = await stockRun({ refused: true })
    await apply()
    await claimAgain()

    const again = await lot()
    assert.deepEqual(
      again.claims.map(({ runId, live }) => [runId, live]),
      [
        [RUN.runId, false],
        [LATER_RUN.runId, true],
      ],
    )
    // The first run recovers another of its steps: the lot is still the second's.
    hold(RUN.runId)
    assert.strictEqual((await lot()).live?.runId, LATER_RUN.runId)
  })

  test('a history that can’t have happened is refused, not guessed at', async () => {
    const twoFirst = await stockRun({ refused: true })
    await twoFirst.claimAgain(null)
    await expect(twoFirst.lot()).rejects.toThrow('claim_history_invalid')

    // Claimed again although the first run can still send it.
    const early = await stockRun()
    early.hold(null)
    await early.claimAgain()
    await expect(early.lot()).rejects.toThrow(DecodeError)
  })

  test('a lot only this run claims is told without reading a run', async (t) => {
    const { apply, claimAgain, client, hold, plan } = await stockRun({ refused: true })
    await apply()
    hold(null)
    const { contributionKey } = plan.operations[0]!
    const query = vi.spyOn(client, 'query')
    testCleanup(t).after(() => query.mockRestore())
    const others = () =>
      claimsReader(client).lotOfOthers(plan.targetId, contributionKey, LATER_RUN.runId)
    const own = await claimsReader(client).lotOfOthers(plan.targetId, contributionKey, RUN.runId)

    assert.isNull(own)
    assert.lengthOf(query.mock.calls, 1)
    await claimAgain()
    assert.strictEqual((await others())!.claims[0]!.runId, RUN.runId)
  })

  test('a plan from before effects plans keeps every claim', async () => {
    const run = fakeExecutor({ activeRun: null })
    const [line] = STOCK_PLAN.operations
    const lot = async () => {
      const { targetId } = STOCK_PLAN
      const key = line!.contributionKey
      return (await claimsReader(run.client).lots(targetId, [key])).get(key)!
    }
    assert.strictEqual((await lot()).live?.outcome, 'waiting')
    journalCreate(run.tables, line!.operationKey, { id: testId('f', 1), certainty: 'unknown' })
    assert.strictEqual((await lot()).live?.outcome, 'unknown')
  })

  test('a Part and its file are claimed by their own steps', async () => {
    const run = await newRecordsRun({ version: 5, makes: 'file' })
    await run.apply()
    run.tables.executor_guard![0]!.active_run = null
    const claims = claimsReader(run.client)

    const part = await claims.part(run.plan, run.plan.parts[0]!.subjectId)
    assert.deepInclude(part!.live, { operationKey: run.keys.createPart, outcome: 'made' })
    const uploads = await claims.uploads(run.plan, run.transfer.version.blobDigest)
    const [key, chain] = [...uploads][0]!
    assert.strictEqual(key, uploadClaimKey(chain.last.row))
    assert.deepInclude(chain.live, { operationKey: run.keys.file, outcome: 'made' })
    assert.isEmpty(saidNotMade(chain))
    assert.isNull(await claims.part(run.plan, DRAFTS.memory.draftId))
  })

  test('a new record is claimed by its draft', async () => {
    const { plan, keys } = cataloguePlan(SMALL.memory)
    const { client } = await effectsRun(plan)

    const claims = claimsReader(client)

    const { live } = (await claims.record(plan, DRAFTS.memory.draftId))!
    assert.deepInclude(live, { operationKey: keys.memory, outcome: 'waiting' })
    assert.isNull(await claims.record(plan, DRAFTS.acme.draftId))
  })

  test('every purchase order of a source is found, and none of its other records', async () => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(1), orderLot(2)] }))
    const { client } = await effectsRun(plan)
    const orders = await claimsReader(client).orders(plan)
    assert.deepEqual([...orders.keys()], [ORDER_DRAFT])
    const operationKey = orderStepKey(ORDER_DRAFT, 'create_order')
    assert.deepInclude(orders.get(ORDER_DRAFT)!.live, { operationKey, outcome: 'waiting' })

    const catalogue = cataloguePlan(SMALL.memory).plan
    const other = await effectsRun(catalogue)
    assert.isEmpty(await claimsReader(other.client).orders(catalogue))
  })
})
