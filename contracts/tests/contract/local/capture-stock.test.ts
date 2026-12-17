import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import {
  STOCK_CONDITION_STATUS,
  StockDetailError,
  canonicalAmount,
  conditionFromText,
  effectiveLotStock,
  mergeStockTags,
  normaliseStockTag,
  normaliseStockTags,
  packagingFits,
  packagingText,
  priceFits,
  renderStockNotes,
  stockCurrencyRefusal,
  validate,
  type CaptureStockDetailsDto,
} from '../../../src/index.ts'

const lot = '1c6f9a52-4e1d-4c1a-9f65-000000000101'
const other = '1c6f9a52-4e1d-4c1a-9f65-000000000102'

function refused(run: () => unknown, code: string) {
  {
    let thrown: unknown = undefined
    let didThrow = false
    try {
      run()
    } catch (error) {
      didThrow = true
      thrown = error
    }
    assert.strictEqual(didThrow, true)
    assert.strictEqual(
      ((error) => error instanceof StockDetailError && error.code === code)(thrown),
      true,
    )
  }
}

test('an NSN tag is stored as nsn:dddd-dd-ddd-dddd from any spacing or prefix spelling', () => {
  for (const spelling of [
    'NSN: 5961 00 123 4567',
    'nsn:5961-00-123-4567',
    'NSN 5961001234567',
    'Nsn#5961-00-1234567',
  ]) {
    assert.strictEqual(normaliseStockTag(spelling), 'nsn:5961-00-123-4567', spelling)
  }
  refused(() => normaliseStockTag('NSN: 5961 00 123 456'), 'nsn_invalid')
  refused(() => normaliseStockTag('NSN pending'), 'nsn_invalid')
  // A tag that only looks like a number is not an NSN, and other tags keep their spelling.
  assert.strictEqual(normaliseStockTag('5961-00-123-4567'), '5961-00-123-4567')
  assert.strictEqual(normaliseStockTag('  surplus  '), 'surplus')
  assert.strictEqual(normaliseStockTag('nsnfoo'), 'nsnfoo')
})

test('tags drop case-insensitive duplicates, keeping the first spelling', () => {
  assert.deepEqual(
    normaliseStockTags(['NOS', 'nos', 'NSN 5961001234567', 'nsn:5961-00-123-4567']),
    ['NOS', 'nsn:5961-00-123-4567'],
  )
  assert.deepEqual(mergeStockTags(['NOS'], ['nos', 'surplus']), ['NOS', 'surplus'])
})

test('packaging reads as "<kind>, <seal>" and must fit InvenTree’s 50 characters', () => {
  assert.strictEqual(packagingText({ kind: 'Tube', seal: 'sealed' }), 'Tube, sealed')
  assert.strictEqual(packagingText({ kind: 'Anti-static bag' }), 'Anti-static bag')
  assert.strictEqual(packagingFits({ kind: 'x'.repeat(42), seal: 'sealed' }), true)
  assert.strictEqual(packagingFits({ kind: 'x'.repeat(43), seal: 'sealed' }), false)
  assert.strictEqual(packagingFits({ kind: 'x'.repeat(50) }), true)
})

test('a free-text condition maps to the nearest of the five by a fixed keyword table', () => {
  const cases: [string, string | null][] = [
    ['Factory sealed tube', 'unopened'],
    ['unopened', 'unopened'],
    ['Opened bag, some leads bent', 'damaged'],
    ['used, light oxidation on leads', 'attention'],
    ['Looks good', 'ok'],
    ['Quarantined pending inspection', 'quarantined'],
    ['unsealed', 'attention'],
    ['purple', null],
  ]
  for (const [text, condition] of cases) {
    assert.strictEqual(conditionFromText(text), condition, text)
  }
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(STOCK_CONDITION_STATUS).map(([key, value]) => [key, value.code]),
    ),
    { ok: 10, unopened: 50, attention: 50, damaged: 55, quarantined: 75 },
  )
})

