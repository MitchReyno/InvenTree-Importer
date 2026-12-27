import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import {
  LOT_1,
  LOT_2,
  holdings,
  makerPart,
  partBatch,
  partRecord,
  tolerance,
  type PartChange,
} from '#/test/existing-part'
import { partLots } from '#/records/part-lots'
import { render } from '#/test/render'
import { LotPartChanges, type BlockedRows, type HeldRows } from './LotPartChanges'

const read = holdings()
const HELD: HeldRows = {
  parameters: read.parameters!.rows,
  manufacturer: read.manufacturer_parts!.rows,
  supplier: read.supplier_parts!.rows,
}
const UNKNOWN: HeldRows & BlockedRows = { parameters: null, manufacturer: null, supplier: null }

const show = (changes: PartChange[], props: object = {}) =>
  render(
    <LotPartChanges
      batch={partBatch}
      lot={partLots(partRecord(changes))[0]}
      current
      heading={undefined}
      fills={[]}
      held={HELD}
      blocked={UNKNOWN}
      unread={null}
      claim={undefined}
      ready
      save={vi.fn()}
      disabled={false}
      report={() => {}}
      onGone={() => {}}
      {...props}
    />,
  )

it('shows only its own lot’s changes, under its heading', () => {
  show([tolerance(), makerPart({ lot_id: LOT_2 })], { heading: 'Reel 1' })
  expect(screen.getByRole('group', { name: 'Reel 1' })).toBeVisible()
  expect(screen.getByLabelText('New value for Tolerance')).toBeVisible()
  expect(screen.queryByText(/Research proposes RC0603/)).not.toBeInTheDocument()
})

it('names a parameter the batch never read by the name InvenTree gives it', () => {
  show([tolerance({ label: 'Parameter 211' })])
  expect(screen.getByLabelText('New value for Tolerance')).toBeVisible()
})

it('keeps a parameter chosen from the list open, and stops offering it', async () => {
  show([tolerance()])
  await userEvent.click(screen.getByRole('combobox', { name: 'Change another parameter' }))
  await userEvent.click(screen.getByRole('option', { name: 'Grade: Commercial' }))
  expect(screen.getByLabelText('New value for Grade')).toBeVisible()
  expect(
    screen.queryByRole('combobox', { name: 'Change another parameter' }),
  ).not.toBeInTheDocument()
})

it('offers no company part while its list is unknown, but still shows Research’s', () => {
  const view = show([], { held: UNKNOWN })
  expect(screen.queryByText(/^(Manufacturer|Supplier) part$/)).not.toBeInTheDocument()
  view.unmount()
  show([makerPart()], { held: UNKNOWN })
  expect(screen.getByText('Manufacturer part')).toBeVisible()
  expect(screen.queryByLabelText('MPN')).not.toBeInTheDocument()
  expect(screen.queryByText('Supplier part')).not.toBeInTheDocument()
})

it('blocks a change only while a value to fill is confirmed for that parameter', () => {
  const fill = {
    kind: 'parameter',
    label: 'Parameter 211',
    state: 'needs_recheck',
    detail: 'Match could not confirm that this parameter is missing.',
    lot_id: LOT_1,
    part_pk: '144',
    template_pk: '211',
    confirmed: { value: '1%', source: { kind: 'operator' } },
  } as const
  const view = show([tolerance()], { fills: [fill] })
  expect(screen.getByLabelText('New value for Tolerance')).toBeDisabled()
  view.unmount()
  show([tolerance()], { fills: [{ ...fill, lot_id: LOT_2 }] })
  expect(screen.getByLabelText('New value for Tolerance')).toBeEnabled()
})

it('offers nothing new for a lot Records no longer decides for', () => {
  show([tolerance(), makerPart()], { current: false })
  expect(document.querySelector('input')).toBeNull()
})
