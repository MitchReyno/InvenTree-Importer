import { screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { render } from '#/test/render'
import { LotRoundNote } from './LotRoundNote'

const BATCH = testId('a', 1)
const RUN = testId('e', 2)
const LOT = testId('b', 1)
const PART = testId('c', 1)

const batchOf = (lot: object = {}, more: object = {}) =>
  ({
    id: BATCH,
    archived: false,
    lots: [{ id: LOT, part_subject_id: PART, excluded: null, ...lot }],
    ...more,
  }) as unknown as CaptureSnapshotDto

const show = (
  facts: Partial<LotRoundDto> | undefined,
  { batch = batchOf(), on = 'Lots' as 'Lots' | 'Records' } = {},
) =>
  render(
    <LotRoundNote
      batch={batch}
      lot={batch.lots[0]!}
      on={on}
      round={
        facts && { round_number: '2', run_id: RUN, outcome: 'not_made', live: false, ...facts }
      }
    />,
  ).container

const refused = (field: string): Partial<LotRoundDto> => ({
  rejected: true,
  refused_fields: [field],
})

it('is empty for a lot no round had', () => {
  expect(show(undefined)).toBeEmptyDOMElement()
})

it('names the item a round added, and links the round', () => {
  expect(show({ outcome: 'made', live: true, stock_item: '60' })).toHaveTextContent(
    'Round 2 added this lot to InvenTree as stock item #60.',
  )
  expect(screen.getByRole('link', { name: 'Round 2' })).toHaveAttribute(
    'href',
    `#${BATCH}/changes/added/${RUN}`,
  )
})

it('links the page that corrects a refusal, from any other page', () => {
  const price = refused('purchase_price_currency')
  const said =
    'Round 2 didn’t add this lot: InvenTree refused its currency. Correct it in Records, then prepare again.'
  const { unmount } = render(<div />)
  expect(show(price)).toHaveTextContent(said)
  expect(screen.getByRole('link', { name: 'Records' })).toHaveAttribute(
    'href',
    `#${BATCH}/review/records/stock_item/${LOT}`,
  )
  unmount()
  const onRecords = show(price, { on: 'Records' })
  expect(onRecords).toHaveTextContent(said)
  expect(onRecords.querySelectorAll('a')).toHaveLength(1)
})

it.each<[string, Partial<LotRoundDto>, string]>([
  ['Lots', refused('quantity'), `#${BATCH}/review/lots/${LOT}`],
  [
    'Records',
    { ruled_out_by: { kind: 'create_part', ...refused('name') } },
    `#${BATCH}/review/records/part/${PART}`,
  ],
  // Which of the batch's drafts it was isn't known here.
  [
    'Records',
    { ruled_out_by: { kind: 'create_category', ...refused('name') } },
    `#${BATCH}/review/records`,
  ],
  [
    'Capture',
    { ruled_out_by: { kind: 'create_location', ...refused('name') } },
    `#${BATCH}/capture`,
  ],
])('sends a lot stopped otherwise to %s', (name, facts, href) => {
  // The note is on the page that isn't the one linked.
  show(facts, { on: name === 'Lots' ? 'Records' : 'Lots' })
  expect(screen.getByRole('link', { name })).toHaveAttribute('href', href)
})

it('gives no advice for a lot that can’t be prepared', () => {
  const why = /Round 2 didn’t add this lot: InvenTree refused its currency\.$/
  const excluded = batchOf({ excluded: { reason: 'Damaged', at: '2026-12-01T00:00:00.000Z' } })
  const price = refused('purchase_price_currency')
  expect(show(price, { batch: excluded }).textContent).toMatch(why)
  expect(show(price, { batch: batchOf({}, { archived: true }) }).textContent).toMatch(why)
  expect(show({ live: true }, { batch: excluded }).textContent).toMatch(
    /Round 2 didn’t add this lot, but isn’t finished\.$/,
  )
})

it('warns of a lot that may be in InvenTree already', () => {
  const lost = { outcome: 'gone', live: true, conflict: 'order_line_received' } as const
  expect(show(lost)).toHaveTextContent(/Its stock may be in InvenTree already/)
  expect(screen.queryByText(/deleted in InvenTree/)).toBeNull()
})
