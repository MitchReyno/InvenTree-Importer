import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { a, batch as fixture } from '#/test/operator-review'
import { render } from '#/test/render'
import type { Save } from './draft'
import { StockDetailsEditor } from './StockDetailsEditor'

const INHERIT = { mode: 'inherit' }

const set = (value: unknown) => ({ mode: 'set', value })

type Stock = NonNullable<CaptureSnapshotDto['stock']>

/** The batch with this much of Packet A's stock details saved. */
function withStock(lot: object = {}, defaults: object = {}): CaptureSnapshotDto {
  return { ...fixture, stock: { defaults, lots: [{ lot_id: a, ...lot }] } as unknown as Stock }
}

function show(
  batch: CaptureSnapshotDto = withStock(),
  { disabled = false, unapplied = false } = {},
) {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const editor = (next: CaptureSnapshotDto) => (
    <StockDetailsEditor
      batch={next}
      lotId={a}
      save={save}
      disabled={disabled}
      unapplied={unapplied}
      report={report}
    />
  )

  const view = render(editor(batch))

  return { save, report, update: (next: CaptureSnapshotDto) => view.rerender(editor(next)) }
}

const field = (name: string) => screen.getByLabelText(name)

const saveButton = () => screen.getByRole('button', { name: 'Save stock details' })

test('only the fields changed are sent, each over the value it was edited from', async () => {
  const { save, report } = show(withStock({ batch: set('8231') }))
  expect(field('Stock batch')).toHaveValue('8231')
  expect(saveButton()).toBeDisabled()
  await userEvent.type(field('Packaging'), 'Tube')
  expect(report).toHaveBeenLastCalledWith(true)
  await userEvent.click(saveButton())
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'lot',
        id: a,
        stock: { packaging: set({ kind: 'Tube' }), base: { packaging: INHERIT } },
      },
    ],
  ])
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a detail left to the batch says what it takes from it', () => {
  show(withStock({}, { batch: set('2231'), currency: set('AUD') }))
  expect(field('Stock batch')).toHaveAttribute('placeholder', 'From the batch: 2231')
  expect(field('Price currency')).toHaveAttribute('placeholder', 'From the batch: AUD')
  expect(field('Packaging')).not.toHaveAttribute('placeholder')
})

test('one left undecided takes no default until it is chosen', async () => {
  const { save } = show(withStock({ batch: { mode: 'unknown' } }, { batch: set('2231') }))
  expect(field('Stock batch')).not.toHaveAttribute('placeholder')
  await userEvent.click(screen.getByRole('button', { name: /2231/ }))
  await userEvent.click(saveButton())
  expect(save.mock.calls[0][0]).toMatchObject({
    stock: { batch: INHERIT, base: { batch: { mode: 'unknown' } } },
  })
})

test('a detail saved elsewhere meanwhile holds the save until it is kept or taken', async () => {
  const { update, save } = show(withStock({ packaging: set({ kind: 'Tube' }) }))
  await userEvent.type(field('Packaging'), 's')
  update(withStock({ packaging: set({ kind: 'Reel' }) }))
  const changed = screen.getByRole('group', { name: /^Packaging changed/ })
  expect(changed).toHaveTextContent('Reel')
  expect(saveButton()).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
  await userEvent.click(saveButton())
  expect(save.mock.calls[0][0]).toMatchObject({
    stock: { packaging: set({ kind: 'Tubes' }), base: { packaging: set({ kind: 'Reel' }) } },
  })
})

test('a value the server would refuse is refused before it is sent', async () => {
  const { save } = show()
  await userEvent.type(field('Unit price'), '0.35')
  await userEvent.click(saveButton())
  expect(save).not.toHaveBeenCalled()
  const problem = screen.getByRole('alert')
  expect(problem).toHaveTextContent(/currency/i)
  // Editing again settles it.
  await userEvent.type(field('Price currency'), 'AUD')
  expect(screen.queryByRole('alert')).toBeNull()
})

test.each([true, false])('a deployment that can’t apply these yet says so: %s', (unapplied) => {
  show(withStock(), { unapplied })
  expect(screen.queryByText(/^Not applied by this deployment yet\./) !== null).toBe(unapplied)
})

test('it closes with the record', () => {
  show(withStock(), { disabled: true })
  for (const name of ['Stock batch', 'Tags', 'Packaging', 'Seal', 'Condition', 'Unit price']) {
    expect(field(name)).toBeDisabled()
  }
})
