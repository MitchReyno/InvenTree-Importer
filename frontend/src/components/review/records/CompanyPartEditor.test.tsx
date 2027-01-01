import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto, LotRoundDto } from '@invimport/contracts'
import { SavingContext } from '#/context'
import {
  DIGIKEY,
  DRAFT_MAKER,
  DRAFT_SUPPLIER,
  LOT_1,
  VISHAY,
  YAGEO,
  holdings,
  makerPart,
  partBatch,
  withNewSupplier,
  type PartChange,
} from '#/test/existing-part'
import { deferred } from '#/test/deferred'
import { maker, observationOf, renderGaining } from '#/test/inventree-picks'
import { pickerText, pickOption } from '#/test/picker'
import { render } from '#/test/render'
import type { HeldCompanyPart, PartRole } from '#/records/part-holdings'
import { CompanyPartEditor } from './CompanyPartEditor'
import type { Save } from './draft'

const makers = holdings().manufacturer_parts!.rows

/** The batch once Yageo, or a company like it, is read after the page loaded. */
function yageoReadAgain(more: Partial<CaptureSnapshotDto['observations'][number]>) {
  const first = partBatch.observations.find(({ id }) => id === YAGEO.observation_id)!
  const read = { ...first, id: DRAFT_MAKER.draft_id, ...more }
  return { ...partBatch, observations: [...partBatch.observations, read] }
}

type View = {
  role?: PartRole
  change?: PartChange
  rows?: readonly HeldCompanyPart[] | null
  save?: Save
  ready?: boolean
  claim?: LotRoundDto
  batch?: typeof partBatch
}

function editor({
  role = 'manufacturer',
  change,
  rows = makers,
  save,
  ready = true,
  claim,
  batch = partBatch,
}: View) {
  return (
    <CompanyPartEditor
      batch={batch}
      lotId={LOT_1}
      partPk="144"
      partName="RES-0144"
      role={role}
      change={change}
      rows={rows}
      blocked={null}
      unread={null}
      claim={claim}
      save={save ?? vi.fn()}
      disabled={false}
      ready={ready}
      report={() => {}}
      onGone={() => {}}
      current
    />
  )
}

const add = () => screen.getByRole('button', { name: /^Add (manufacturer|supplier) part$/ })

async function pick(role: string, company: string) {
  await userEvent.click(screen.getByRole('combobox', { name: role }))
  await userEvent.click(await screen.findByRole('option', { name: company }))
}

const chosen = (company: typeof YAGEO | typeof DRAFT_MAKER, number: string) =>
  makerPart({
    state: 'ready',
    detail: `One approval adds the manufacturer part ${number} from Yageo to RES-0144.`,
    chosen: { company, number },
  })

const picked = { kind: 'confirm_company_part', lot_id: LOT_1, part_pk: '144' }

