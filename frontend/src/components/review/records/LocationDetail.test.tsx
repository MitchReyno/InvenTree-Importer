import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { ExistingValuesState } from '#/records/useBatchRecords'
import { batch, entry, id, operatorOrigin } from '#/test/records-stage'
import { render } from '#/test/render'
import { LocationDetail } from './LocationDetail'

/** An existing location; the batch default is location 43. */
const location = (pk: string, lots: string[]) =>
  entry({
    key: `location:${pk}`,
    type: 'location',
    label: `Shelf ${pk}`,
    lot_ids: lots,
    mapped: { model: 'location', pk },
  })

const stock = (lot: string, value: string) =>
  entry({
    key: `stock_item:${lot}`,
    type: 'stock_item',
    label: 'Stock',
    state: 'new',
    lot_ids: [lot],
    fields: [{ name: 'quantity', value, origin: operatorOrigin }],
  })

const read = (extra: object) =>
  ({
    data: undefined,
    isError: false,
    isPending: false,
    fetchStatus: 'idle',
    ...extra,
  }) as unknown as ExistingValuesState

function show(record: BatchRecordDto, existing?: ExistingValuesState, shown = batch) {
  render(
    <LocationDetail
      batch={shown}
      record={record}
      records={[stock(id(101), '5')]}
      existing={existing}
    />,
  )
}

const fact = (term: string) => screen.getByText(term).nextElementSibling!

const items = () =>
  within(screen.getByRole('list', { name: 'Stock going here' })).getAllByRole('listitem')

test('the default location shows its path and the stock going there', () => {
  const found = {
    records: [
      { key: 'location:43', status: 'found', fields: [{ name: 'path', value: 'Lab › Shelf 43' }] },
    ],
  }
  show(location('43', [id(101), id(102)]), read({ data: found }))
  expect(fact('Path')).toHaveTextContent('Lab › Shelf 43')
  expect(fact('Used as')).toHaveTextContent('batch default')
  expect(items().map((item) => item.textContent)).toEqual(['Lot 15 pcs', 'Lot 2Not known'])
  expect(screen.getByRole('link', { name: 'Lot 1' })).toHaveAttribute(
    'href',
    expect.stringContaining(id(101)),
  )
})

test('an override says so for its lot', () => {
  show(location('44', [id(101)]))
  expect(fact('Used as')).toHaveTextContent('from 1 lot override')
  expect(items()[0]).toHaveTextContent('5 pcs · overrides the batch default')
})

test('a path being read is a placeholder, and one that can’t be says so', () => {
  show(location('43', []), read({ isPending: true, fetchStatus: 'fetching' }))
  expect(fact('Path')).toHaveTextContent('')
  show(location('44', []), read({ isError: true }))
  expect(screen.getByText('Path unavailable: InvenTree couldn’t be read')).toBeVisible()
})

test('a lot no longer in the batch is a retired lot', () => {
  const gone = { ...batch, lots: [] } as CaptureSnapshotDto
  show(location('43', [id(101)]), undefined, gone)
  expect(screen.getByRole('link', { name: 'a retired lot' })).toBeVisible()
})

test('the location type can’t be chosen, and says why', () => {
  show(location('43', []))
  const type = screen.getByRole('combobox', { name: 'Location type' })
  expect(type).toHaveAccessibleDescription(/aren’t read from InvenTree yet/)
})
