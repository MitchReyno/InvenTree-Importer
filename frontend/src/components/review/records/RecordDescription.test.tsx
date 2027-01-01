import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { ExistingValuesState } from '#/records/useBatchRecords'
import { batch, entry, id } from '#/test/records-stage'
import { DRAFT_SUPPLIER, withNewSupplier } from '#/test/existing-part'
import { render } from '#/test/render'
import { RecordDescription } from './RecordDescription'

const company = entry({
  key: 'company:supplier:12',
  type: 'company',
  label: 'Yageo',
  mapped: { model: 'company', pk: '12' },
})

const read = (extra: object) =>
  ({
    data: undefined,
    isError: false,
    isPending: false,
    fetchStatus: 'idle',
    ...extra,
  }) as unknown as ExistingValuesState

const answered = (entry: object) => read({ data: { records: [{ key: company.key, ...entry }] } })

const found = (value: string | null) =>
  answered({ status: 'found', fields: [{ name: 'description', value }] })

function show(record: BatchRecordDto, existing?: ExistingValuesState, shown = batch) {
  return render(<RecordDescription batch={shown} record={record} existing={existing} />).container
}

test('InvenTree’s own description is shown with its source', () => {
  const shown = show(company, found('Resistors and capacitors'))
  expect(shown).toHaveTextContent('Company description')
  expect(shown).toHaveTextContent('Resistors and capacitors')
  // InvenTree holds twice as much for a company as for its other records.
  expect(shown).toHaveTextContent('24 / 500')
  expect(
    screen.getByRole('button', { name: 'Source: InvenTree, Existing. Show details.' }),
  ).toBeVisible()
})

test('a record without one there still names InvenTree as the source', () => {
  show(company, found(null))
  expect(screen.getByRole('button', { name: /^Source: InvenTree/ })).toBeVisible()
})

test.each<[string, ExistingValuesState | undefined, RegExp]>([
  ['InvenTree isn’t read here', undefined, /isn’t read in this setup/],
  ['the read never ran', read({ isPending: true }), /isn’t read in this setup/],
  ['the record is gone', answered({ status: 'not_found' }), /wasn’t found in InvenTree/],
  ['InvenTree was down', answered({ status: 'unavailable' }), /couldn’t be read/],
  ['the read failed', read({ isError: true }), /couldn’t be read/],
  [
    'this record’s part of it failed',
    read({ failedKeys: new Set([company.key]), pendingKeys: new Set() }),
    /couldn’t be read/,
  ],
  [
    'the page needs reloading',
    read({ closed: { checkedAt: new Map() } }),
    /can’t be read until this page is reloaded/,
  ],
  ['the answer left it out', read({ data: { records: [] } }), /wasn’t in this read/],
])('when %s, the field is unavailable and says so', (_case, existing, why) => {
  show(company, existing)
  const field = screen.getByRole('textbox', { name: 'Company description' })
  expect(field).toHaveAttribute('aria-disabled', 'true')
  expect(field).toHaveAccessibleDescription(why)
})

test.each<[string, ExistingValuesState]>([
  ['the read', read({ isPending: true, fetchStatus: 'fetching' })],
  ['its part of the read', read({ pendingKeys: new Set([company.key]), failedKeys: new Set() })],
])('nothing shows while %s is on its way', (_case, existing) => {
  expect(show(company, existing)).toBeEmptyDOMElement()
})

test.each<[string, Partial<BatchRecordDto> & Pick<BatchRecordDto, 'type'>, RegExp]>([
  ['a manufacturer part', { type: 'manufacturer_part' }, /are not stored yet/],
  ['a supplier part', { type: 'supplier_part' }, /are not stored yet/],
  [
    'a proposed company',
    {
      type: 'company',
      proposed: { role: 'supplier', name: 'New Co', reason: null, number: null, likely: null },
    },
    /for proposed companies are not stored yet/,
  ],
])('%s has nowhere to keep one', (_case, record, why) => {
  show(entry({ key: 'x', label: 'x', state: 'new', ...record }))
  expect(screen.getByRole('textbox')).toHaveAccessibleDescription(why)
})

const draft = id(970)
const newLocation = entry({
  key: `location:draft:${draft}`,
  type: 'location',
  label: 'Shelf 9',
  state: 'new',
})
const drafted = {
  ...batch,
  reference_drafts: [
    {
      draft_id: draft,
      kind: 'location',
      value: { name: 'Shelf 9', description: 'Top shelf', parent: null },
    },
  ],
} as unknown as CaptureSnapshotDto

test('a new location shows the description entered with it', () => {
  const shown = show(newLocation, undefined, drafted)
  expect(shown).toHaveTextContent('Top shelf')
  expect(shown).toHaveTextContent('9 / 250')
  expect(
    screen.getByRole('button', { name: 'Source: You, Entered in Capture. Show details.' }),
  ).toBeVisible()
})

test('a new supplier shows the description entered with it', () => {
  const record = entry({
    key: `company:supplier:draft:${DRAFT_SUPPLIER.draft_id}`,
    type: 'company',
    label: 'Rockby (new)',
    supplier_draft: { draft_id: DRAFT_SUPPLIER.draft_id },
  })
  const described = withNewSupplier({ description: 'Melbourne surplus shop' })
  expect(show(record, undefined, described)).toHaveTextContent('Melbourne surplus shop')
})

test('a stock item has none, nor a location whose draft is gone', () => {
  expect(
    show(entry({ key: 'stock_item:1', type: 'stock_item', label: 'Stock' })),
  ).toBeEmptyDOMElement()
  expect(show(newLocation)).toBeEmptyDOMElement()
})
