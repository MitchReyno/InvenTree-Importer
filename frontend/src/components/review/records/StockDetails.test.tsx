import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const lotId = id(101)

const INHERIT = { mode: 'inherit' }

function batchWith(stock?: object) {
  return {
    ...EMPTY_CAPTURE,
    id: id(1),
    title: 'Bench drawer',
    revision: '9',
    archived: false,
    target_context_id: context,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    lots: [
      {
        ...OPERATOR_LOT,
        id: lotId,
        label: 'Tube of 68000s',
        revision: '1',
        contribution_key: id(201),
        part_subject_id: null,
        quantity: { mode: 'set', value: '12' },
        location: { mode: 'inherit' },
      },
    ],
    observations: [],
    notes: [],
    ...(stock ? { stock } : {}),
  } as unknown as CaptureSnapshotDto
}

const stockRecord = {
  key: `stock_item:${lotId}`,
  type: 'stock_item',
  label: 'Tube of 68000s',
  state: 'new',
  target: null,
  fields: [
    { name: 'quantity', value: '12', origin: { kind: 'operator' } },
    {
      name: 'batch',
      value: '8231',
      origin: { kind: 'step', step: 'examine', proposal_id: id(740) },
    },
    { name: 'condition', value: 'Damaged', origin: { kind: 'operator' } },
    { name: 'status', value: 'Damaged (55)', origin: { kind: 'operator' } },
  ],
  part_ids: [],
  lot_ids: [lotId],
  decision: null,
  proposed_values: [
    {
      field: 'packaging',
      label: 'Packaging',
      value: 'Tube, sealed',
      step: 'examine',
      proposal_id: id(740),
      state: 'proposed',
      confirm: {
        kind: 'lot',
        id: lotId,
        stock: {
          packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
          base: { packaging: INHERIT },
        },
      },
    },
    {
      field: 'condition',
      label: 'Condition',
      value: 'Unopened',
      original: 'Factory sealed, unused',
      step: 'examine',
      proposal_id: id(740),
      // The operator set the condition otherwise, so this is only a suggestion.
      state: 'suggestion',
      confirm: {
        kind: 'lot',
        id: lotId,
        stock: {
          condition: { mode: 'set', value: 'unopened' },
          base: { condition: { mode: 'set', value: 'damaged' } },
        },
      },
    },
    {
      field: 'stock_tags',
      label: 'Tag',
      value: 'surplus',
      step: 'context',
      state: 'proposed',
      confirm: {
        kind: 'lot',
        id: lotId,
        stock: { add_tags: ['surplus'], base: { tags: INHERIT } },
      },
    },
    {
      field: 'stock_tags',
      label: 'Tag',
      value: 'NOS',
      step: 'examine',
      proposal_id: id(740),
      state: 'proposed',
      confirm: { kind: 'lot', id: lotId, stock: { add_tags: ['NOS'], base: { tags: INHERIT } } },
    },
  ],
  confirm_all: {
    kind: 'lot',
    id: lotId,
    stock: {
      packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      add_tags: ['surplus', 'NOS'],
      base: { packaging: INHERIT, tags: INHERIT },
    },
  },
  stock_details_unapplied: true,
} as unknown as BatchRecordDto

const reportFor = () => () => undefined

