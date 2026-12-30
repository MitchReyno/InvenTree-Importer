import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { fakeTables, type Tables } from '#test/support/fake-tables.ts'
import { askedScope, chain, ORDERED_LOTS } from '#test/support/order-asked.ts'
import { ORDER_BATCH_DRAFT, orderBatch } from '#test/support/order-batch.ts'
import { held, heldLine, orderInput } from '#test/support/order-round.ts'
import {
  askedRound,
  encodeOrderReading,
  keepOrderReading,
  keptOrderReading,
  MAX_ORDER_READING_BYTES,
  sameRound,
} from './order-preparation.service.ts'

const COMMAND = testId('a', 7)
const LOT = testId('1', 1)

function asked(...args: Parameters<typeof askedScope>) {
  const { client, claims, scope } = askedScope(...args)
  return askedRound(client, claims, scope)
}

function planned(lines = [heldLine(2)]) {
  const { request, numbers, reading } = orderInput({ reading: { current: held(lines) } })
  return { request, numbers, reading, finishes: true }
}

function store() {
  const tables: Tables = { manual_order_reading: [] }
  const { pool } = fakeTables(tables)
  return { tables, client: pool as unknown as PoolClient }
}

describe('order-preparation.service', () => {
  test('a batch with no order asks for nothing, and one with an order brings its lots’ numbers', async () => {
    const { purchase_order: _order, ...settings } = orderBatch().settings_intent!.value
    const without = orderBatch({}, { lots: ORDERED_LOTS })
    without.settings_intent!.value = settings
    assert.isNull(await asked(without))
    assert.deepEqual((await asked())!.numbers, {
      [LOT]: { confirmed: [], read: [] },
    })
  })

  test('nothing more is looked at once the order can’t be asked for', async () => {
    const gone = { [ORDER_BATCH_DRAFT]: chain([{ outcome: 'gone' }]) }
    const { issues, numbers } = (await asked(undefined, gone))!
    assert.lengthOf(issues, 1)
    assert.isEmpty(numbers)
  })

  test('what a lot was said to be bought as is asked for, so taking it back is another ask', async () => {
    const said = {
      lot_id: LOT,
      part_pk: '29',
      part_subject_id: null,
      supplier_pk: '72',
      supplier_draft_id: null,
      numbers: [],
      supplier_part_pk: '3001',
      number: null,
      no_number: null,
    }
    const saying = (fields: Partial<typeof said>) =>
      asked(undefined, {}, { boughtAs: [{ ...said, ...fields }] })
    const chosen = await saying({})
    assert.deepEqual(chosen!.numbers[LOT]!.chosen, { pk: '3001' })
    assert.isFalse(sameRound(chosen, await asked()))
    // Said for another Part, so it no longer counts.
    assert.isTrue(sameRound(await saying({ part_pk: '30' }), await asked()))
  })

  test('two looks are the same until what is asked for changes', async () => {
    const first = await asked()
    assert.isTrue(sameRound(first, await asked()))
    assert.isTrue(sameRound(null, null))
    assert.isFalse(sameRound(first, null))
    const { purchase_order: order } = orderBatch().settings_intent!.value
    const linked = { purchase_order: { ...order!, receiving: 'link' as const } }
    assert.isFalse(sameRound(first, await asked(orderBatch(linked, { lots: ORDERED_LOTS }))))
    // A lot this round doesn't take was added since, which changes only what is said.
    assert.isTrue(sameRound(first, await asked(undefined, {}, { added: [testId('2', 2)] })))
    const known = {
      ...first!,
      numbers: { [LOT]: { confirmed: ['M-1'], read: [] } },
    }
    assert.isFalse(sameRound(first, known))
  })

  test('what an order was planned from is kept whole, and read back only as it was', async () => {
    const { client, tables } = store()
    assert.isNull(await keptOrderReading(client, COMMAND))
    const plan = planned()
    const encoded = encodeOrderReading(plan)
    assert('bytes' in encoded)
    await keepOrderReading(client, COMMAND, encoded.bytes)
    assert.deepEqual(await keptOrderReading(client, COMMAND), plan)
    tables.manual_order_reading![0]!.reading_bytes = Buffer.from('{}')
    await expect(keptOrderReading(client, COMMAND)).rejects.toThrow()
  })

  test('orders with more lines than can be kept stop the round', () => {
    const line = heldLine(2, { sku: 'S'.repeat(200) })
    const most = Math.ceil(MAX_ORDER_READING_BYTES / 200)
    const encoded = encodeOrderReading(planned(Array.from({ length: most }, () => line)))
    assert.strictEqual('issue' in encoded && encoded.issue.code, 'order_capacity')
  })
})
