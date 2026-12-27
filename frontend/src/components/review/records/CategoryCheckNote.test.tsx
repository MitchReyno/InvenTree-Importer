import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import { CategoryCheckNote } from './CategoryCheckNote'
import { batch, partC } from '#/test/records-stage'
import { render as renderApp } from '#/test/render'
import { RecordDetail } from './RecordDetail'

test('it is a note, and nothing at all once checked or never recorded', () => {
  const { rerender, container } = render(<CategoryCheckNote check="unchecked" />)
  expect(screen.getByRole('note')).toHaveTextContent('Not checked against InvenTree')
  for (const check of ['checked', undefined] as const) {
    rerender(<CategoryCheckNote check={check} />)
    expect(container).toBeEmptyDOMElement()
  }
})

test.each([
  ['in Not supported yet, when the record lists no category', []],
  [
    'under the category it lists',
    [{ name: 'category', value: 'Resistors', origin: { kind: 'capture' } }],
  ],
])('an unsupported new category has it %s', (_where, fields) => {
  const record = {
    key: `part:${partC}`,
    type: 'part',
    label: 'Film resistor',
    state: 'choose',
    target: null,
    fields,
    part_ids: [partC],
    lot_ids: [],
    decision: null,
    unsupported: [
      {
        field: 'category',
        value: 'Film',
        why: 'Not supported yet.',
        reason: null,
        category_check: 'name_exists',
      },
    ],
  } as unknown as BatchRecordDto
  renderApp(
    <RecordDetail
      batch={batch as never}
      record={record}
      save={async () => true}
      disabled={false}
      reportFor={() => () => {}}
    />,
  )
  expect(screen.getAllByText(/InvenTree already has a category with this name/)).toHaveLength(1)
  // Beside the Part's own category, the same sentence names the one it is about.
  expect(screen.queryAllByText(/Proposed Film: .*already has a category/)).toHaveLength(
    fields.length,
  )
})
