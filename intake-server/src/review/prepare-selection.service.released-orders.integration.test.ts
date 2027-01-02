import { assert, describe, test, type TestContext } from 'vitest'
import type { ManualRunDto } from '@invimport/contracts'
import { neverMade } from '#/execution/effects/state-rules.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { loseOrderSends, loseSends } from '#test/support/losing-rounds.ts'
import { orderedBatch } from '#test/support/ordered-batch.ts'
import { importRounds } from '#test/support/rounds.ts'

useSystemClock()

const KINDS = [
  'create_order',
  'order_note',
  'create_order_line',
  'issue_order',
  'create_stock',
  'complete_order',
] as const
type Kind = (typeof KINDS)[number]

/** A batch whose order has a note, and whose first round is lost one kind of step at a time. */
async function orderedRounds(t: TestContext) {
  const batch = await orderedBatch(t)
  const { fixture, fake } = batch
  await fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
  await batch.accepted({ ...batch.ordered(), notes: { batch: null, order: 'Two bags' } })
  const rounds = importRounds(fixture, batch)

  /** Applies a round to its end, with every send of `kind` lost before InvenTree has it. */
  const losing = (runId: string, kind: Kind) =>
    loseOrderSends(fixture.db.pool, rounds, runId, (state) => state.kind === kind)
  const again = async (runId: string, fact: 'may_prepare_again' | 'prepared_again') => {
    const { status, value } = await fixture.http(`/runs/${runId}`)
    assert.strictEqual(status, 200)
    return Object.fromEntries(
      (value as ManualRunDto).supported_effects!.map((item) => [item.kind, Boolean(item[fact])]),
    )
  }
  return { ...batch, ...rounds, losing, again }
}

describe('what each step of an order does after its round is over', () => {
  for (const kind of KINDS) {
    test(`a round that never made its ${kind}`, async (t) => {
      const { a, b, prepared, finishing, plan, approved, losing, again } = await orderedRounds(t)
      await prepared([a])
      const runId = await approved(await finishing(true, [a]))
      const states = await losing(runId, kind)
      // A note goes again only when the order itself does.
      const goesAgain = Object.fromEntries(
        states.map((state) => [
          state.kind,
          neverMade(state) && (state.kind !== 'order_note' || kind === 'create_order'),
        ]),
      )
      assert.strictEqual(goesAgain.create_stock, !['order_note', 'complete_order'].includes(kind))
      assert.deepEqual(await again(runId, 'may_prepare_again'), goesAgain)

      const lots = goesAgain.create_stock ? [a] : [b]
      await prepared(lots)
      const next = await finishing(true, lots)
      const { effects, operations } = await plan(next)
      const planned = [
        ...effects!.map((step) => step.kind as string),
        ...operations.map(() => 'create_stock'),
      ]
      assert.includeMembers(
        planned,
        Object.keys(goesAgain).filter((step) => goesAgain[step]),
      )
      await approved(next)
      // Leaving the order as it was offers nothing, but a later round can still issue or complete it.
      const left = states.filter(({ conflict }) => conflict === 'order_left_as_is')
      const leftKinds = left.map((state) => [state.kind, true])
      assert.lengthOf(left, kind === 'issue_order' || kind === 'complete_order' ? 1 : 0)
      const expected = { ...goesAgain, ...Object.fromEntries(leftKinds) }
      assert.deepEqual(await again(runId, 'prepared_again'), expected)
    })
  }

  test('only a later round takes up an order’s completion, whichever lots it has', async (t) => {
    const { a, b, prepared, finishing, approved, losing, again } = await orderedRounds(t)
    const runs: string[] = []
    for (const lot of [a, b]) {
      await prepared([lot])
      const runId = await approved(await finishing(true, [lot]))
      await losing(runId, 'complete_order')
      runs.push(runId)
    }
    const [first, second] = runs as [string, string]
    assert.isTrue((await again(first, 'prepared_again')).complete_order)
    assert.isFalse((await again(second, 'prepared_again')).complete_order)
  })

  test('a made-up supplier part isn’t offered once the round’s other lot has it', async (t) => {
    const batch = await orderedBatch(t, [])
    const { a, b, accepted, fixture, ordered, prepared } = batch
    await batch.fake.setOrderSetting('PURCHASEORDER_AUTO_COMPLETE', false)
    await accepted(ordered({ missing_sku: 'placeholder' }))
    const inherit = { mode: 'inherit' } as const
    const supplierOf = (supplier: { mode: 'clear' | 'inherit' }) => {
      const context = { supplier, purchase_date: inherit, tags: inherit }
      return accepted({ kind: 'lot', id: b, context })
    }
    await supplierOf({ mode: 'clear' })
    const rounds = importRounds(fixture, batch)
    const runId = await rounds.approved(await prepared([a, b]))
    const lost = ['add_supplier_part', 'create_stock']
    await loseSends(fixture.db.pool, rounds, runId, (kind) => lost.includes(kind))
    const made = async () => {
      const { value } = await fixture.http(`/runs/${runId}`)
      const steps = (value as ManualRunDto).supported_effects!
      return steps.find(({ kind }) => kind === 'add_supplier_part')!
    }
    assert.deepInclude(await made(), { wanted_by: [a], may_prepare_again: true })

    await supplierOf(inherit)
    await rounds.round([b])
    const step = await made()
    assert.notProperty(step, 'may_prepare_again')
    assert.strictEqual(step.prepared_again?.round_number, '2')
  })
})
