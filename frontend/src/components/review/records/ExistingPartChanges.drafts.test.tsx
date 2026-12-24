import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, ExistingPartHoldingsDto } from '@invimport/contracts'
import {
  LOT_1,
  LOT_2,
  confirmedTolerance,
  dirtyReports,
  holdings,
  makerPart,
  partBatch,
  partRecord,
  searchedAgain,
  tolerance,
  unreadHoldings,
} from '#/test/existing-part'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'
import type { Save } from './draft'

/*
 * An unsaved change to an existing Part stays on screen, and guards the page, whatever later reads
 * of InvenTree or of Records leave out. Rendered through the record's page, which owns the section.
 */

const { guarded, reportFor } = dirtyReports()

function show(record: BatchRecordDto, first = holdings(), save: Save = vi.fn(async () => true)) {
  const readPart = vi.fn<() => Promise<ExistingPartHoldingsDto>>(async () => first)

  const page = (now: BatchRecordDto) => (
    <RecordDetail
      batch={partBatch}
      record={now}
      readPart={readPart}
      save={save}
      disabled={false}
      reportFor={reportFor}
    />
  )

  const view = render(page(record))

  return {
    save,
    async readAgain(next: ExistingPartHoldingsDto) {
      readPart.mockResolvedValue(next)
      await userEvent.click(screen.getByRole('button', { name: 'Read InvenTree again' }))
    },
    now: (next: BatchRecordDto) => view.rerender(page(next)),
  }
}

const mpn = () => screen.queryByLabelText<HTMLInputElement>('MPN')

const field = () => screen.queryByLabelText<HTMLInputElement>('New value for Tolerance')

const otherPart = (changes = [tolerance({ part_pk: '200' })]) =>
  partRecord(changes, {
    label: 'RES-0200',
    mapped: { model: 'part', pk: '200' },
    match_target: { decision: 'add_stock', part_pk: '200', name: 'RES-0200', lot_ids: [LOT_1] },
  })

const NOTHING = { manufacturer_parts: null, supplier_parts: null }

