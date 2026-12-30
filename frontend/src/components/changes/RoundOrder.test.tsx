import { screen } from '@testing-library/react'
import type { RoundOrderDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { RoundOrder } from './RoundOrder'

const BASE = 'http://127.0.0.1:4320/'
const OPEN = /was still open when last read/

const order = (facts: Partial<RoundOrderDto> = {}): RoundOrderDto => ({
  draft_id: 'd0000000-0000-4000-8000-000000000001',
  pk: '12',
  number: 'PO-0012',
  last_read: { status: 'placed', read_at: '2026-12-30T01:00:00.000Z' },
  ...facts,
})

const show = (facts?: Partial<RoundOrderDto>, final = true) =>
  render(<RoundOrder order={order(facts)} final={final} targetUrl={BASE} />)

test('the order’s number links to it, with its status and when that was read', () => {
  show()
  expect(screen.getByRole('link', { name: 'PO-0012' })).toHaveAttribute(
    'href',
    `${BASE}web/purchasing/purchase-order/12/`,
  )
  expect(screen.getByText(/^Placed when last read/)).toBeVisible()
  expect(screen.getByText(OPEN)).toBeVisible()
})

test('only the last round to read it, once over, says the order was left open', () => {
  show({}, false)
  expect(screen.queryByText(OPEN)).toBeNull()
})

test('a complete or deleted order isn’t called open', () => {
  for (const status of ['complete', 'deleted', 'cancelled'] as const) {
    const { unmount } = show({ last_read: { status, read_at: '2026-12-30T01:00:00.000Z' } })
    expect(screen.queryByText(OPEN), status).toBeNull()
    unmount()
  }
})

test('one never read shows its record, and one not made shows nothing', () => {
  const { unmount } = show({ number: null, last_read: null })
  expect(screen.getByRole('link', { name: 'Order #12' })).toBeVisible()
  expect(screen.queryByText(/when last read/)).toBeNull()
  unmount()
  show({ pk: null, number: null, last_read: null })
  expect(screen.queryByText(/Purchase order/)).toBeNull()
})