test('notes render as the CLI does: this stock as bullets, then markings verbatim and indented', () => {
  assert.strictEqual(
    renderStockNotes({
      stock: ['Two tubes', 'From the 1988 lot'],
      markings: [['MC68000P8', '8231']],
    }),
    '### This stock\n\n- Two tubes\n- From the 1988 lot\n\n### Markings\n\n    MC68000P8\n    8231',
  )
  assert.strictEqual(renderStockNotes({ stock: [], markings: [] }), null)
})

const details = (value: object) => {
  validate('CaptureStockDetails', value)
  return value as CaptureStockDetailsDto
}

test('a lot’s effective stock details merge its own selections with the batch defaults', () => {
  const stock = details({
    defaults: {
      batch: { mode: 'set', value: '7701' },
      tags: { mode: 'set', value: ['NOS'] },
      packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      currency: { mode: 'set', value: 'AUD' },
    },
    lots: [
      {
        lot_id: lot,
        tags: { mode: 'set', value: ['nos', 'surplus'] },
        price: { mode: 'set', value: { amount: '0.35' } },
        approximate: { mode: 'set', value: true },
      },
      { lot_id: other, batch: { mode: 'clear' }, tags: { mode: 'clear' } },
    ],
  })
  assert.deepEqual(effectiveLotStock(stock, lot), {
    batch: '7701',
    tags: ['NOS', 'surplus'],
    packaging: { kind: 'Tube', seal: 'sealed' },
    condition: null,
    notes: null,
    price: { amount: '0.35', currency: 'AUD' },
    approximate: true,
  })
  assert.deepEqual(effectiveLotStock(stock, other), {
    batch: null,
    tags: [],
    packaging: { kind: 'Tube', seal: 'sealed' },
    condition: null,
    notes: null,
    price: null,
    approximate: false,
  })
  assert.strictEqual(effectiveLotStock(undefined, lot).tags.length, 0)
})

test('a unit price finer than InvenTree’s six decimal places is refused, not rounded', () => {
  // The contract carries the finer amount so the server can name the refusal.
  validate('StockPrice', { amount: '0.1234567', currency: 'AUD' })
  assert.strictEqual(priceFits('0.123456'), true)
  assert.strictEqual(priceFits('12'), true)
  assert.strictEqual(priceFits('0.1234567'), false)
})

test('a set price must resolve a currency, its own or the batch default', () => {
  const missing = details({
    defaults: {},
    lots: [{ lot_id: lot, price: { mode: 'set', value: { amount: '0.35' } } }],
  })
  assert.deepEqual(stockCurrencyRefusal(missing), { code: 'price_currency_required', lotId: lot })
  const own = details({
    defaults: {},
    lots: [{ lot_id: lot, price: { mode: 'set', value: { amount: '0.35', currency: 'USD' } } }],
  })
  assert.strictEqual(stockCurrencyRefusal(own), null)
})

test('an amount keeps its value without trailing fractional zeros, and zero is a price', () => {
  for (const amount of ['1.50', '0.50', '2.0', '0', '0.0', '1.2345670']) {
    validate('StockPrice', { amount })
  }
  assert.strictEqual(canonicalAmount('1.50'), '1.5')
  assert.strictEqual(canonicalAmount('2.0'), '2')
  assert.strictEqual(canonicalAmount('0.0'), '0')
  assert.strictEqual(canonicalAmount('100'), '100')
  // Seven written decimals that end in zero are six.
  assert.strictEqual(priceFits('1.2345670'), true)
  for (const amount of ['01', '1.', '.5', '-1', '1e3']) {
    assert.throws(() => validate('StockPrice', { amount }), undefined, undefined, amount)
  }
})

test('a retired lot’s price needs no currency, since it is never added', () => {
  const missing = details({
    defaults: {},
    lots: [{ lot_id: lot, price: { mode: 'set', value: { amount: '0.35' } } }],
  })
  assert.strictEqual(stockCurrencyRefusal(missing, new Set([lot])), null)
})
