import type { RoundOrderDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import {
  batchOrder,
  holdsSettings,
  orderEnded,
  orderName,
  orderOpen,
  orderSpent,
  readLatest,
} from './orders'

const DRAFT = 'd0000000-0000-4000-8000-000000000001'

const round = (n: number, order?: Partial<RoundOrderDto>) => ({
  run_id: `run-${n}`,
  round_number: String(n),
  ...(order
    ? { round_order: { draft_id: DRAFT, pk: '12', number: null, last_read: null, ...order } }
    : {}),
})

const read = (status: 'placed' | 'complete' | 'cancelled' | 'deleted', hour: number) => ({
  status,
  read_at: `2026-12-30T0${hour}:00:00.000Z`,
})

test('no order is held while no round makes the one the settings name', () => {
  expect(batchOrder([], DRAFT)).toBeNull()
  const other = round(1, { draft_id: 'd0000000-0000-4000-8000-000000000002', made: 'made' })
  const refused = round(2, { pk: null, made: 'not_made' })
  expect(batchOrder([other, refused, round(3)], DRAFT)).toBeNull()
})

test('the latest round to look says how the order stands', () => {
  const rounds = [
    round(3, { number: 'PO-0012', last_read: read('complete', 3) }),
    round(1, { made: 'made', number: 'PO-0012', last_read: read('placed', 1) }),
    // One that never read it says nothing.
    round(4),
  ]
  expect(batchOrder(rounds, DRAFT)).toEqual({
    made: 'made',
    pk: '12',
    number: 'PO-0012',
    last_read: read('complete', 3),
    round: { run_id: 'run-1', round_number: '1' },
  })
})

test('an order refused once is the one the next round made', () => {
  const rounds = [round(2, { made: 'made' }), round(1, { pk: null, made: 'not_made' })]
  expect(batchOrder(rounds, DRAFT)?.round.round_number).toBe('2')
})

test('an unanswered create holds the settings with nothing read', () => {
  const order = batchOrder([round(1, { pk: null, made: 'unknown' })], DRAFT)!
  expect(order).toMatchObject({ pk: null, last_read: null })
  expect(holdsSettings(order)).toBe(true)
  expect(holdsSettings({ made: 'kept' })).toBe(false)
  expect(holdsSettings({ made: 'gone' })).toBe(false)
})

test('a complete order is neither open nor ended', () => {
  const stands = (status: Parameters<typeof read>[0]) => {
    const order = { last_read: read(status, 1) }
    return [orderOpen(order), orderEnded(order)]
  }

  expect(stands('placed')).toEqual([true, false])
  expect(stands('complete')).toEqual([false, false])
  expect(stands('cancelled')).toEqual([false, true])
  expect(stands('deleted')).toEqual([false, true])
  expect(orderOpen({ last_read: null })).toBe(false)
})

test('an order nothing more goes on is spent, as is one kept as InvenTree has it', () => {
  const placed = read('placed', 1)
  expect(orderSpent({ made: 'made', last_read: placed })).toBe(false)
  expect(orderSpent({ made: 'made', last_read: read('cancelled', 1) })).toBe(true)
  expect(orderSpent({ made: 'kept', last_read: placed })).toBe(true)
  expect(orderSpent({ made: 'gone', last_read: null })).toBe(true)
})

test('only the round that read the order last says how it stands', () => {
  const rounds = [
    round(1, { last_read: read('placed', 1) }),
    round(2, { last_read: read('complete', 2) }),
    // Another order of the batch, read later.
    round(3, { draft_id: 'd0000000-0000-4000-8000-000000000009', last_read: read('placed', 3) }),
    round(4),
  ]

  const latest = (n: number, among = rounds) => readLatest(among[n]!.round_order!, among)

  expect([latest(0), latest(1), latest(2)]).toEqual([false, true, true])
  expect(latest(0, rounds.slice(0, 1))).toBe(true)
})

test('an order is named by its number, else its record', () => {
  expect(orderName({ pk: '12', number: 'PO-0012' })).toBe('PO-0012')
  expect(orderName({ pk: '12', number: null })).toBe('Order #12')
  expect(orderName({ pk: null, number: null })).toBe('this batch’s order')
})
