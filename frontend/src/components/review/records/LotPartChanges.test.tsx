import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import {
  LOT_1,
  LOT_2,
  holdings,
  makerPart,
  partBatch,
  partRecord,
  tolerance,
} from '#/test/existing-part'
import { render } from '#/test/render'
import { LotPartChanges, type HeldRows } from './LotPartChanges'

const read = holdings()
const HELD: HeldRows = {
  parameters: read.parameters!.rows,
  manufacturer: read.manufacturer_parts!.rows,
  supplier: read.supplier_parts!.rows,
}
const UNKNOWN: HeldRows = { parameters: null, manufacturer: null, supplier: null }

const show = (record: BatchRecordDto, props: object = {}) =>
  render(
    <LotPartChanges
      batch={partBatch}
      record={record}
      target={record.match_target!}
      lotId={LOT_1}
      heading={undefined}
      held={HELD}
      ready
      save={vi.fn()}
      disabled={false}
      reportFor={() => () => {}}
      {...props}
    />,
  )

it('shows only its own lot’s changes, under its heading', () => {
  show(partRecord([tolerance(), makerPart({ lot_id: LOT_2 })]), { heading: 'Reel 1' })
  expect(screen.getByRole('group', { name: 'Reel 1' })).toBeVisible()
  expect(screen.getByLabelText('New value for Tolerance')).toBeVisible()
  expect(screen.queryByText(/Research proposes RC0603/)).not.toBeInTheDocument()
})

it('names a parameter the batch never read by the name InvenTree gives it', () => {
  show(partRecord([tolerance({ label: 'Parameter 211' })]))
  expect(screen.getByLabelText('New value for Tolerance')).toBeVisible()
})

it('keeps a parameter chosen from the list open, and stops offering it', async () => {
  show(partRecord([tolerance()]))
  await userEvent.click(screen.getByRole('combobox', { name: 'Change another parameter' }))
  await userEvent.click(screen.getByRole('option', { name: 'Grade: Commercial' }))
  expect(screen.getByLabelText('New value for Grade')).toBeVisible()
  expect(
    screen.queryByRole('combobox', { name: 'Change another parameter' }),
  ).not.toBeInTheDocument()
})

it('offers no company part while its list is unknown, but still shows Research’s', () => {
  const view = show(partRecord([]), { held: UNKNOWN })
  expect(screen.queryByText(/^(Manufacturer|Supplier) part$/)).not.toBeInTheDocument()
  view.unmount()
  show(partRecord([makerPart()]), { held: UNKNOWN })
  expect(screen.getByText('Manufacturer part')).toBeVisible()
  expect(screen.queryByLabelText('MPN')).not.toBeInTheDocument()
  expect(screen.queryByText('Supplier part')).not.toBeInTheDocument()
})
