import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchOrder } from '#/changes/orders'
import { render } from '#/test/render'
import { HeldOrder } from './HeldOrder'

const order = (facts: Partial<BatchOrder> = {}): BatchOrder => ({
  made: 'made',
  pk: '12',
  number: 'PO-0012',
  last_read: { status: 'placed', read_at: '2026-12-30T01:00:00.000Z' },
  round: { run_id: 'run-1', round_number: '1' },
  ...facts,
})

const settings = {
  reference: { mode: 'none' as const },
  purchase_date: { mode: 'auto' as const },
}

const show = (facts?: Partial<BatchOrder>) =>
  render(<HeldOrder batchId="batch-1" order={order(facts)} settings={settings} />)

test('a made order shows how it stands and what it was made with', () => {
  show()
  expect(screen.getByText('What an order was made with can’t change here.')).toBeVisible()
  expect(screen.getByText('PO-0012')).toBeVisible()
  expect(screen.getByText(/^Placed ·/)).toBeVisible()
  expect(screen.getByText('None sent')).toBeVisible()
  expect(screen.getByText('The day it was made')).toBeVisible()
})

test('an order still to be made names the round that makes it', () => {
  show({ made: 'waiting', pk: null, number: null, last_read: null })
  expect(screen.getByRole('status')).toHaveTextContent(/^Round 1 makes this order and hasn’t yet/)
  expect(screen.getByText('The day it is made')).toBeVisible()
  expect(screen.queryByText('Order')).toBeNull()
})

test('a deleted order holds nothing, and says how to start another', () => {
  show({ made: 'gone', last_read: null })
  expect(screen.getByRole('status')).toHaveTextContent(
    'PO-0012 is deleted in InvenTree, so nothing more goes on it. Turn this off, then on, to start a new one.',
  )
  expect(screen.queryByText('Order number')).toBeNull()
})
