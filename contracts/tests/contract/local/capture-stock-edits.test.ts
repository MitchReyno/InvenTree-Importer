import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import {
  StockDetailError,
  lotStockSelections,
  planLotStockEdit,
  planStockDefaultsEdit,
  stockDefaults,
  validate,
  type CaptureLotStockEditDto,
  type CaptureStockDetailsDto,
} from '../../../src/index.ts'

const lot = '1c6f9a52-4e1d-4c1a-9f65-000000000101'
const INHERIT = { mode: 'inherit' } as const
const UNSET = { mode: 'unset' } as const

const set = <T>(value: T) => ({ mode: 'set' as const, value })

function own(entry: Omit<CaptureStockDetailsDto['lots'][number], 'lot_id'>) {
  return lotStockSelections({ defaults: {}, lots: [{ lot_id: lot, ...entry }] }, lot)
}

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

test('a lot stock edit names the value each field was edited from', () => {
  const edit = { batch: set('2419'), base: { batch: INHERIT } }
  validate('CaptureLotStockEdit', edit)
  assert.throws(() => validate('CaptureLotStockEdit', { batch: set('2419') }))
  // Every field it sends needs its base, so no edit can claim a value it never read.
  refused(() => planLotStockEdit(own({}), { batch: set('2419'), base: {} }), 'stock_base_missing')
  refused(
    () => planLotStockEdit(own({}), { add_tags: ['NOS'], base: { batch: INHERIT } }),
    'stock_base_missing',
  )
})

test('an edit applies while each field it changes still holds its base', () => {
  const plan = planLotStockEdit(own({ batch: set('2419') }), {
    batch: set('2420'),
    tags: set(['NSN 5961 00 123 4567']),
    price: set({ amount: '1.50', currency: 'AUD' }),
    base: { batch: set('2419'), tags: INHERIT, price: INHERIT },
  })
  assert.deepEqual(plan, {
    write: {
      batch: set('2420'),
      tags: set(['nsn:5961-00-123-4567']),
      price: set({ amount: '1.5', currency: 'AUD' }),
    },
  })
})

test('a field changed since its base refuses the whole edit, naming the fields', () => {
  const current = own({ tags: set(['NOS']), condition: set('ok') })
  // The operator typed `spares` over empty tags; a Confirm saved NOS meanwhile.
  const plan = planLotStockEdit(current, {
    tags: set(['spares']),
    condition: set('damaged'),
    batch: set('2419'),
    base: { tags: INHERIT, condition: INHERIT, batch: INHERIT },
  })
  assert.deepEqual(plan, { changed: ['tags', 'condition'] })
})

test('a stale base on a field the edit leaves as it is refuses nothing and writes nothing', () => {
  const plan = planLotStockEdit(own({ batch: set('2419') }), {
    batch: set('2419'),
    notes: set('Bag 3'),
    base: { batch: INHERIT, notes: INHERIT },
  })
  assert.deepEqual(plan, { write: { notes: set('Bag 3') } })
})

test('add_tags merges with tags added since its base and never brings back a removed one', () => {
  const add = (base: CaptureLotStockEditDto['base']['tags'], current: ReturnType<typeof own>) =>
    planLotStockEdit(current, { add_tags: ['NOS'], base: { tags: base } })

  assert.deepEqual(add(INHERIT, own({})), { write: { tags: set(['NOS']) } })
  assert.deepEqual(add(INHERIT, own({ tags: set(['spares']) })), {
    write: { tags: set(['spares', 'NOS']) },
  })
  assert.deepEqual(add(set(['a']), own({ tags: set(['a', 'b']) })), {
    write: { tags: set(['a', 'b', 'NOS']) },
  })
  // `b` was removed after the Confirm was shown, so adding to the read tags would restore it.
  assert.deepEqual(add(set(['a', 'b']), own({ tags: set(['a']) })), { changed: ['tags'] })
  assert.deepEqual(add(set(['a']), own({})), { changed: ['tags'] })
  // Cleared tags take no defaults; a Confirm read before the clear would bring them back.
  assert.deepEqual(add(INHERIT, own({ tags: { mode: 'clear' } })), { changed: ['tags'] })
})

test('add_tags past the 32 a lot holds is refused', () => {
  const full = Array.from({ length: 31 }, (_, index) => `t${index}`)
  assert.deepEqual(
    planLotStockEdit(own({ tags: set(full) }), { add_tags: ['NOS'], base: { tags: set(full) } }),
    { write: { tags: set([...full, 'NOS']) } },
  )
  refused(
    () =>
      planLotStockEdit(own({ tags: set([...full, 'x']) }), {
        add_tags: ['NOS'],
        base: { tags: set(full) },
      }),
    'tags_too_many',
  )
})

test('Batch settings send every default; unchanged ones write nothing, changed ones need their base', () => {
  const current = stockDefaults({ defaults: { currency: set('AUD') }, lots: [] })
  const complete = (edit: Parameters<typeof planStockDefaultsEdit>[1]) =>
    planStockDefaultsEdit(current, edit, { complete: true })

  const seen = { batch: UNSET, tags: UNSET, packaging: UNSET, currency: set('AUD') }
  assert.deepEqual(complete({ currency: set('AUD'), base: seen }), { write: {} })
  assert.deepEqual(complete({ batch: set('2419'), currency: set('AUD'), base: seen }), {
    write: { batch: set('2419') },
  })
  // Read before another client set AUD: keeping the old empty currency would undo it.
  const before = { ...seen, currency: UNSET }
  assert.deepEqual(complete({ batch: set('2419'), base: before }), { changed: ['currency'] })
  refused(
    () => complete({ currency: set('AUD'), base: { currency: set('AUD') } }),
    'stock_base_missing',
  )
  // A `defaults` edit changes only the defaults it names.
  assert.deepEqual(
    planStockDefaultsEdit(
      current,
      { batch: set('x'), base: { batch: UNSET } },
      { complete: false },
    ),
    { write: { batch: set('x') } },
  )
})
