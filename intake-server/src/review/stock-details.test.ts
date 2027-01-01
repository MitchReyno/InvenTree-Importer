import { assert, describe, test } from 'vitest'
import { validate, type AgentStock, type CaptureStockDetailsDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { checkStockLineDetails } from '#/execution/effects/stock-line-details.ts'
import {
  lotStockDetails,
  plannedStockDetails,
  reviewedStockDetails,
  stockDetailIssues,
} from './stock-details.ts'

const LOT = testId('a', 1)
const FIFTH = 'owned-fake-effects/5'
type Lot = Omit<CaptureStockDetailsDto['lots'][number], 'lot_id'>

const set = <T>(value: T) => ({ mode: 'set' as const, value })
const tags = (count: number, name = 'tag') =>
  Array.from({ length: count }, (_, index) => `${name} ${index}`)

function resolved(
  lot: Lot = {},
  defaults: CaptureStockDetailsDto['defaults'] = {},
  agent?: AgentStock,
) {
  return lotStockDetails({ defaults, lots: [{ lot_id: LOT, ...lot }] }, LOT, agent)
}

const codes = (stock: ReturnType<typeof lotStockDetails>, capability: string | undefined = FIFTH) =>
  stockDetailIssues(LOT, stock, capability).map((found) => {
    validate('ManualIssue', found)
    assert.strictEqual(found.lot_id, LOT)
    return found.code
  })

/** Every issue-free lot must seal: the plan decoder accepts what these gates let through. */
function seals(stock: ReturnType<typeof lotStockDetails>) {
  assert.deepEqual(codes(stock), [])
  if (stock.details) {
    validate('ManualStockDetails', stock.details)
  }
  const planned = plannedStockDetails(stock.details)
  checkStockLineDetails(planned.details, planned.tags)
  return planned
}

describe('stock-details', () => {
  test('a lot with no selection has no details, on any deployment', () => {
    for (const stock of [lotStockDetails({ defaults: {}, lots: [] }, LOT, undefined), resolved()]) {
      assert.isUndefined(stock.details)
      assert.isUndefined(reviewedStockDetails(stock.details))
      assert.deepEqual(codes(stock, 'owned-fake-effects/4'), [])
      assert.deepEqual(seals(stock), { details: {}, tags: [] })
    }
  })

  test('the lot’s own values, then the batch’s, are planned as InvenTree stores them', () => {
    const stock = resolved(
      {
        tags: set(['shelf 3']),
        packaging: set({ kind: 'Tube', seal: 'sealed' as const }),
        condition: set('unopened' as const),
        notes: set(' Bent\r\n\tlead '),
        price: set({ amount: '1.50' }),
        approximate: set(true as const),
      },
      { batch: set('94\t02'), tags: set(['NOS']), currency: set('AUD') },
    )
    const written = {
      batch: '94 02',
      packaging: 'Tube, sealed',
      condition: 'unopened' as const,
      notes: 'Quantity is approximate.\n\nBent\n    lead',
      price: { amount: '1.5', currency: 'AUD' },
      tags: ['NOS', 'shelf 3'],
    }
    assert.deepEqual(stock.details, written)
    assert.deepEqual(reviewedStockDetails(stock.details), written)
    assert.deepEqual(seals(stock), {
      details: {
        batch: '94 02',
        packaging: 'Tube, sealed',
        status: '50',
        notes: written.notes,
        purchase_price: '1.5',
        purchase_price_currency: 'AUD',
      },
      tags: ['NOS', 'shelf 3'],
    })
  })

  test('an approximate quantity alone is noted, and text left empty by cleaning is not a detail', () => {
    assert.deepEqual(resolved({ approximate: set(true as const) }).details, {
      notes: 'Quantity is approximate.',
    })
    assert.isUndefined(resolved({ batch: set('\u200e') }).details)
  })

  test('an undecided detail is shown as not set, never written, bound or blocked', () => {
    const stock = resolved(
      { batch: { mode: 'unknown' }, tags: { mode: 'unknown' }, price: { mode: 'unknown' } },
      { batch: set('9402'), tags: set(['NOS']) },
    )
    assert.deepEqual(stock.details, { not_set: ['batch', 'tags', 'price'] })
    assert.isUndefined(reviewedStockDetails(stock.details))
    assert.deepEqual(codes(stock, 'owned-fake-effects/4'), [])
    assert.deepEqual(seals(stock), { details: {}, tags: [] })
    const noted = resolved({ notes: { mode: 'unknown' }, approximate: set(true as const) })
    assert.deepEqual(noted.details, { notes: 'Quantity is approximate.', not_set: ['notes'] })
  })

  test('accepted agent facts fill only what the operator and the batch left open', () => {
    const agent: AgentStock = {
      batch: '8231',
      packaging: { kind: 'Reel' },
      condition: 'attention',
    }
    assert.deepEqual(resolved({}, {}, agent).details, {
      batch: '8231',
      packaging: 'Reel',
      condition: 'attention',
    })
    assert.deepEqual(
      resolved({ batch: set('9402') }, { packaging: set({ kind: 'Tube' }) }, agent).details,
      {
        batch: '9402',
        packaging: 'Tube',
        condition: 'attention',
      },
    )
  })

  test('every written detail blocks on a deployment that cannot apply it, the agent’s too', () => {
    const lots = [
      resolved({ batch: set('9402') }),
      resolved({ approximate: set(true as const) }),
      resolved({ price: set({ amount: '1' }) }),
      resolved({}, { tags: set(['NOS']) }),
      resolved({}, {}, { batch: '8231' }),
    ]
    for (const stock of lots) {
      for (const capability of [
        'owned-fake-stock/1',
        'owned-fake-effects/4',
        'inventree-effects/1',
      ]) {
        assert.deepEqual(codes(stock, capability), ['stock_details_unavailable'])
      }
    }
    assert.deepEqual(codes(lots[0]!, ''), ['stock_details_unavailable'])
  })

  test('new old stock needs packaging with a kind and a seal, whoever gave it', () => {
    for (const tag of ['NOS', 'nos', 'New Old Stock']) {
      const tagged = { tags: set([tag]) }
      assert.deepEqual(codes(resolved(tagged)), ['nos_packaging_required'])
      assert.deepEqual(codes(resolved({ ...tagged, packaging: set({ kind: 'Tube' }) })), [
        'nos_packaging_required',
      ])
      seals(resolved({ ...tagged, packaging: set({ kind: 'Tube', seal: 'opened' as const }) }))
      seals(resolved(tagged, {}, { packaging: { kind: 'Tube', seal: 'sealed' } }))
    }
  })

  test('default and lot tags over 32 together are named, and none is dropped', () => {
    seals(resolved({ tags: set(tags(16, 'own')) }, { tags: set(tags(16)) }))
    const over = resolved({ tags: set(tags(18, 'own')) }, { tags: set(tags(16)) })
    assert.deepEqual(codes(over), ['stock_tags_limit'])
    assert.include(
      stockDetailIssues(LOT, over, FIFTH)[0]!.message,
      'has 34 with the batch’s default tags. Over the limit: own 16, own 17.',
    )
    const long = (name: string) => tags(32, name).map((tag) => tag.padEnd(100, '😀'))
    assert.deepEqual(codes(resolved({ tags: set(long('a')) }, { tags: set(long('b')) })), [
      'stock_tags_limit',
    ])
  })

  test('what could not be sealed blocks instead', () => {
    assert.deepEqual(codes(resolved({ tags: set(['a\nb']) })), ['stock_tag_unsupported'])
    assert.deepEqual(codes(resolved({ price: set({ amount: '1' }) })), ['price_currency_required'])
    const tabbed = `x${'\t'.repeat(4000)}y`
    assert.deepEqual(codes(resolved({ notes: set(tabbed) })), ['stock_notes_too_long'])
    seals(resolved({ notes: set('😀'.repeat(8192)), approximate: set(true as const) }))
    seals(resolved({ tags: set(['😀'.repeat(100)]) }))
  })

  test('text InvenTree would refuse as HTML blocks, naming each detail', () => {
    const stock = resolved({ batch: set('&deg;9402'), packaging: set({ kind: '<b>Tube' }) })
    assert.deepEqual(codes(stock), ['stock_text_unsupported'])
    assert.include(stockDetailIssues(LOT, stock, FIFTH)[0]!.message, 'stock batch and packaging')
    assert.deepEqual(codes(resolved({ packaging: set({ kind: '<b>Tube' }) })), [
      'stock_text_unsupported',
    ])
    seals(resolved({ batch: set('94\u00a002'), notes: set('If < Imax, 10\u00a0V  \nR&D') }))
  })

  test('notes may hold HTML, but not the text InvenTree removes from them', () => {
    seals(resolved({ notes: set('If<Imax, <b>&amp;</b>') }))
    const removed = resolved({ notes: set('See expression (3)') })
    assert.deepEqual(codes(removed), ['stock_text_unsupported'])
    assert.include(stockDetailIssues(LOT, removed, FIFTH)[0]!.message, '“expression”')
  })
})