describe('CompanyPartEditor', () => {
  it('shows what the Part has, and chooses Research’s maker and MPN', async () => {
    const save = vi.fn(async () => true)
    render(editor({ change: makerPart(), save }))
    expect(screen.getByText('InvenTree has CRCW-10K from Vishay.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s part' }))
    await userEvent.click(add())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: { company: YAGEO, number: 'RC0603' },
      company_name: 'Yageo',
      base: null,
    })
  })

  it('asks which company it is once the batch has another of the name filled in', async () => {
    const save = vi.fn(async () => false)
    const change = makerPart()
    const { rerender } = render(editor({ change, save }))
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s part' }))
    expect(screen.getByText(`Yageo (#${YAGEO.pk})`)).toBeVisible()

    // The server refused it, and the page has the company read since.
    rerender(editor({ change, save, batch: yageoReadAgain({ pk: '950', label: 'YAGEO' }) }))
    expect(screen.getByText(/^More than one manufacturer matches Yageo/)).toBeVisible()
    expect(screen.getByLabelText<HTMLInputElement>('MPN').value).toBe('RC0603')
    expect(add()).toBeDisabled()
    await pick('Manufacturer', 'Not chosen')
    expect(add()).toBeDisabled()

    // One the operator chooses is sent as theirs, with no name to check.
    await pick('Manufacturer', `Yageo (#${YAGEO.pk})`)
    await userEvent.click(add())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: { company: YAGEO, number: 'RC0603' },
      base: null,
    })
  })

  it('keeps the company filled in when it is read again, and sends no name once the operator picks it', async () => {
    const save = vi.fn(async () => true)
    const change = makerPart()
    const { rerender } = render(editor({ change, save }))
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s part' }))
    rerender(editor({ change, save, batch: yageoReadAgain({}) }))
    expect(add()).toBeEnabled()
    expect(pickerText('Manufacturer')).toBe(`Yageo (#${YAGEO.pk})`)
    // The batch keeps both reads, and the one chosen is listed.
    await pick('Manufacturer', `Yageo (#${YAGEO.pk})`)
    await userEvent.click(add())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: { company: YAGEO, number: 'RC0603' },
      base: null,
    })
  })

  it('leaves the company to the operator when none of the batch’s has Research’s name', async () => {
    const change = makerPart({
      proposed: { value: 'X-1', company: 'Intel', proposal_id: LOT_1 },
    })
    render(editor({ change }))
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s part' }))
    expect(screen.getByLabelText<HTMLInputElement>('MPN').value).toBe('X-1')
    expect(screen.getByText(/Intel isn’t one of this batch’s manufacturers/)).toBeVisible()
    expect(add()).toBeDisabled()
  })

  it('takes a manufacturer found in InvenTree, once it is read', async () => {
    const save = vi.fn(async () => true)
    const nexperia = maker('701', 'Nexperia')
    const slow = deferred<CaptureObservationDto | null>()
    const { user } = renderGaining((batch) => editor({ batch, change: makerPart(), save }), {
      batch: partBatch,
      inventree: [nexperia],
      read: () => slow.promise,
    })
    await user.type(screen.getByLabelText('MPN'), 'BC847')
    await pickOption(user, 'Manufacturer', 'Nexperia (#701)')
    expect(add()).toBeDisabled()
    // What is being read would replace Research’s company.
    expect(screen.getByRole('button', { name: 'Use Research’s part' })).toBeDisabled()
    await act(async () => slow.resolve(observationOf(nexperia, partBatch)))
    await user.click(add())
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: {
        company: expect.objectContaining({ model: 'company', pk: '701' }),
        number: 'BC847',
      },
      base: null,
    })
  })

  it('shows a part saved elsewhere while a company is read, and never saves over it unasked', async () => {
    const nexperia = maker('701', 'Nexperia')
    const slow = deferred<CaptureObservationDto | null>()
    let change = chosen(YAGEO, 'RC0603')
    const { user, change: refresh } = renderGaining((batch) => editor({ batch, change }), {
      batch: partBatch,
      inventree: [nexperia],
      read: () => slow.promise,
    })
    await pickOption(user, 'Manufacturer', 'Nexperia (#701)')
    change = chosen(YAGEO, 'THEIRS-1')
    refresh((now) => ({ ...now }))
    expect(screen.getByLabelText('MPN')).toHaveValue('RC0603')
    await act(async () => slow.resolve(observationOf(nexperia, partBatch)))
    expect(screen.getByLabelText('MPN')).toHaveValue('RC0603')
    expect(screen.getByRole('group', { name: /changed since you started/ })).toHaveTextContent(
      'THEIRS-1 from Yageo',
    )
    expect(screen.getByRole('button', { name: 'Save manufacturer part' })).toBeDisabled()
  })

  it('keeps a company being read while InvenTree’s list becomes unknown', async () => {
    const nexperia = maker('701', 'Nexperia')
    const slow = deferred<CaptureObservationDto | null>()
    let rows: View['rows'] = makers
    const { user, change: refresh } = renderGaining((batch) => editor({ batch, rows }), {
      batch: partBatch,
      inventree: [nexperia],
      read: () => slow.promise,
    })
    await pickOption(user, 'Manufacturer', 'Nexperia (#701)')
    rows = null
    refresh((now) => ({ ...now }))
    await act(async () => slow.resolve(observationOf(nexperia, partBatch)))
    expect(pickerText('Manufacturer')).toBe('Nexperia (#701)')
  })

  it.each(['before', 'after'])(
    'still says why a company couldn’t be read when InvenTree’s list becomes unknown %s it',
    async (when) => {
      const slow = deferred<CaptureObservationDto | null>()
      let rows: View['rows'] = makers
      const { user, change: refresh } = renderGaining((batch) => editor({ batch, rows }), {
        batch: partBatch,
        inventree: [maker('701', 'Nexperia')],
        read: () => slow.promise,
      })

      const lose = () => {
        rows = null
        refresh((now) => ({ ...now }))
      }

      await pickOption(user, 'Manufacturer', 'Nexperia (#701)')
      if (when === 'before') {
        lose()
      }
      await act(async () => slow.resolve(null))
      if (when === 'after') {
        lose()
      }
      expect(screen.getByRole('alert')).toHaveTextContent(/“Nexperia” could not be read/)
      await user.click(screen.getByRole('button', { name: 'Discard manufacturer part' }))
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it('takes a manufacturer the batch drafted, and never offers one as a supplier', async () => {
    const save = vi.fn(async () => true)
    const { unmount } = render(editor({ save }))
    await pick('Manufacturer', 'SEEQ (new)')
    await userEvent.type(screen.getByLabelText('MPN'), ' DQ2816 ')
    await userEvent.click(add())
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ choice: { company: DRAFT_MAKER, number: 'DQ2816' } }),
    )
    unmount()
    render(editor({ role: 'supplier', rows: [] }))
    expect(screen.getByText('InvenTree has no supplier part for it.')).toBeVisible()
    await userEvent.click(screen.getByRole('combobox', { name: 'Supplier' }))
    expect(await screen.findByRole('option', { name: `DigiKey (#${DIGIKEY.pk})` })).toBeVisible()
    expect(screen.queryByRole('option', { name: 'SEEQ (new)' })).toBeNull()
  })

  it('takes the batch’s new supplier, and keeps it once only this Part names it', async () => {
    const save = vi.fn(async () => true)
    const batch = withNewSupplier()
    const { unmount } = render(editor({ role: 'supplier', rows: [], save, batch }))
    await pick('Supplier', 'Rockby (new)')
    await userEvent.type(screen.getByLabelText('SKU'), 'RB-1')
    await userEvent.click(add())
    const choice = { company: DRAFT_SUPPLIER, number: 'RB-1' }
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'supplier',
      choice,
      base: null,
    })
    unmount()
    const change = makerPart({
      kind: 'supplier_part',
      label: 'Supplier part',
      state: 'ready',
      detail: 'One approval adds the supplier part RB-1 from Rockby (new) to RES-0144.',
      chosen: choice,
    })
    const later = { ...batch, settings_intent: null }
    render(editor({ role: 'supplier', rows: [], change, batch: later }))
    expect(pickerText('Supplier')).toBe('Rockby (new)')
  })

  it('confirms again, unchanged, a part a round added and someone took out', async () => {
    const save = vi.fn(async () => true)
    const round = { round_number: '2', run_id: null, outcome: 'gone', planned: 'RC0603' } as const
    const change = { ...chosen(YAGEO, 'RC0603'), last_planned: round }
    const view = render(editor({ change, rows: [], save }))
    expect(screen.getByText(/^Round 2 added RC0603, and InvenTree no longer has it/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm manufacturer part again' }))
    const same = { company: YAGEO, number: 'RC0603' }
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: same,
      base: same,
    })

    const claim = { round_number: '3', run_id: null, outcome: 'made', live: true } as const
    view.rerender(editor({ change, rows: [], save, claim }))
    expect(
      screen.getByText(/^Round 2 added RC0603, and InvenTree no longer has it\.$/),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save manufacturer part' })).toBeDisabled()
    expect(screen.getByLabelText('MPN')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear manufacturer part' })).toBeEnabled()
  })

  it('refuses a second number from a company the Part already has one from', async () => {
    render(editor({}))
    await pick('Manufacturer', `Vishay (#${VISHAY.pk})`)
    await userEvent.type(screen.getByLabelText('MPN'), 'CRCW-22K')
    expect(screen.getByText(/already has CRCW-10K from Vishay.*never adds another/)).toBeVisible()
    expect(add()).toBeDisabled()
  })

  it('allows the manufacturer part the Part has, which only a new supplier part would use', async () => {
    const save = vi.fn(async () => true)
    render(editor({ save }))
    await pick('Manufacturer', `Vishay (#${VISHAY.pk})`)
    await userEvent.type(screen.getByLabelText('MPN'), 'CRCW-10K')
    expect(
      screen.getByText(/so approval doesn’t add it again.*links to it.*datasheet/),
    ).toBeVisible()
    await userEvent.click(add())
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ choice: { company: VISHAY, number: 'CRCW-10K' } }),
    )
  })

  it('refuses the supplier part the Part has', async () => {
    const rows = [{ row_pk: '7201', company_pk: DIGIKEY.pk, company: 'DigiKey', number: 'DK-1' }]
    render(editor({ role: 'supplier', rows }))
    await pick('Supplier', `DigiKey (#${DIGIKEY.pk})`)
    await userEvent.type(screen.getByLabelText('SKU'), 'DK-1')
    expect(
      screen.getByText(/already has DK-1 from DigiKey, so there is nothing to add/),
    ).toBeVisible()
    expect(add()).toBeDisabled()
  })

  it('clears a choice with InvenTree unread, sending the choice it was made from', async () => {
    const save = vi.fn(async () => true)
    render(editor({ change: chosen(YAGEO, 'RC0603'), rows: null, ready: false, save }))
    expect(screen.getByText(/One approval adds the manufacturer part RC0603/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Clear manufacturer part' }))
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...picked,
      role: 'manufacturer',
      choice: null,
      base: { company: YAGEO, number: 'RC0603' },
    })
  })

  it('says when the Part gained a chosen company’s part since', () => {
    const rows = [{ row_pk: '7102', company_pk: YAGEO.pk, company: 'Yageo', number: 'RC-OTHER' }]
    render(editor({ change: chosen(YAGEO, 'RC0603'), rows }))
    expect(screen.getByText('Needs choosing again')).toBeVisible()
    expect(screen.getByText(/already has RC-OTHER from Yageo.*clear this/)).toBeVisible()
    expect(screen.queryByText(/One approval adds/)).toBeNull()
  })

  it.each([undefined, 'manufacturer_part_present' as const])(
    'says once which number InvenTree has from the company, after a round found %s',
    (conflict) => {
      const rows = [{ row_pk: '7102', company_pk: YAGEO.pk, company: 'Yageo', number: 'RC-OTHER' }]
      const round = { round_number: '1', run_id: null, outcome: 'not_made' as const, conflict }
      const change = { ...chosen(YAGEO, 'RC0603'), ...(conflict && { last_planned: round }) }
      const { container } = render(editor({ change, rows }))
      expect(container.textContent.match(/RC-OTHER/g)).toHaveLength(1)
      expect(container.textContent.match(/already ha[sd]/g)).toHaveLength(1)
    },
  )

  it('has nothing left to do once the Part has the part chosen, which can still be cleared', async () => {
    const rows = [{ row_pk: '7102', company_pk: YAGEO.pk, company: 'Yageo', number: 'RC0603' }]
    render(editor({ change: chosen(YAGEO, 'RC0603'), rows }))
    expect(screen.getByText('InvenTree has this already')).toBeVisible()
    expect(screen.getByText(/^Approval doesn’t add it again/)).toBeVisible()
    expect(screen.queryByText(/already has/)).toBeNull()
    expect(screen.queryByText('Confirmed')).toBeNull()
    expect(screen.queryByText(/One approval adds/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Clear manufacturer part' })).toBeEnabled()
    // The pill stays about what is chosen while a draft says something else.
    await userEvent.type(screen.getByLabelText('MPN'), '-9')
    expect(screen.getByText('InvenTree has this already')).toBeVisible()
    expect(screen.getByText(/never adds another/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save manufacturer part' })).toBeDisabled()
  })

  it('knows a drafted maker an earlier round made by its name', () => {
    const rows = [{ row_pk: '7102', company_pk: '640', company: 'SEEQ', number: 'DQ2816' }]
    render(editor({ change: chosen(DRAFT_MAKER, 'DQ2816'), rows }))
    expect(screen.getByText('InvenTree has this already')).toBeVisible()
  })

  it('waits when another tab chose a part under a draft', async () => {
    const save = vi.fn(async () => true)
    const { rerender } = render(editor({ save }))
    await pick('Manufacturer', 'SEEQ (new)')
    await userEvent.type(screen.getByLabelText('MPN'), 'DQ2816')
    rerender(editor({ change: chosen(YAGEO, 'RC0603'), save }))
    const changed = screen.getByRole('group', {
      name: 'Manufacturer part changed since you started editing',
    })
    expect(changed).toHaveTextContent('now RC0603 from Yageo')
    expect(screen.getByRole('button', { name: 'Save manufacturer part' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save manufacturer part' }))
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        choice: { company: DRAFT_MAKER, number: 'DQ2816' },
        base: { company: YAGEO, number: 'RC0603' },
      }),
    )
  })

  it('chooses nothing on an old read of InvenTree, or while another save runs', async () => {
    const { unmount } = render(editor({ change: makerPart(), ready: false }))
    await userEvent.click(screen.getByRole('button', { name: 'Use Research’s part' }))
    expect(add()).toBeDisabled()
    unmount()
    render(
      <SavingContext.Provider value={{ saving: true, setSaving: () => {} }}>
        {editor({ change: chosen(YAGEO, 'RC0603') })}
      </SavingContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Clear manufacturer part' })).toBeDisabled()
  })
})
