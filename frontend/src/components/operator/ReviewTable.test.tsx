import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, OperatorLotDto } from '@invimport/contracts'
import { a, approvedLot, b, batch, d, operatorReview } from '#/test/operator-review'
import { render } from '#/test/render'
import { ReviewTable, type ReviewTableProps } from './ReviewTable'

const [packetA, packetB] = operatorReview.lots

function show(props: Partial<ReviewTableProps> = {}) {
  const calls = { toggle: vi.fn(), toggleAll: vi.fn(), inspect: vi.fn() }
  render(
    <ReviewTable
      batch={batch}
      review={operatorReview}
      lotIds={[a, b, d]}
      selected={new Set()}
      selectable={() => true}
      disabled={false}
      {...calls}
      {...props}
    />,
  )

  return calls
}

const row = (label: string) => screen.getByRole('row', { name: new RegExp(label) })

/** Packet A's row, with the lot as given. */
function packet(change: Partial<OperatorLotDto>) {
  show({
    review: { ...operatorReview, lots: [{ ...packetA, issues: [], ...change }] },
    lotIds: [a],
  })
  return row('Packet A')
}

test.each<[string, Partial<OperatorLotDto>]>([
  ['Reviewed', { review_state: 'reviewed' }],
  ['Changed', { review_state: 'changed_after_review' }],
  ['Needs review', { review_state: 'unreviewed' }],
  ['1 warning', { review_state: 'reviewed', issues: packetB.issues }],
  ['2 warnings', { issues: [...packetB.issues, ...packetB.issues] }],
  ['Approved', approvedLot({ ...packetA, issues: packetB.issues })],
])('a lot’s most pressing state is shown: %s', (state, change) => {
  expect(within(packet(change)).getByText(state)).toBeVisible()
})

test('a blocking problem comes before a warning', () => {
  const blocking = { ...packetB.issues[0], severity: 'blocking' as const }
  const shown = packet({ issues: [blocking, ...packetB.issues] })
  expect(within(shown).getByText('1 blocking')).toBeVisible()
  expect(within(shown).queryByText(/warning/)).toBeNull()
  expect(within(shown).queryByText('Needs review')).toBeNull()
})

test('an excluded lot says why, not that it is blocked', () => {
  const shown = packet({
    excluded: { reason: 'Broken leads', at: '2026-11-02T12:00:00Z' },
    issues: [{ ...packetB.issues[0], code: 'lot_excluded', severity: 'blocking' }],
  })
  expect(within(shown).getByText('Excluded')).toBeVisible()
  expect(within(shown).getByText('Broken leads')).toBeVisible()
  expect(within(shown).queryByText('1 blocking')).toBeNull()
})

test('the Part names its record, or says none is chosen', () => {
  show()
  expect(row('Packet A')).toHaveTextContent('Shared resistor · #29 ×2 lots')
  expect(screen.queryByText('No lots match this filter.')).toBeNull()
  expect(row('Bag half')).toHaveTextContent('No Part proposal')
  expect(row('Bag half')).not.toHaveTextContent('lots')
})

test('a Part with no record chosen says so', () => {
  const unchosen = {
    ...batch,
    parts: batch.parts.map((part) => ({ ...part, choice: { mode: 'unset' } })),
  } as CaptureSnapshotDto
  show({ batch: unchosen })
  expect(row('Packet A')).toHaveTextContent('Shared resistor · not chosen')
})

test('a lot opens from its name, and is selected by its box', async () => {
  const { inspect, toggle } = show()
  await userEvent.click(within(row('Packet B')).getByRole('button', { name: 'Packet B' }))
  expect(inspect.mock.calls).toEqual([[b]])
  await userEvent.click(within(row('Packet B')).getByRole('checkbox'))
  expect(toggle.mock.calls).toEqual([[b]])
  expect(inspect).toHaveBeenCalledOnce()
})

test('selecting all takes only the lots listed', async () => {
  const { toggleAll } = show({ lotIds: [b, 'gone', d] })
  expect(screen.queryByRole('row', { name: /Packet A/ })).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: /all/i }))
  expect(toggleAll.mock.calls).toEqual([[[b, d]]])
})

test('a filter that matches nothing says so', () => {
  show({ lotIds: [] })
  expect(screen.getByText('No lots match this filter.')).toBeVisible()
})
