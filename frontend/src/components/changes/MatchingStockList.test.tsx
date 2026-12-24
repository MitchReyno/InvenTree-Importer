import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { MatchingStockDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { MatchingStockList } from './MatchingStockList'

const ITEM: MatchingStockDto = {
  pk: '7142',
  quantity: '12',
  location_pk: '44',
  batch: 'B-17',
  inventree_created: '2026-12-24 09:31',
}

function show(item: Partial<MatchingStockDto>, targetUrl: string | null) {
  const use = vi.fn()
  render(
    <MatchingStockList
      items={[{ ...ITEM, ...item }]}
      locationName={(pk) => (pk === '44' ? 'Drawer 4' : undefined)}
      targetUrl={targetUrl}
      busy={false}
      use={use}
    />,
  )
  return use
}

test.each([
  [{}, '12 in Drawer 4 (#44) · batch B-17 · created 2026-12-24 09:31 (InvenTree’s own time)'],
  [{ location_pk: '51', batch: '' }, '12 in location #51 · no batch'],
  [{ location_pk: null }, '12 in no location · batch B-17'],
])('%j shows enough to judge the item by', (item, text) => {
  show(item, null)
  expect(screen.getByRole('listitem')).toHaveTextContent(text)
})

test('an item links to InvenTree where its address is known, and can be chosen', async () => {
  const use = show({}, 'https://inventree.example.test/')
  expect(screen.getByRole('link', { name: 'Stock item #7142' })).toHaveAttribute(
    'href',
    'https://inventree.example.test/web/stock/item/7142/',
  )
  await userEvent.setup().click(screen.getByRole('button', { name: 'Use stock item #7142' }))
  expect(use).toHaveBeenCalledExactlyOnceWith('7142')
})
