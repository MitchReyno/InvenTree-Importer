import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { Snapshot } from '#/capture/types'
import { deferred } from '#/test/deferred'
import { a, batch } from '#/test/operator-review'
import { picker, pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { CaptureEditor } from './CaptureEditor'

type Props = Parameters<typeof CaptureEditor>[0]

const [part] = batch.parts

function show(selected: string, props: Partial<Props> = {}) {
  const edit = vi.fn<Props['edit']>(async () => true)
  const onDirty = vi.fn()
  render(
    <CaptureEditor
      batch={batch as Snapshot}
      selected={selected}
      frozen={false}
      dirty
      onDirty={onDirty}
      edit={edit}
      {...props}
    />,
  )

  return { edit, onDirty }
}

const save = () => screen.getByRole('button', { name: 'Save human changes' })

const field = (name: string | RegExp) => screen.getByRole('textbox', { name })

const fields = (names: string[]) => names.filter((name) => screen.queryByLabelText(name) !== null)

test('a lot is saved with its changes, and what was left alone isn’t named', async () => {
  const { edit, onDirty } = show(a)
  await userEvent.clear(field('Lot label'))
  await userEvent.type(field('Lot label'), 'Packet A1')
  expect(onDirty).toHaveBeenCalledWith(true)
  await pickOption(userEvent.setup(), 'Shared Part proposal', 'Not linked yet')
  await userEvent.click(save())
  expect(edit.mock.calls).toEqual([
    [
      {
        kind: 'lot',
        id: a,
        label: 'Packet A1',
        part_subject_id: null,
      },
      undefined,
      undefined,
      expect.any(Function),
    ],
  ])
})

test('an agent’s estimate is accepted by entering it as it is', async () => {
  const estimated = {
    ...batch,
    lots: batch.lots.map((lot) =>
      lot.id === a
        ? { ...lot, quantity: { mode: 'unset' as const }, estimated_quantity: '50' }
        : lot,
    ),
  }
  const { edit } = show(a, { batch: estimated as Snapshot })
  await userEvent.selectOptions(screen.getByLabelText('Quantity mode'), 'set')
  await userEvent.type(field(/^Exact quantity/), '50')
  await userEvent.click(save())
  expect(edit.mock.calls[0][0]).toEqual({
    kind: 'lot',
    id: a,
    quantity: { mode: 'set', value: '50' },
  })
})

test('a value put back as it was leaves nothing to save', async () => {
  const { onDirty } = show(a)
  await userEvent.type(field('Lot label'), '1')
  expect(onDirty).toHaveBeenLastCalledWith(true)
  await userEvent.type(field('Lot label'), '{Backspace}')
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

test('a Part is edited by its own fields, not a lot’s', async () => {
  const { onDirty } = show(part.id)
  expect(field('Part label')).toHaveValue(part.label)
  expect(fields(['Quantity mode', 'Human observation / note'])).toEqual([])
  expect(screen.getByRole('combobox', { name: 'Existing Part selection' })).toBeVisible()
  // It reuses a Part already, so choosing that again changes nothing.
  await userEvent.click(screen.getByRole('button', { name: 'Reuse a Part' }))
  expect(onDirty).not.toHaveBeenCalled()
  expect(screen.queryByRole('textbox', { name: 'New Part name' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Create a Part' }))
  expect(onDirty.mock.calls).toEqual([[true]])
  expect(field('New Part name')).toBeVisible()
})

test('a new lot can be saved at once, with a note', async () => {
  const { edit } = show('add_lot', { dirty: false })
  expect(save()).toBeEnabled()
  await userEvent.type(field('Lot label'), 'Loose bag')
  await userEvent.type(field('Human observation / note'), 'About 200')
  await userEvent.click(save())
  expect(edit.mock.calls).toEqual([
    [
      { kind: 'add_lot', label: 'Loose bag', note: 'About 200', part_subject_id: null },
      undefined,
      undefined,
      expect.any(Function),
    ],
  ])
})

test('a new Part asks only for its label', async () => {
  const { edit } = show('add_part', { dirty: false })
  expect(screen.queryByRole('combobox')).toBeNull()
  await userEvent.type(field('Part label'), 'Diode')
  await userEvent.click(save())
  expect(edit.mock.calls).toEqual([
    [{ kind: 'add_part', label: 'Diode' }, undefined, undefined, expect.any(Function)],
  ])
})

test('with nothing changed there is nothing to save or discard', () => {
  show(a, { dirty: false })
  expect(save()).toBeDisabled()
  expect(screen.getByText(/^Saved values are unchanged\./)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Discard unsaved input' })).toBeNull()
})

test('a frozen batch can be read but not changed', () => {
  show(a, { frozen: true, dirty: false })
  expect(field('Lot label')).toBeDisabled()
  expect(picker('Shared Part proposal')).toBeDisabled()
  expect(save()).toBeDisabled()
  expect(screen.queryByText(/^Saved values are unchanged\./)).toBeNull()
})

test('while a save is sent, nothing can be changed or discarded', async () => {
  const saving = deferred<boolean>()
  show(a, { edit: () => saving.promise })
  await userEvent.click(save())
  expect(field('Lot label')).toBeDisabled()
  expect(picker('Shared Part proposal')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Discard unsaved input' })).toBeDisabled()
  saving.resolve(true)
  await vi.waitFor(() => expect(field('Lot label')).toBeEnabled())
})