describe('a later read of InvenTree that says less', () => {
  const many = Array.from({ length: 100 }, (_, index) => ({
    row_pk: String(8000 + index),
    company_pk: '700',
    company: 'Acme',
    number: `A-${index}`,
  }))

  it.each([
    ['can’t show the Part', unreadHoldings('unavailable'), /InvenTree couldn’t show RES-0144/],
    ['refuses the list', holdings({ manufacturer_parts: null }), /didn’t give RES-0144’s manufac/],
    [
      'gives more rows than can be checked',
      holdings({ manufacturer_parts: { rows: many, complete: false } }),
      /more than 100 manufacturer parts/,
    ],
    [
      'finds it no longer purchaseable',
      holdings({ purchaseable: false, ...NOTHING }),
      /isn’t purchaseable in InvenTree/,
    ],
  ])('keeps a typed company part when it %s, and says why', async (_, next, why) => {
    const page = show(partRecord([makerPart()]))
    await userEvent.type(await screen.findByLabelText('MPN'), 'RC-1')
    await page.readAgain(next)
    expect(await screen.findByText(why)).toBeVisible()
    expect(mpn()).toHaveValue('RC-1')
    expect(mpn()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add manufacturer part' })).toBeDisabled()
    expect(guarded()).toBe(true)
    await page.readAgain(holdings())
    await waitFor(() => expect(mpn()).toBeEnabled())
    expect(mpn()).toHaveValue('RC-1')
  })

  it('lets a change that can’t be made be discarded', async () => {
    const page = show(partRecord([]))
    await userEvent.type(await screen.findByLabelText('SKU'), '603-1')
    await page.readAgain(unreadHoldings('unavailable'))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard supplier part' }))
    expect(screen.queryByLabelText('SKU')).toBeNull()
    expect(guarded()).toBe(false)
    expect(screen.getByRole('heading', { name: 'Changes to RES-0144' })).toHaveFocus()
  })
})

it('keeps a typed value when Research no longer proposes one and InvenTree can’t be read', async () => {
  const page = show(partRecord([tolerance()]))
  await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
  page.now(partRecord([]))
  expect(field()).toHaveValue('2%')
  await page.readAgain(unreadHoldings('unavailable'))
  await waitFor(() => expect(field()).toBeDisabled())
  expect(field()).toHaveValue('2%')
  expect(guarded()).toBe(true)
})

describe('Match looking for the lot’s Part again', () => {
  it('keeps the section and its drafts, with nothing to confirm, until it decides', async () => {
    const page = show(partRecord([tolerance(), makerPart()]))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    await userEvent.type(screen.getByLabelText('MPN'), 'RC-1')
    page.now(searchedAgain())
    const section = within(screen.getByRole('region', { name: 'Changes to RES-0144' }))
    expect(section.getByRole('status')).toHaveTextContent(
      'Records has no Match decision to use RES-0144 for Lot 1 now',
    )
    expect(field()).toHaveValue('2%')
    expect(field()).toBeDisabled()
    expect(mpn()).toHaveValue('RC-1')
    expect(screen.getByRole('button', { name: 'Confirm Tolerance' })).toBeDisabled()
    expect(guarded()).toBe(true)
    page.now(partRecord([tolerance(), makerPart()]))
    await waitFor(() => expect(field()).toBeEnabled())
    expect(field()).toHaveValue('2%')
    expect(mpn()).toHaveValue('RC-1')
    expect(screen.getByRole('button', { name: 'Confirm Tolerance' })).toBeEnabled()
  })

  it('says so for confirmed changes too, with nothing unsaved', async () => {
    const page = show(partRecord([confirmedTolerance()]))
    await screen.findByText('InvenTree has 5%.')
    page.now(searchedAgain())
    expect(screen.getByRole('status')).toHaveTextContent(/confirmed before is shown again/)
    expect(field()).toBeNull()
  })

  it('keeps one lot’s draft while the other still has its decision', async () => {
    const both = (lots: string[]) =>
      partRecord(
        lots.map((lot) => tolerance({ lot_id: lot })),
        {
          match_target: {
            decision: 'add_stock',
            part_pk: '144',
            name: 'RES-0144',
            lot_ids: lots,
          },
        },
      )

    const page = show(both([LOT_1, LOT_2]))
    await screen.findAllByText('InvenTree has 5%.')

    const lot = () => within(screen.getByRole('group', { name: 'Lot 2' }))

    await userEvent.type(lot().getByLabelText('New value for Tolerance'), '2%')
    page.now(both([LOT_1]))
    expect(lot().getByLabelText('New value for Tolerance')).toHaveValue('2%')
    expect(screen.getByRole('status')).toHaveTextContent('for Lot 2 now')
    expect(guarded()).toBe(true)
  })

  it('never carries a draft to another Part, and says whose it is until discarded', async () => {
    const page = show(partRecord([tolerance()]))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    page.now(otherPart())
    const old = within(await screen.findByRole('group', { name: 'Lot 1 · RES-0144' }))
    expect(old.getByLabelText('New value for Tolerance')).toHaveValue('2%')
    expect(old.getByRole('button', { name: 'Confirm Tolerance' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent(
      /RES-0144.*unsaved changes below are for RES-0144/,
    )
    const values = screen.getAllByLabelText<HTMLInputElement>('New value for Tolerance')
    expect(values.map(({ value }) => value).sort()).toEqual(['', '2%'])
    await userEvent.click(old.getByRole('button', { name: 'Discard Tolerance' }))
    expect(screen.queryByRole('group', { name: 'Lot 1 · RES-0144' })).toBeNull()
    expect(guarded()).toBe(false)
  })

  it('says that what was confirmed for the old Part isn’t applied to a new one', async () => {
    const page = show(partRecord([confirmedTolerance()]))
    await screen.findByText('InvenTree has 5%.')
    page.now(otherPart([]))
    expect(await screen.findByText(/What was confirmed for RES-0144 isn’t applied/)).toBeVisible()
  })
})

describe('a value to fill', () => {
  const fill = {
    kind: 'parameter',
    label: 'Power',
    state: 'needs_confirmation',
    detail: 'Enter the value to fill, or leave it empty.',
    lot_id: LOT_1,
    part_pk: '144',
    template_pk: '213',
  } as const

  const filling = (fills: BatchRecordDto['fills'], part = '144') =>
    partRecord([], {
      mapped: { model: 'part', pk: part },
      match_target: {
        decision: 'fill_gaps',
        part_pk: part,
        name: `RES-0${part}`,
        lot_ids: [LOT_1],
      },
      ...(fills?.length ? { fills } : {}),
    })

  const power = () => screen.queryAllByLabelText<HTMLInputElement>('Power to fill')

  it('keeps its draft when Match no longer lists it, until discarded', async () => {
    const page = show(filling([fill]))
    await userEvent.type(power()[0], '1/8W')
    for (const next of [filling([]), searchedAgain()]) {
      page.now(next)
      expect(power().map(({ value }) => value)).toEqual(['1/8W'])
      expect(power()[0]).toBeDisabled()
      expect(guarded()).toBe(true)
    }
    await userEvent.click(screen.getByRole('button', { name: 'Discard Power' }))
    expect(power()).toEqual([])
    expect(guarded()).toBe(false)
  })

  it('never carries its draft to another Part', async () => {
    const page = show(filling([fill]))
    await userEvent.type(power()[0], '1/8W')
    page.now(filling([{ ...fill, part_pk: '200' }], '200'))
    expect(power().map(({ value, disabled }) => [value, disabled])).toEqual([
      ['', false],
      ['1/8W', true],
    ])
  })
})
