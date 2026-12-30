import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { validate, type LotBoughtAsDto } from '@invimport/contracts'
import { describe, expect, test, vi } from 'vitest'
import { LOT_1, partBatch } from '#/test/existing-part'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { BoughtAs } from './BoughtAs'

const basis = { part: { pk: '144' }, supplier: { pk: '72' }, numbers: ['X-1'] }

type Read = Extract<LotBoughtAsDto, { state: 'read' }>

/** A Part Mouser sells as cut tape and as a reel, for a lot that is neither by its number. */
function shown(fields: Partial<Read> = {}) {
  const value: LotBoughtAsDto = {
    state: 'read',
    supplier_name: 'Mouser',
    basis,
    options: [
      {
        choice: { pk: '1' },
        number: 'M-CT',
        pack_size: '1',
        placeholder: false,
        from_other_lot: false,
      },
      {
        choice: { pk: '2' },
        number: 'M-ND',
        pack_size: '2500',
        placeholder: false,
        from_other_lot: false,
      },
    ],
    purchaseable: true,
    outcome: 'unclear',
    found: null,
    chosen: null,
    ...fields,
  }
  validate('LotBoughtAs', value)
  return value
}

function view(read: () => Promise<LotBoughtAsDto>) {
  const at = (revision: string) => (
    <BoughtAs
      batch={{ ...partBatch, revision }}
      lotId={LOT_1}
      readBoughtAs={read}
      save={vi.fn()}
      disabled={false}
      report={vi.fn()}
    />
  )

  const { container, rerender } = render(at('1'))
  return { container, revise: () => rerender(at('2')) }
}

describe('BoughtAs', () => {
  test('a lot on no order shows nothing, and one with nothing to say only how it goes on', async () => {
    const none = view(async () => ({ state: 'not_ordered' }))
    await waitFor(() => expect(none.container).toBeEmptyDOMElement())
    const made = {
      choice: { pk: '3' },
      number: 'NO-SKU-1A2B3C4D',
      pack_size: '1',
      placeholder: true,
      from_other_lot: false,
    }
    view(async () => shown({ options: [made], outcome: 'found', found: made.choice }))
    expect(
      await screen.findByText(
        'It goes on the order as “NO-SKU-1A2B3C4D (Placeholder)” from Mouser.',
      ),
    ).toBeVisible()
    expect(screen.getByText(/the supplier gave no number/)).toBeVisible()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  test('supplier parts InvenTree can’t show can be read again', async () => {
    const answers: LotBoughtAsDto[] = [{ state: 'unavailable' }, shown()]
    view(async () => answers.shift()!)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /wasn’t read, so it can’t be chosen yet/,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Read again' }))
    expect(await screen.findByText(/^This lot’s part number/)).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('an unsaved choice outlasts a read InvenTree fails, and waits for the next', async () => {
    const answers: LotBoughtAsDto[] = [shown(), { state: 'unavailable' }, shown()]
    const { revise } = view(async () => answers.shift()!)
    await screen.findByText(/^This lot’s part number/)
    await pickOption(userEvent.setup(), 'This lot was bought as', /M-ND/)
    revise()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /wasn’t read, so it can’t be chosen yet/,
    )
    const save = screen.getByRole('button', { name: 'Save what it was bought as' })
    expect(save).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Read again' }))
    await waitFor(() => expect(save).toBeEnabled())
  })
})
