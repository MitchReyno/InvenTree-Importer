import { assert, describe, test, type TestContext } from 'vitest'
import type { ClaimsReader } from '#/execution/claims.service.ts'
import { LATER_RUN } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { lostRun, notMade } from '#test/support/lost-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { earlierStockAbsent } from './earlier-stock.service.ts'

const MINUTE = 60_000

/** A round whose first line made nothing by the operator's word and whose second was refused, and the next. */
async function laterRound(t: TestContext) {
  const reads: { instead?: Instead } = {}
  const run = await lostRun(t, { instead: (call) => reads.instead?.(call) })
  run.unmake()
  run.time.advance(6 * MINUTE)
  await run.answer(notMade())
  assert.strictEqual((await run.own()).conflict, 'create_not_made')
  reads.instead = ([, kind]) =>
    kind === 'create_stock' ? caseNamed('stock_create_currency_unsupported').response : undefined
  await run.apply([await run.recover(run.keys.stock, 'resume_effect')])
  assert.isTrue((await run.state(run.keys.stock)).rejected)
  reads.instead = undefined
  // The fake carries out a create before its reply is replaced.
  run.unmake()

  const { plan } = newRecordsPlan({ version: 4, makes: 'stock' })
  await run.approveLater(plan)
  for (const row of run.tables.executor_operation!) {
    row.replaces_run_id = row.run_id === LATER_RUN.runId ? RUN.runId : null
  }
  const calls = run.inventory.calls.length
  return {
    ...run,
    reads,
    /** What the later round asks and sends for its lines, in order. */
    async apply() {
      await run.applyRun(LATER_RUN.runId, plan)
      return run.inventory.calls
        .slice(calls)
        .map(([method, kind]) => (method === 'sendSupported' ? kind : method))
        .filter((name) => name === 'create_stock' || name === 'listNewestStock')
    },
    conflicts: () =>
      run.tables.executor_supported_conflict!.map(({ code, reason }) => code ?? reason),
  }
}

describe('earlier-stock.service', () => {
  test('looks once more just before the create, and only for a line said not made', async (t) => {
    const { apply, conflicts } = await laterRound(t)

    assert.deepEqual(await apply(), ['listNewestStock', 'create_stock', 'create_stock'])
    assert.notInclude(conflicts(), 'earlier_stock_found')
  })

  test('an item that landed since settles the line, and its others are still sent', async (t) => {
    const { addStock, apply, conflicts } = await laterRound(t)
    addStock('7205')

    assert.deepEqual(await apply(), ['listNewestStock', 'create_stock'])
    assert.include(conflicts(), 'earlier_stock_found')
  })

  test('a lot no other round claimed has no earlier round to read', async (t) => {
    const { context, deps, plan } = await lostRun(t)
    const unread = { lots: () => assert.fail('read an earlier round') } as unknown as ClaimsReader
    const transport = {} as Parameters<typeof earlierStockAbsent>[2]
    const [line] = plan.operations

    const next = await earlierStockAbsent(deps, context, transport, line!, undefined, unread)

    assert.strictEqual(next, 'create')
  })

  test('a look that fails sends nothing and settles nothing', async (t) => {
    const { apply, conflicts, reads } = await laterRound(t)
    reads.instead = ([method]) =>
      method === 'listNewestStock' ? { status: 503, body: {} } : undefined

    assert.deepEqual((await apply()).slice(0, 1), ['listNewestStock'])
    assert.notInclude(conflicts(), 'earlier_stock_found')
  })
})
