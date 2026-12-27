import { screen } from '@testing-library/react'
import type { BriefEntryDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { BriefValues } from './BriefValues'

const ref = 'c'.repeat(64)
const examine = { kind: 'agent' as const, stage: 'examine' as const, proposal_id: H.observation2 }

const entry: BriefEntryDto = {
  kind: 'values',
  lot_id: H.lot,
  values: [
    { field: 'quantity', value: '480', from: { kind: 'operator' }, used: 'accepted', ref },
    { field: 'packaging', value: { kind: 'cut tape' }, from: examine, used: 'provisional', ref },
    { field: 'date_code', value: { unknown: true }, from: examine, used: 'held', ref },
    { field: 'condition', value: null, from: null, used: 'blank', ref },
  ],
}

test('each value shows with whose it is and whether it counted', () => {
  render(<BriefValues values={viewOf(entry).values} />)

  expect(screen.getByRole('list', { name: 'The lot’s values' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Yours quantity 480',
    'packaging cut tape · unconfirmed',
    'date code not determined · waiting for you',
    'condition not given',
  ])
})

test('Examine’s answer for a quantity left “Not selected” shows as not used', () => {
  const answers = [
    ['4', 'quantity 4 · not used'],
    [{ unknown: true as const }, 'quantity not determined · not used'],
  ] as const
  for (const [value, text] of answers) {
    const [, ...rest] = entry.values
    const quantity = {
      field: 'quantity' as const,
      value,
      from: examine,
      used: 'blank' as const,
      ref,
    }
    const { unmount } = render(
      <BriefValues values={viewOf({ ...entry, values: [quantity, ...rest] }).values} />,
    )
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(text)
    unmount()
  }
})

test('a brief with none has no such section', () => {
  const { container } = render(<BriefValues values={viewOf().values} />)
  expect(container).toBeEmptyDOMElement()
})
