import type { CaptureLotStockEditDto, CaptureStockDefaultsEditDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { keepInserted } from '#test/support/driver-rows.ts'
import { captureSelections } from './schema.ts'
import {
  applyLotStockEdit,
  applyStockDefaults,
  carriedStock,
  requireStockCurrency,
  retainLotStock,
  stockDetailsFrom,
} from './stock-details.service.ts'

const owner = { batchId: 'batch', actorId: 'actor' }
const set = (value: unknown) => ({ mode: 'set', value })

type Row = [subjectId: string | null, field: string, value: unknown]

/** The batch's latest stock selections, and what is inserted over them. */
function selections(...rows: Row[]) {
  const written: Record<string, unknown>[] = []
  const { pool } = fakePool([
    { match: /^select distinct on .*"capture_selection"/s, reply: () => rows },
    {
      match: /^insert into "capture_selection"/,
      reply: keepInserted(captureSelections, written),
    },
  ])
  const writes = () => written.map((row) => [row.subjectId, row.field, row.value])
  return { client: pool as unknown as PoolClient, written, writes }
}

const rows = (...list: Row[]) =>
  list.map(([subject_id, field, value]) => ({ subject_id, field, value }))

describe('stock-details.service', () => {
  test('stock selections group into defaults and lots in ID order; others are ignored', () => {
    assert.deepEqual(
      stockDetailsFrom(
        rows(
          ['lot-2', 'stock_batch', set('B2')],
          ['lot-1', 'quantity', set('5')],
          [null, 'stock_currency', set('AUD')],
          ['lot-1', 'stock_batch', set('B1')],
          ['lot-1', 'stock_notes', set('N')],
        ),
      ),
      {
        defaults: { currency: set('AUD') },
        lots: [
          { lot_id: 'lot-1', batch: set('B1'), notes: set('N') },
          { lot_id: 'lot-2', batch: set('B2') },
        ],
      } as unknown as ReturnType<typeof stockDetailsFrom>,
    )
    assert.deepEqual(stockDetailsFrom(rows(['lot-1', 'quantity', set('5')])), {
      defaults: {},
      lots: [],
    })
  })

  test('a lot edit writes only the fields it changes, as the operator, at the new version', async () => {
    const store = selections(['lot', 'stock_batch', set('B1')], ['lot', 'stock_notes', set('N')])
    const edit = {
      base: { batch: set('B1'), notes: set('N') },
      batch: set('B2'),
      notes: set('N'),
    } as unknown as CaptureLotStockEditDto
    await applyLotStockEdit(store.client, owner, 'lot', edit, '7')

    assert.deepEqual(store.writes(), [['lot', 'stock_batch', set('B2')]])
    assert.include(store.written[0], { batchId: 'batch', actorId: 'actor', observationId: null })
    assert.strictEqual(String(store.written[0]!.version), '7')
  })

  test('an edit from a base that has moved writes nothing and names each field', async () => {
    const store = selections(['lot', 'stock_batch', set('theirs')])
    const edit = {
      base: { batch: set('B1'), notes: { mode: 'inherit' } },
      batch: set('mine'),
      notes: set('N'),
    } as unknown as CaptureLotStockEditDto

    await expect(applyLotStockEdit(store.client, owner, 'lot', edit, '7')).rejects.toMatchObject({
      code: 'stock_field_changed',
      statusCode: 409,
      fields: ['batch'],
    })
    assert.deepEqual(store.writes(), [])
  })

  test('an edit that names no base is refused by its own code', async () => {
    const edit = { base: {}, batch: set('B') } as unknown as CaptureLotStockEditDto

    await expect(
      applyLotStockEdit(selections().client, owner, 'lot', edit, '7'),
    ).rejects.toMatchObject({ code: 'stock_base_missing', statusCode: 422 })
  })

  test('a complete defaults edit unsets what it omits; a partial one leaves it', async () => {
    const stored: Row[] = [
      [null, 'stock_batch', set('B')],
      [null, 'stock_currency', set('AUD')],
    ]
    const edit = {
      base: {
        batch: set('B'),
        tags: { mode: 'unset' },
        packaging: { mode: 'unset' },
        currency: set('AUD'),
      },
      currency: set('NZD'),
    } as unknown as CaptureStockDefaultsEditDto
    const partial = selections(...stored)
    const complete = selections(...stored)
    await applyStockDefaults(partial.client, owner, edit, '7', { complete: false })
    await applyStockDefaults(complete.client, owner, edit, '7', { complete: true })

    assert.deepEqual(partial.writes(), [[null, 'stock_currency', set('NZD')]])
    assert.deepEqual(complete.writes(), [
      [null, 'stock_batch', { mode: 'unset' }],
      [null, 'stock_currency', set('NZD')],
    ])
  })

  test('new lots carry what every source agrees on, unknown where they differ', async () => {
    const details = stockDetailsFrom(
      rows(
        ['a', 'stock_batch', set('B')],
        ['a', 'stock_notes', set('one')],
        ['a', 'stock_tags', set(['x'])],
        ['a', 'stock_approximate', set(true)],
        ['b', 'stock_batch', set('B')],
        ['b', 'stock_notes', set('two')],
        ['b', 'stock_approximate', set(true)],
      ),
    )
    const carried = carriedStock(details, ['a', 'b'])
    const store = selections()
    await retainLotStock(store.client, owner, 'new', carried, '8')

    assert.deepEqual(carried, {
      batch: set('B'),
      tags: { mode: 'unknown' },
      notes: { mode: 'unknown' },
    } as unknown as typeof carried)
    assert.deepEqual(store.writes(), [
      ['new', 'stock_batch', set('B')],
      ['new', 'stock_tags', { mode: 'unknown' }],
      ['new', 'stock_notes', { mode: 'unknown' }],
    ])
    assert.deepEqual(carriedStock({ defaults: {}, lots: [] }, ['a']), {})
  })

  test('a priced active lot needs a currency of its own or by default', async () => {
    const price: Row = ['lot', 'stock_price', set({ amount: '1.50', currency: null })]
    const refused = expect.objectContaining({ code: 'price_currency_required', statusCode: 422 })

    await expect(
      requireStockCurrency(selections(price).client, 'batch', new Set()),
    ).rejects.toEqual(refused)
    await requireStockCurrency(selections(price).client, 'batch', new Set(['lot']))
    await requireStockCurrency(
      selections(price, [null, 'stock_currency', set('AUD')]).client,
      'batch',
      new Set(),
    )
  })
})
