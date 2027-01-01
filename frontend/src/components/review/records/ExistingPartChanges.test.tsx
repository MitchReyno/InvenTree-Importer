import { cloneElement } from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { BatchRecordDto, ExistingPartHoldingsDto } from '@invimport/contracts'
import {
  LOT_1,
  LOT_2,
  YAGEO,
  confirmedTolerance,
  holdings,
  makerPart,
  partBatch,
  partRecord,
  tolerance,
  unreadHoldings,
} from '#/test/existing-part'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { ExistingPartChanges } from './ExistingPartChanges'
import type { Save } from './draft'

type Read = (batchId: string, partPk: string) => Promise<ExistingPartHoldingsDto>

const report = vi.fn()

const reportFor = () => report

function section(record: BatchRecordDto, readPart: Read | undefined, save: Save = vi.fn()) {
  return (
    <ExistingPartChanges
      recordTitle={{ current: null }}
      batch={partBatch}
      record={record}
      readPart={readPart}
      save={save}
      disabled={false}
      reportFor={reportFor}
    />
  )
}

const reads = (value = holdings()) => vi.fn<Read>(async () => value)

const box = () => screen.getByRole('region', { name: 'Changes to RES-0144' })

describe('ExistingPartChanges', () => {
  it('reads the Part when its record opens, and shows each change beside what it holds', async () => {
    const readPart = reads()
    render(section(partRecord([tolerance(), makerPart()]), readPart))
    expect(screen.getByRole('status')).toHaveTextContent('Reading RES-0144 from InvenTree…')
    expect(await screen.findByText('InvenTree has 5%.')).toBeVisible()
    expect(screen.getByText('InvenTree has CRCW-10K from Vishay.')).toBeVisible()
    expect(screen.getByText('InvenTree has no supplier part for it.')).toBeVisible()
    expect(readPart).toHaveBeenCalledExactlyOnceWith(partBatch.id, '144')
  })

  it('offers any other populated parameter, but not a fill or one already shown', async () => {
    const fill = {
      kind: 'parameter',
      label: 'Grade',
      state: 'needs_confirmation',
      detail: 'Enter the value.',
      lot_id: LOT_1,
      part_pk: '144',
      template_pk: '212',
    } as const
    const { unmount } = render(section(partRecord([tolerance()], { fills: [fill] }), reads()))
    await screen.findByText('InvenTree has 5%.')
    expect(screen.queryByRole('combobox', { name: 'Change another parameter' })).toBeNull()
    unmount()

    render(section(partRecord([tolerance()]), reads()))
    await userEvent.click(await screen.findByRole('combobox', { name: 'Change another parameter' }))
    // Power is empty, so it is something to fill, not to change.
    expect((await screen.findAllByRole('option')).map((item) => item.textContent)).toEqual([
      'Grade: Commercial',
    ])
    await userEvent.click(screen.getByRole('option', { name: 'Grade: Commercial' }))
    expect(screen.getByLabelText('New value for Grade')).toBeEnabled()
  })

  it('says why nothing can be changed, once, and still offers what can', async () => {
    const { unmount } = render(
      section(partRecord([tolerance()]), reads(holdings({ locked: true }))),
    )
    expect(await screen.findByText(/^RES-0144 is locked in InvenTree/)).toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(/is locked in InvenTree/)
    expect(screen.getByLabelText('New value for Tolerance')).toBeDisabled()
    expect(screen.getByLabelText('MPN')).toBeEnabled()
    unmount()

    const sold = holdings({ purchaseable: false, manufacturer_parts: null, supplier_parts: null })
    render(section(partRecord([tolerance()]), reads(sold)))
    expect(await screen.findAllByText(/isn’t purchaseable in InvenTree/)).toHaveLength(1)
    expect(screen.getByLabelText('New value for Tolerance')).toBeEnabled()
    expect(screen.queryByLabelText('MPN')).toBeNull()
  })

  it('calls a confirmed change confirmed only while the Part can take it', async () => {
    const maker = makerPart({
      state: 'ready',
      detail: 'One approval adds RC0603 from Yageo to RES-0144.',
      chosen: { company: YAGEO, number: 'RC0603' },
    })
    const changes = [confirmedTolerance(), maker]
    const stuck = 'Confirmed; can’t be applied now'
    const { unmount } = render(section(partRecord(changes), reads(holdings({ locked: true }))))
    // The lock refuses the parameter and not the company part.
    expect(await screen.findByText(stuck)).toBeVisible()
    expect(screen.getByText('Confirmed')).toBeVisible()
    expect(screen.queryByText(changes[0].detail)).toBeNull()
    unmount()

    const sold = holdings({ purchaseable: false, manufacturer_parts: null, supplier_parts: null })
    const second = render(section(partRecord(changes), reads(sold)))
    expect(await screen.findByText(stuck)).toBeVisible()
    expect(screen.getByText('Confirmed')).toBeVisible()
    second.unmount()

    // Locked after an earlier round made the change, which leaves nothing for the lock to stop.
    const made = holdings({ locked: true })
    made.parameters!.rows[0].data = '1%'
    render(section(partRecord([confirmedTolerance()]), reads(made)))
    expect(await screen.findByText('InvenTree has this already')).toBeVisible()
    expect(screen.queryByText(stuck)).toBeNull()
  })

  it('doesn’t call a change refused when only its list couldn’t be read here', async () => {
    const maker = makerPart({
      state: 'ready',
      detail: 'One approval adds RC0603 from Yageo to RES-0144.',
      chosen: { company: YAGEO, number: 'RC0603' },
    })
    const partial = { rows: holdings().manufacturer_parts!.rows, complete: false }
    for (const manufacturer_parts of [null, partial]) {
      const read = reads(holdings({ manufacturer_parts }))
      const { unmount } = render(section(partRecord([maker]), read))
      expect(await screen.findByText('Confirmed; not checked here')).toBeVisible()
      expect(screen.getByText('Preparing checks InvenTree again.')).toBeVisible()
      expect(screen.queryByText(maker.detail)).toBeNull()
      unmount()
    }
    // An unread list has no row for the value, which isn't the same as the Part not having one.
    render(section(partRecord([confirmedTolerance()]), reads(holdings({ parameters: null }))))
    expect(await screen.findByText('Confirmed; not checked here')).toBeVisible()
  })

  it('says a Part InvenTree no longer has once, and keeps Clear for what was confirmed', async () => {
    render(section(partRecord([confirmedTolerance()]), reads(unreadHoldings('not_found'))))
    expect(await screen.findAllByText(/InvenTree no longer has RES-0144/)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
  })

  it('reads again after a failure', async () => {
    const readPart = reads()
    readPart.mockRejectedValueOnce(new IntakeRequestError(503, 'target_unavailable'))
    render(section(partRecord([confirmedTolerance()]), readPart))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('RES-0144 couldn’t be read from InvenTree')
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: 'Read InvenTree again' }))
    expect(await screen.findByText('InvenTree has 5%.')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never says Confirmed before InvenTree is read, nor once a read failed', async () => {
    const maker = makerPart({
      state: 'ready',
      detail: 'One approval adds RC0603 from Yageo to RES-0144.',
      chosen: { company: YAGEO, number: 'RC0603' },
    })
    const first = deferred<ExistingPartHoldingsDto>()
    const readPart = vi.fn<Read>().mockReturnValueOnce(first.promise)
    render(section(partRecord([confirmedTolerance(), maker]), readPart))
    const checking = screen.getAllByText('Confirmed; checking InvenTree')
    expect(checking).toHaveLength(2)
    for (const pill of checking) {
      expect(pill.closest('[data-tone]')).toHaveAttribute('data-tone', 'neutral')
    }
    first.resolve(holdings())
    expect(await screen.findAllByText('Confirmed')).toHaveLength(2)

    // The rows it read before stay in view, and say nothing of what InvenTree has now.
    readPart.mockRejectedValueOnce(new IntakeRequestError(503, 'target_unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'Read InvenTree again' }))
    expect(await screen.findAllByText('Confirmed; not checked here')).toHaveLength(2)
    expect(screen.queryByText('Confirmed')).toBeNull()
  })

  it('takes no new change for a lot a round has, though none of its changes says so', async () => {
    const rounds = new Map([
      [LOT_1, { round_number: '2', run_id: null, outcome: 'made', live: true } as const],
    ])
    const lotOnly = section(partRecord([]), reads())
    render(cloneElement(lotOnly, { rounds }))
    expect(await screen.findByRole('combobox', { name: 'Change another parameter' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add manufacturer part' })).toBeDisabled()
    // Nothing was confirmed, so nothing is held back, and the lot says why once.
    expect(screen.queryByText(/^Can’t be sent/)).toBeNull()
    expect(screen.getAllByText(/^Round 2 already added this lot/)).toHaveLength(1)
  })

  it('holds confirming on what it last read once a later read fails', async () => {
    const readPart = reads()
    render(section(partRecord([tolerance()]), readPart))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    expect(screen.getByRole('button', { name: 'Confirm Tolerance' })).toBeEnabled()
    readPart.mockRejectedValueOnce(new IntakeRequestError(503, 'target_unavailable'))
    await userEvent.click(screen.getByRole('button', { name: 'Read InvenTree again' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Confirm Tolerance' })).toBeDisabled()
    expect(screen.getByLabelText<HTMLInputElement>('New value for Tolerance').value).toBe('2%')
  })

  it('takes one read at a time', async () => {
    const readPart = reads()
    render(section(partRecord([tolerance()]), readPart))
    await screen.findByText('InvenTree has 5%.')
    const again = deferred<ExistingPartHoldingsDto>()
    readPart.mockReturnValueOnce(again.promise)
    const button = screen.getByRole('button', { name: 'Read InvenTree again' })
    await userEvent.click(button)
    expect(button).toBeDisabled()
    again.resolve(holdings())
    await waitFor(() => expect(button).toBeEnabled())
  })

  it('gives each lot decided so its own changes, and no other lot any', async () => {
    const both: Partial<BatchRecordDto> = {
      match_target: {
        decision: 'add_stock',
        part_pk: '144',
        name: 'RES-0144',
        lot_ids: [LOT_1, LOT_2],
      },
    }
    const save = vi.fn(async () => true)
    const second = confirmedTolerance('5%', { lot_id: LOT_2 })
    const { unmount } = render(section(partRecord([tolerance(), second], both), reads(), save))
    await screen.findAllByText('InvenTree has 5%.')
    const lot = within(screen.getByRole('group', { name: 'Lot 2' }))
    await userEvent.click(lot.getByRole('button', { name: 'Clear Tolerance' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ lot_id: LOT_2 }))
    unmount()

    // The record covers Lot 2 too, so the one lot that can change the Part is named.
    render(section(partRecord([tolerance()]), reads()))
    await screen.findByText('InvenTree has 5%.')
    expect(screen.getByRole('group', { name: 'Lot 1' })).toBeVisible()
    expect(screen.queryByRole('group', { name: 'Lot 2' })).toBeNull()
  })

  it('reads nothing on a deployment that can’t apply changes, but can clear confirmed ones', () => {
    const readPart = reads()
    const unapplied = { part_changes_unapplied: true } as const
    const waiting = confirmedTolerance('5%', {
      state: 'confirmed_unavailable',
      detail:
        'Confirmed, but this deployment can’t change an existing Part: it isn’t set up to write those changes.',
    })
    const { unmount } = render(section(partRecord([waiting], unapplied), readPart))
    expect(screen.getByText(/isn’t set up to write those changes/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Clear Tolerance' })).toBeEnabled()
    expect(screen.queryByLabelText('MPN')).toBeNull()
    unmount()
    const { container } = render(section(partRecord([], unapplied), readPart))
    expect(container).toBeEmptyDOMElement()
    expect(readPart).not.toHaveBeenCalled()
  })

  it('names a parameter as InvenTree does when the batch never read its template', async () => {
    const unread = confirmedTolerance('5%', { label: 'Parameter 211', proposed: undefined })
    render(section(partRecord([unread]), reads()))
    expect(await screen.findByRole('button', { name: 'Clear Tolerance' })).toBeVisible()
  })

  it('keeps an edited parameter’s draft when its record entry goes', async () => {
    const { rerender } = render(section(partRecord([tolerance()]), reads()))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    rerender(section(partRecord([]), reads()))
    expect(screen.getByLabelText<HTMLInputElement>('New value for Tolerance').value).toBe('2%')
  })

  it('moves focus to its heading when a clear removes the pressed button', async () => {
    const save = vi.fn(async () => true)
    render(section(partRecord([confirmedTolerance()]), reads(), save))
    await screen.findByText('InvenTree has 5%.')
    await userEvent.click(screen.getByRole('button', { name: 'Clear Tolerance' }))
    expect(screen.getByRole('heading', { name: 'Changes to RES-0144' })).toHaveFocus()
  })

  it('shows what was confirmed where InvenTree can’t be read, such as a restored page', () => {
    render(section(partRecord([confirmedTolerance()]), undefined))
    expect(box()).toHaveTextContent('Confirmed; checking InvenTree')
    expect(screen.getByLabelText('New value for Tolerance')).toHaveValue('1%')
    expect(screen.queryByRole('button', { name: 'Read InvenTree again' })).toBeNull()
  })
})
