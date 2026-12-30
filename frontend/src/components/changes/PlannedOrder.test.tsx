import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManualOrderLotDto, ManualOrderPlanDto } from '@invimport/contracts'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { PlannedOrder } from './PlannedOrder'

const line = {
  state: 'new' as const,
  supplier_part: { pk: '7101', number: 'M-144', placeholder: false },
  packs: '10',
  pack_size: '1',
  price: { amount: '0.35', currency: 'AUD' },
}

const received = (n: number): ManualOrderLotDto => ({
  lot_id: `60000000-0000-4000-8000-00000000000${n}`,
  added: 'received',
  line,
})

const [A, B, C] = [1, 2, 3].map(received) as [
  ManualOrderLotDto,
  ManualOrderLotDto,
  ManualOrderLotDto,
]

const plan = (facts: Partial<ManualOrderPlanDto> = {}): ManualOrderPlanDto => ({
  existing: null,
  supplier_label: 'Mouser',
  number: 'SO-77',
  purchase_date: '2026-11-02',
  description: 'Bench Intake: Two packets',
  currency: 'AUD',
  note: 'Two parcels',
  receiving: 'receive',
  lots: [A],
  finishes: { offered: true, chosen: true, outstanding: [] },
  warnings: [],
  ...facts,
})

function setup(facts?: Partial<ManualOrderPlanDto>, disabled = false) {
  const onFinishes = vi.fn()

  const label = (id: string) => `Packet ${'ABC'[Number(id.at(-1)) - 1]}`

  render(
    <PlannedOrder
      plan={plan(facts)}
      lotLabel={label}
      disabled={disabled}
      onFinishes={onFinishes}
    />,
  )
  const order = within(screen.getByRole('region', { name: 'Purchase order' }))
  return { onFinishes, order }
}

test('a new order shows every value it is made with', () => {
  const { order } = setup()
  const sent = ['New', 'Mouser', 'SO-77', '2026-11-02', 'Bench Intake: Two packets', 'AUD']
  for (const value of [...sent, 'Two parcels', 'Received on its line']) {
    expect(order.getByText(value), value).toBeVisible()
  }
})

test('an order with no number or date says what it gets', () => {
  const { order } = setup({ number: null, purchase_date: null, currency: null, note: null })
  expect(order.getByText('None')).toBeVisible()
  expect(order.getByText('The day it is made')).toBeVisible()
  expect(order.queryByText('Currency')).toBeNull()
  expect(order.queryByText('Notes')).toBeNull()
})

test('an earlier round’s order is named, without values nothing sends again', () => {
  const { order } = setup({ existing: { pk: '12', label: 'PO-0012' } })
  expect(order.getByText('PO-0012')).toBeVisible()
  expect(order.queryByText('Bench Intake: Two packets')).toBeNull()
})

test('each lot says how it is added, and why it has no line', () => {
  const { order } = setup({
    lots: [
      { ...A, added: 'linked' },
      { ...B, added: 'linked', line: null, no_line_because: 'no_supplier_part' },
      { ...C, added: 'off_order', line: null },
    ],
    warnings: [
      { code: 'order_lot_without_line', message: 'Said in its row', lot_id: B.lot_id },
      { code: 'order_other_supplier', message: 'Not from Mouser.', lot_id: C.lot_id },
      { code: 'order_no_number', message: 'It has no number.', lot_id: null },
    ],
  })
  const rows = order.getAllByRole('listitem').map((row) => row.textContent)
  expect(rows).toEqual([
    'Packet ALinked to the order. Its line stays unreceived.',
    'Packet BLinked with no line, because it has no supplier part number',
    'Packet CAdded as usual, and not on the orderNot from Mouser.',
  ])
  expect(order.getByText('It has no number.')).toBeVisible()
})

test('a round with none of its lots on the order says nothing is sent for it', () => {
  const other = { code: 'order_other_supplier' as const, message: 'Not from Mouser.' }
  const { order } = setup({
    lots: [{ ...A, added: 'off_order', line: null }],
    finishes: { offered: false, chosen: false, outstanding: ['5 × M-200'] },
    warnings: [{ ...other, lot_id: A.lot_id }],
  })
  expect(order.getByText(/None of these lots goes on the batch’s order/)).toBeVisible()
  expect(order.getByText('Not from Mouser.')).toBeVisible()
  for (const sent of ['New', 'SO-77', '2026-11-02', '5 × M-200']) {
    expect(order.queryByText(sent), sent).toBeNull()
  }
})

test('an order InvenTree will complete by itself isn’t said to stay open', () => {
  const finishes = { offered: true, chosen: false, outstanding: [] }
  const message = 'InvenTree will complete the order after this round.'
  const { order } = setup({
    finishes,
    warnings: [{ code: 'order_closes_early', message, lot_id: null }],
  })
  expect(order.getByText(message)).toBeVisible()
  expect(order.queryByText(/stays open/)).toBeNull()
  expect(order.getByRole('checkbox', { name: 'This finishes the order' })).not.toBeChecked()
})

test('a lot has no line on an order already complete', () => {
  const { order } = setup({
    lots: [{ ...A, added: 'linked', line: null, no_line_because: 'order_complete' }],
    finishes: { offered: false, chosen: false, outstanding: [] },
  })
  expect(order.getByText(/because the order is already complete/)).toBeVisible()
  expect(order.queryByRole('checkbox')).toBeNull()
})

test('ticking or unticking the last round asks for it to be prepared so', async () => {
  const { onFinishes, order } = setup()
  const box = order.getByRole('checkbox', { name: 'This finishes the order' })
  expect(box).toBeChecked()
  await userEvent.click(box)
  expect(onFinishes).toHaveBeenCalledWith(false)
})

test('an order that can’t be finished names the lines still to come', () => {
  const { order } = setup({
    finishes: { offered: false, chosen: false, outstanding: ['5 × M-200'] },
  })
  expect(order.queryByRole('checkbox')).toBeNull()
  expect(
    order.getByRole('list', { name: /The order stays open, because these lines/ }),
  ).toHaveTextContent('5 × M-200')
})
