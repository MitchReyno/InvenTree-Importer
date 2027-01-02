import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { validate, type LotBoughtAsDto } from '@invimport/contracts'
import { describe, expect, test, vi } from 'vitest'
import { LOT_1, partBatch } from '#/test/existing-part'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { BoughtAs } from './BoughtAs'
import type { Save } from './draft'

const basis = { part: { pk: '144' }, supplier: { pk: '72' }, numbers: ['X-1'] }

/** A lot with no number of its own goes on as the only supplier part there is. */
const unnumbered = { ...basis, numbers: [] }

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
    outcome: 'unclear',
    found: null,
    chosen: null,
    ...fields,
  }
  validate('LotBoughtAs', value)
  return value
}

function view(read: () => Promise<LotBoughtAsDto>, save = vi.fn<Save>()) {
  const report = vi.fn()
  const title = { current: document.createElement('h2') }
  const focused = vi.spyOn(title.current, 'focus')

  const at = (revision: string, { ordered = true, dropped = false } = {}) => (
    <BoughtAs
      batch={{ ...partBatch, revision }}
      lotId={LOT_1}
      // The server reads no lot the batch doesn’t have, so the page doesn’t ask for one.
      readBoughtAs={dropped ? undefined : read}
      save={save}
      disabled={false}
      report={report}
      ordered={ordered}
      dropped={dropped}
      recordTitle={title}
    />
  )

  const { container, rerender } = render(at('1'))
  return {
    container,
    report,
    focused,
    revise: (now?: Parameters<typeof at>[1], revision = '2') => rerender(at(revision, now)),
  }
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
    view(async () =>
      shown({ options: [made], outcome: 'found', basis: unnumbered, found: made.choice }),
    )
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

  const choose = async () => {
    await screen.findByText(/^This lot’s part number/)
    await pickOption(userEvent.setup(), 'This lot was bought as', /M-ND/)
  }

  const gone = /^.?What this lot was bought as can’t be chosen now\./

  test.each<[string, LotBoughtAsDto]>([
    ['goes on no order', { state: 'not_ordered' }],
    [
      'has one answer',
      shown({
        options: shown().options.slice(0, 1),
        outcome: 'found',
        basis: unnumbered,
        found: { pk: '1' },
      }),
    ],
  ])('an unsaved choice stays for a lot that now %s, until discarded', async (_now, then) => {
    const answers: LotBoughtAsDto[] = [shown(), then]
    const { revise, report, focused } = view(async () => answers.shift()!)
    await choose()
    revise()
    expect(await screen.findByRole('alert')).toHaveTextContent(gone)
    expect(screen.getByText(/M-ND/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save what it was bought as' })).toBeDisabled()
    expect(report).toHaveBeenLastCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: 'Discard this change' }))
    expect(screen.queryByText(/M-ND/)).toBeNull()
    expect(report).toHaveBeenLastCalledWith(false)
    expect(focused).toHaveBeenCalled()
  })

  test('a choice that was cleared, but whose answer was lost, is not unsaved once it is read', async () => {
    const [one] = shown().options
    const found = {
      options: [one!],
      outcome: 'found' as const,
      basis: unnumbered,
      found: one!.choice,
    }
    const answers = [shown({ ...found, chosen: one!.choice }), shown(found)]
    const save = vi.fn<Save>(async () => null)
    const { revise, report } = view(async () => answers.shift()!, save)
    const user = userEvent.setup()
    await screen.findByText(/^It goes on the order as/)
    await pickOption(user, 'This lot was bought as', 'Not chosen')
    await user.click(screen.getByRole('button', { name: 'Save what it was bought as' }))
    expect(save).toHaveBeenCalledOnce()
    expect(report).toHaveBeenLastCalledWith(true)
    revise()
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    expect(screen.queryByText(gone)).toBeNull()
    expect(report).toHaveBeenLastCalledWith(false)
  })

  test('the title takes the focus from a picker that goes while the rest stays', async () => {
    const one = shown({
      options: shown().options.slice(0, 1),
      outcome: 'found',
      basis: unnumbered,
      found: { pk: '1' },
    })
    const answers = [shown(), one]
    const { revise, focused } = view(async () => answers.shift()!)
    ;(await screen.findByRole('combobox', { name: 'This lot was bought as' })).focus()
    revise()
    expect(await screen.findByText(/^It goes on the order as/)).toBeVisible()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(focused).toHaveBeenCalled()
  })

  test('a choice kept for a lot on no order stays kept when the next read fails', async () => {
    const answers: LotBoughtAsDto[] = [shown(), { state: 'not_ordered' }, { state: 'unavailable' }]
    const { revise } = view(async () => answers.shift()!)
    await choose()
    revise()
    expect(await screen.findByText(gone)).toBeVisible()
    revise(undefined, '3')
    expect(await screen.findByRole('button', { name: 'Read again' })).toBeVisible()
    expect(screen.getByText(/M-ND/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Discard this change' })).toBeVisible()
  })

  test('a choice kept for a lot off the order waits for a new read once it is back', async () => {
    const answers: LotBoughtAsDto[] = [shown(), { state: 'unavailable' }, shown()]
    const { revise } = view(async () => answers.shift()!)
    await choose()
    revise({ ordered: false })
    revise(undefined, '3')
    expect(screen.getByText(gone)).toBeVisible()
    await userEvent.click(await screen.findByRole('button', { name: 'Read again' }))
    await waitFor(() => expect(screen.queryByText(gone)).toBeNull())
    expect(screen.getByRole('button', { name: 'Save what it was bought as' })).toBeEnabled()
  })

  test('an unsaved choice InvenTree no longer offers is still named, and can’t be saved', async () => {
    const others = shown({
      options: ['P-CT', 'P-ND'].map((number, index) => ({
        ...shown().options[0]!,
        choice: { pk: String(8 + index) },
        number,
      })),
    })
    const answers = [shown(), others]
    const { revise } = view(async () => answers.shift()!)
    await choose()
    revise()
    expect(await screen.findByText(/M-ND.*\(not offered now\)/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save what it was bought as' })).toBeDisabled()
    await pickOption(userEvent.setup(), 'This lot was bought as', /P-ND/)
    expect(screen.queryByText(/not offered now/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save what it was bought as' })).toBeEnabled()
  })

  test('a lot taken off the order is read no more, and keeps an unsaved choice', async () => {
    const read = vi.fn(async () => shown())
    const { revise } = view(read)
    await choose()
    revise({ ordered: false })
    expect(screen.getByRole('alert')).toHaveTextContent(gone)
    expect(screen.getByText(/M-ND/)).toBeVisible()
    expect(screen.queryByText(/^This lot’s part number/)).toBeNull()
    expect(read).toHaveBeenCalledOnce()
  })

  test('a lot whose record is gone keeps the choice under its record’s own notice', async () => {
    const { revise } = view(async () => shown())
    await choose()
    revise({ dropped: true })
    expect(screen.getByText(/M-ND/)).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('a lot taken off the order with nothing chosen shows nothing', async () => {
    const { container, revise } = view(async () => shown())
    await screen.findByText(/^This lot’s part number/)
    revise({ ordered: false })
    expect(container).toBeEmptyDOMElement()
  })
})
