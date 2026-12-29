import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import {
  askedScope,
  chain,
  INTENT,
  ORDERED_LOTS,
  RUN,
  type Chains,
  type MadeRound,
} from '#test/support/order-asked.ts'
import {
  ORDER_BATCH_DRAFT,
  EXISTING_SUPPLIER,
  SAVED,
  lotSupplier,
  orderBatch,
} from '#test/support/order-batch.ts'
import { orderRound } from './order-request.service.ts'

const round = (...args: Parameters<typeof askedScope>) => {
  const { client, claims, scope, queries } = askedScope(...args)
  return { found: orderRound(client, claims, scope), queries }
}

const { purchase_order: ON } = orderBatch().settings_intent!.value
const off = orderBatch({ purchase_order: { ...ON!, enabled: false } }, { lots: ORDERED_LOTS })

describe('order-request.service', () => {
  test('nothing is looked at for a batch with no order and none before', async () => {
    const { found, queries } = round(off)
    assert.isNull(await found)
    assert.isEmpty(queries)
  })

  test('with the setting off, orders made before are still named, by every round that made one', async () => {
    const second = testId('d', 8)
    const orders = {
      [ORDER_BATCH_DRAFT]: chain([
        { outcome: 'not_made', live: false },
        { outcome: 'gone', pk: '12' },
      ]),
      [second]: chain([{ pk: '13' }], second),
    }
    const { request, issues } = (await round(off, orders).found)!
    assert.isNull(request.ask)
    assert.isEmpty(issues)
    assert.deepEqual(request.made, [
      { draftId: ORDER_BATCH_DRAFT, pk: '12' },
      { draftId: second, pk: '13' },
    ])
    assert.deepEqual(
      request.lots.map(({ onOrder }) => onOrder),
      [false],
    )
    // Approval compares them with preparation's, whatever order the claims come in.
    const reversed = Object.fromEntries(Object.entries(orders).toReversed())
    assert.deepEqual((await round(off, reversed).found)!.request.made, request.made)
  })

  test('a first order has nothing before it, and a later round adds to it', async () => {
    const first = (await round().found)!
    assert.isNull(first.request.ask!.prior)
    assert.deepEqual(
      first.otherLots.map(({ state }) => state),
      ['remaining'],
    )

    const orders = { [ORDER_BATCH_DRAFT]: chain([{}]) }
    const later = (await round(undefined, orders, { added: [testId('2', 2)] }).found)!
    assert.deepEqual(later.request.ask!.prior, { runId: RUN, intentId: INTENT, pk: '12' })
    assert.deepEqual(
      later.otherLots.map(({ state }) => state),
      ['added'],
    )
    assert.isEmpty(later.issues)
  })

  test('one never made is asked for again, whatever changed since', async () => {
    const never: MadeRound = { outcome: 'not_made', live: false, specDigest: 'ab'.repeat(32) }
    const { request, issues } = (await round(undefined, { [ORDER_BATCH_DRAFT]: chain([never]) })
      .found)!
    assert.isNull(request.ask!.prior)
    assert.isEmpty(issues)
  })

  test('an order a round can’t add to stops it before anything is read', async () => {
    const stopped: [MadeRound, string][] = [
      [{ specDigest: 'ab'.repeat(32) }, 'order_differs'],
      [{ outcome: 'gone' }, 'order_ended'],
      [{ outcome: 'gone', specDigest: 'ab'.repeat(32) }, 'order_ended'],
      [{ outcome: 'unknown' }, 'prior_record_unconfirmed'],
    ]
    for (const [before, code] of stopped) {
      const { request, issues } = (await round(undefined, { [ORDER_BATCH_DRAFT]: chain([before]) })
        .found)!
      assert.deepEqual(
        issues.map((issue) => issue.code),
        [code],
      )
      assert.isNull(request.ask)
    }
  })

  test('one the operator kept isn’t used, whatever the settings now say', async () => {
    for (const settings of [{}, { specDigest: 'ab'.repeat(32) }]) {
      const orders = { [ORDER_BATCH_DRAFT]: chain([{ outcome: 'kept', ...settings }]) }
      const [issue] = (await round(undefined, orders).found)!.issues
      assert.strictEqual(issue!.code, 'order_differs')
      assert.match(issue!.message, /^You kept order #12 as it is/)
    }
  })

  test('a round of lots from other suppliers isn’t stopped by the order', async () => {
    const { absent: _absent, selection } = EXISTING_SUPPLIER
    const other = { mode: 'set', value: { ...selection.reference, pk: '9' } } as const
    const snapshot = orderBatch({}, { lots: ORDERED_LOTS, context: [lotSupplier(1, other)] })
    const orders = { [ORDER_BATCH_DRAFT]: chain([{ outcome: 'gone' }]) }
    const { request, issues } = (await round(snapshot, orders).found)!
    assert.isEmpty(issues)
    assert.isNull(request.ask!.prior)
  })

  test('only the note of an order still to be made has to be one InvenTree keeps', async () => {
    const note = { ...SAVED, scope: 'order' as const, text: 'expression (x)' }
    const snapshot = orderBatch({}, { lots: ORDERED_LOTS, setting_notes: [note] })
    const codes = async (orders: Chains = {}) =>
      (await round(snapshot, orders).found)!.issues.map(({ code }) => code)
    assert.deepEqual(await codes(), ['stock_text_unsupported'])
    assert.isEmpty(await codes({ [ORDER_BATCH_DRAFT]: chain([{}]) }))
  })

  test('a deployment that can’t make one, or a batch with no supplier, says so', async () => {
    const codes = async ({ found }: ReturnType<typeof round>) =>
      (await found)!.issues.map(({ code }) => code)
    const older = round(undefined, {}, { capability: 'owned-fake-effects/4' })
    assert.deepEqual(await codes(older), ['order_unavailable'])
    const supplier = { absent: true, selection: { mode: 'unset' } } as const
    assert.deepEqual(await codes(round(orderBatch({ supplier }, { lots: ORDERED_LOTS }))), [
      'order_supplier_missing',
    ])
  })
})
