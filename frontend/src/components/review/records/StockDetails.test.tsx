import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'

const context = '0b6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`

const lotId = id(101)

function batchWith(stock?: object) {
  return {
    id: id(1),
    title: 'Bench drawer',
    revision: '9',
    archived: false,
    target_context_id: context,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    lots: [
      {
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
    { name: 'condition', value: 'unopened', origin: { kind: 'operator' } },
    { name: 'status', value: 'Attention needed (50)', origin: { kind: 'operator' } },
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
        stock: { packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } } },
      },
    },
    {
      field: 'condition',
      label: 'Condition',
      value: 'unopened',
      original: 'Factory sealed, unused',
      step: 'examine',
      proposal_id: id(740),
      state: 'proposed',
      confirm: { kind: 'lot', id: lotId, stock: { condition: { mode: 'set', value: 'unopened' } } },
    },
    {
      field: 'stock_tags',
      label: 'Tag',
      value: 'surplus',
      step: 'context',
      state: 'proposed',
      confirm: { kind: 'lot', id: lotId, stock: { tags: { mode: 'set', value: ['surplus'] } } },
    },
    {
      field: 'stock_tags',
      label: 'Tag',
      value: 'NOS',
      step: 'examine',
      proposal_id: id(740),
      state: 'proposed',
      confirm: { kind: 'lot', id: lotId, stock: { tags: { mode: 'set', value: ['NOS'] } } },
    },
  ],
  confirm_all: {
    kind: 'lot',
    id: lotId,
    stock: {
      packaging: { mode: 'set', value: { kind: 'Tube', seal: 'sealed' } },
      tags: { mode: 'set', value: ['surplus', 'NOS'] },
    },
  },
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
    expect(within(saved).getByRole('row', { name: /Status/ }).textContent).toContain(
      'Attention needed (50)',
    )

    const proposals = screen.getByRole('region', { name: 'Proposed values' })
    const condition = within(proposals).getByRole('listitem', { name: 'Condition: unopened' })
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
    await userEvent.click(screen.getByRole('button', { name: 'Confirm all 4' }))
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
})