describe('stock record details', () => {
  it('shows each saved detail with its source, the status it will be added with, and proposals', () => {
    render(
      <RecordDetail
        batch={batchWith()}
        record={stockRecord}
        save={vi.fn(async () => true)}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const saved = screen.getByRole('table', { name: /saved values and who set them/ })
    expect(within(saved).getByRole('row', { name: /Stock batch/ }).textContent).toContain('8231')
    expect(within(saved).getByRole('button', { name: /Source: Examine/i })).toBeTruthy()
    expect(within(saved).getByRole('row', { name: /Condition/ }).textContent).toContain('Damaged')
    expect(within(saved).getByRole('row', { name: /Status/ }).textContent).toContain('Damaged (55)')

    const proposals = screen.getByRole('region', { name: 'Proposed values' })
    const condition = within(proposals).getByRole('listitem', { name: 'Condition: Unopened' })
    expect(within(condition).getByText(/Factory sealed, unused/)).toBeTruthy()
    const surplus = within(proposals).getByRole('listitem', { name: 'Tag: surplus' })
    expect(within(surplus).getByRole('button', { name: /Source: Capture context/i })).toBeTruthy()
    expect(within(proposals).getByRole('listitem', { name: 'Tag: NOS' })).toBeTruthy()
  })

  it('confirms every proposed detail as one lot edit', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batchWith()}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Confirm all 3' }))
    expect(save).toHaveBeenCalledWith(stockRecord.confirm_all)
  })

  it('saves the operator’s details as a lot edit, normalising an NSN tag', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batchWith({
          defaults: { currency: { mode: 'set', value: 'AUD' } },
          lots: [{ lot_id: lotId, batch: { mode: 'set', value: '8231' } }],
        })}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    const batchField = within(editor).getByRole('textbox', { name: 'Stock batch' })
    expect((batchField as HTMLInputElement).value).toBe('8231')
    await userEvent.type(
      within(editor).getByRole('textbox', { name: 'Tags' }),
      'NSN 5961 00 123 4567, surplus',
    )
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Packaging' }), 'Tube')
    await userEvent.selectOptions(within(editor).getByRole('combobox', { name: 'Seal' }), 'sealed')
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Unit price' }), '0.35')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenCalledWith({
      kind: 'lot',
      id: lotId,
      stock: {
        tags: { mode: 'set', value: ['nsn:5961-00-123-4567', 'surplus'] },
        packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
        price: { mode: 'set', value: { amount: '0.35' } },
        // Each field names the value it was edited from, so one saved since is refused.
        base: { tags: INHERIT, packaging: INHERIT, price: INHERIT },
      },
    })
  })

  it('refuses a short NSN, a price finer than six decimals and one with no currency before sending', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batchWith()}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Tags' }), 'NSN 5961 00 123')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(within(editor).getByRole('alert').textContent).toMatch(/NSN.*13 digits/)

    await userEvent.clear(within(editor).getByRole('textbox', { name: 'Tags' }))
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Unit price' }), '0.1234567')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(within(editor).getByRole('alert').textContent).toMatch(/six decimal places/)

    await userEvent.clear(within(editor).getByRole('textbox', { name: 'Unit price' }))
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Unit price' }), '0.35')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(within(editor).getByRole('alert').textContent).toMatch(/currency/i)
    expect(save).not.toHaveBeenCalled()
  })

  it('says saved stock details are not applied by this deployment yet, only while that is so', () => {
    const { rerender } = render(
      <RecordDetail
        batch={batchWith()}
        record={stockRecord}
        save={vi.fn(async () => true)}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    expect(within(editor).getByText(/Not applied by this deployment yet/)).toBeTruthy()
    const { stock_details_unapplied: _unapplied, ...applied } = stockRecord
    rerender(
      <RecordDetail
        batch={batchWith()}
        record={applied as BatchRecordDto}
        save={vi.fn(async () => true)}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    expect(screen.queryByText(/Not applied by this deployment yet/)).toBeNull()
  })

  it('keeps a batch Confirmed on the same card while notes are being typed', async () => {
    const save = vi.fn(async () => true)
    const props = { record: stockRecord, save, disabled: false, reportFor }
    const { rerender } = render(<RecordDetail batch={batchWith()} {...props} />)
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Stock notes' }), 'Two tubes')
    // Examine's batch is Confirmed on this card, and the batch is read again with it.
    rerender(
      <RecordDetail
        batch={batchWith({
          defaults: {},
          lots: [{ lot_id: lotId, batch: { mode: 'set', value: '8231' } }],
        })}
        {...props}
      />,
    )
    expect(
      (within(editor).getByRole('textbox', { name: 'Stock batch' }) as HTMLInputElement).value,
    ).toBe('8231')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenCalledWith({
      kind: 'lot',
      id: lotId,
      stock: { notes: { mode: 'set', value: 'Two tubes' }, base: { notes: INHERIT } },
    })
  })

  it('after a refused save, loading current values keeps only the draft’s own changes', async () => {
    const save = vi.fn(async () => false)
    const props = { record: stockRecord, save, disabled: false, reportFor }
    const { rerender } = render(<RecordDetail batch={batchWith()} {...props} />)
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Packaging' }), 'Reel')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    // Another client saved a batch and a price meanwhile; the reload brings them in.
    rerender(
      <RecordDetail
        batch={batchWith({
          defaults: {},
          lots: [
            {
              lot_id: lotId,
              batch: { mode: 'set', value: '7701' },
              price: { mode: 'set', value: { amount: '1.5', currency: 'AUD' } },
            },
          ],
        })}
        {...props}
      />,
    )
    save.mockResolvedValue(true)
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'lot',
      id: lotId,
      stock: { packaging: { mode: 'set', value: { kind: 'Reel' } }, base: { packaging: INHERIT } },
    })
  })

  it('takes a price with trailing zeros as its value', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batchWith({ defaults: { currency: { mode: 'set', value: 'AUD' } }, lots: [] })}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Unit price' }), '1.50')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenCalledWith({
      kind: 'lot',
      id: lotId,
      stock: { price: { mode: 'set', value: { amount: '1.5' } }, base: { price: INHERIT } },
    })
  })

  it('refuses more than 32 tags before sending', async () => {
    const save = vi.fn(async () => true)
    render(
      <RecordDetail
        batch={batchWith()}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    const tags = Array.from({ length: 33 }, (_, index) => `t${index}`).join(',')
    await userEvent.click(within(editor).getByRole('textbox', { name: 'Tags' }))
    await userEvent.paste(tags)
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(within(editor).getByRole('alert').textContent).toMatch(/32 tags/)
    expect(save).not.toHaveBeenCalled()
  })

  it('shows a field saved since the operator began editing it, and never saves over it unseen', async () => {
    const save = vi.fn(async () => true)
    const report = vi.fn()
    const props = { record: stockRecord, save, disabled: false, reportFor: () => report }
    const { rerender } = render(<RecordDetail batch={batchWith()} {...props} />)
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Tags' }), 'spares')
    // NOS is Confirmed on this card, and the batch is read again with it.
    const confirmed = batchWith({
      defaults: {},
      lots: [{ lot_id: lotId, tags: { mode: 'set', value: ['NOS'] } }],
    })
    rerender(<RecordDetail batch={confirmed} {...props} />)
    const changed = within(editor).getByRole('group', {
      name: 'Tags changed since you started editing',
    })
    expect(changed.textContent).toMatch(/now NOS/)
    expect((within(editor).getByRole('textbox', { name: 'Tags' }) as HTMLInputElement).value).toBe(
      'spares',
    )
    expect(within(editor).getByRole('button', { name: 'Save stock details' })).toBeDisabled()

    await userEvent.click(within(changed).getByRole('button', { name: 'Keep mine' }))
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'lot',
      id: lotId,
      stock: {
        tags: { mode: 'set', value: ['spares'] },
        base: { tags: { mode: 'set', value: ['NOS'] } },
      },
    })
  })

  it('takes the value saved meanwhile in place of the operator’s edit', async () => {
    const save = vi.fn(async () => true)
    const report = vi.fn()
    const props = { record: stockRecord, save, disabled: false, reportFor: () => report }
    const { rerender } = render(<RecordDetail batch={batchWith()} {...props} />)
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Packaging' }), 'Reel')
    rerender(
      <RecordDetail
        batch={batchWith({
          defaults: {},
          lots: [
            { lot_id: lotId, packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } } },
          ],
        })}
        {...props}
      />,
    )
    const changed = within(editor).getByRole('group', {
      name: 'Packaging changed since you started editing',
    })
    expect(changed.textContent).toMatch(/now Tube, sealed/)
    await userEvent.click(within(changed).getByRole('button', { name: 'Take the new value' }))
    expect(
      (within(editor).getByRole('textbox', { name: 'Packaging' }) as HTMLInputElement).value,
    ).toBe('Tube')
    expect(within(editor).getByRole('button', { name: 'Save stock details' })).toBeDisabled()
    expect(report).toHaveBeenLastCalledWith(false)
  })

  it('names a condition saved meanwhile by its label', async () => {
    const props = { record: stockRecord, save: vi.fn(async () => true), disabled: false }
    const { rerender } = render(
      <RecordDetail batch={batchWith()} {...props} reportFor={() => vi.fn()} />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.selectOptions(within(editor).getByRole('combobox', { name: 'Condition' }), 'ok')
    rerender(
      <RecordDetail
        batch={batchWith({
          defaults: {},
          lots: [{ lot_id: lotId, condition: { mode: 'set', value: 'quarantined' } }],
        })}
        {...props}
        reportFor={() => vi.fn()}
      />,
    )
    const changed = within(editor).getByRole('group', {
      name: 'Condition changed since you started editing',
    })
    expect(changed.textContent).toMatch(/now Quarantined\./)
  })

  it('treats an edit the saved value caught up with as done', async () => {
    const report = vi.fn()
    const props = { record: stockRecord, save: vi.fn(async () => true), disabled: false }
    const { rerender } = render(
      <RecordDetail batch={batchWith()} {...props} reportFor={() => report} />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Stock batch' }), '8231')
    rerender(
      <RecordDetail
        batch={batchWith({
          defaults: {},
          lots: [{ lot_id: lotId, batch: { mode: 'set', value: '8231' } }],
        })}
        {...props}
        reportFor={() => report}
      />,
    )
    expect(within(editor).queryByRole('group', { name: /changed since/ })).toBeNull()
    expect(within(editor).getByRole('button', { name: 'Save stock details' })).toBeDisabled()
    expect(report).toHaveBeenLastCalledWith(false)
  })

  it('shows tags merged lots disagreed on as undecided, and saves the batch default once chosen', async () => {
    const save = vi.fn(async () => true)
    const merged = batchWith({
      defaults: { tags: { mode: 'set', value: ['spares'] } },
      lots: [{ lot_id: lotId, tags: { mode: 'unknown' } }],
    })
    render(
      <RecordDetail
        batch={merged}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    const tags = within(editor).getByRole('textbox', { name: 'Tags' }) as HTMLInputElement
    // Unknown adds no tags, so the default must not read as the lot's.
    expect(tags.placeholder).toBe('')
    const undecided = within(editor).getByRole('group', { name: 'Tags is undecided' })
    expect(undecided.textContent).toMatch(/merged lots disagreed/)

    await userEvent.click(
      within(undecided).getByRole('button', { name: 'Use the batch default: spares' }),
    )
    expect(tags.placeholder).toBe('From the batch: spares')
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'lot',
      id: lotId,
      stock: { tags: INHERIT, base: { tags: { mode: 'unknown' } } },
    })
  })

  it('treats emptying an undecided field as choosing the default, not as no edit', async () => {
    const save = vi.fn(async () => true)
    const merged = batchWith({
      defaults: { packaging: { mode: 'set', value: { kind: 'Reel' } } },
      lots: [{ lot_id: lotId, packaging: { mode: 'unknown' }, condition: { mode: 'unknown' } }],
    })
    render(
      <RecordDetail
        batch={merged}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    const packaging = within(editor).getByRole('textbox', { name: 'Packaging' })
    expect(within(editor).getByRole('group', { name: 'Condition is undecided' })).toBeTruthy()
    await userEvent.type(packaging, 'Tube')
    await userEvent.clear(packaging)
    expect(within(editor).queryByRole('group', { name: 'Packaging is undecided' })).toBeNull()
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    expect(save).toHaveBeenLastCalledWith({
      kind: 'lot',
      id: lotId,
      stock: { packaging: INHERIT, base: { packaging: { mode: 'unknown' } } },
    })
  })

  it('holds an undecided field’s choice while a save is in flight', async () => {
    let finish!: (saved: boolean) => void
    const save = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)))
    const merged = batchWith({
      defaults: { tags: { mode: 'set', value: ['spares'] } },
      lots: [{ lot_id: lotId, tags: { mode: 'unknown' }, batch: { mode: 'unknown' } }],
    })
    render(
      <RecordDetail
        batch={merged}
        record={stockRecord}
        save={save}
        disabled={false}
        reportFor={reportFor}
      />,
    )
    const editor = screen.getByRole('group', { name: 'Stock details' })
    const tags = within(editor).getByRole('group', { name: 'Tags is undecided' })
    await userEvent.click(
      within(tags).getByRole('button', { name: 'Use the batch default: spares' }),
    )
    await userEvent.click(within(editor).getByRole('button', { name: 'Save stock details' }))
    const batchNote = within(editor).getByRole('group', { name: 'Stock batch is undecided' })
    expect(within(batchNote).getByRole('button', { name: 'Leave it unset' })).toBeDisabled()
    await act(async () => finish(true))
  })
})
