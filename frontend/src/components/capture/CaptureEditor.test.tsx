import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto } from '@invimport/contracts'
import type { Snapshot } from '#/capture/types'
import {
  category as inventoryCategory,
  categoryCatalogue,
} from '#/components/capture/fixtures/category-catalogue'
import { deferred } from '#/test/deferred'
import { a, batch, partId } from '#/test/operator-review'
import { picker, pickOption } from '#/test/picker'
import { partA, readBatch } from '#/test/records-stage'
import {
  observationOf,
  place,
  renderGaining,
  stockedPart,
  supplier,
  withRemapped,
} from '#/test/inventree-picks'
import { fixtureScope, render } from '#/test/render'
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

test('a lot is saved with its changes, and nothing else named', async () => {
  const { edit, onDirty } = show(a)
  await userEvent.clear(field('Lot label'))
  await userEvent.type(field('Lot label'), 'Packet A1')
  expect(onDirty).toHaveBeenLastCalledWith(true)
  await pickOption(userEvent.setup(), 'Shared Part proposal', 'Not linked yet')
  await userEvent.click(save())
  expect(edit.mock.calls[0][0]).toEqual({
    kind: 'lot',
    id: a,
    label: 'Packet A1',
    part_subject_id: null,
  })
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

test('looking up a record ID is not a change to save', async () => {
  const { onDirty } = show(a)
  await userEvent.type(field('Location record ID'), '43')
  expect(save()).toBeDisabled()
  expect(onDirty).not.toHaveBeenCalledWith(true)
})

test('a Part is edited by its own fields, not a lot’s', async () => {
  const { onDirty } = show(part.id)
  expect(field('Part label')).toHaveValue(part.label)
  expect(fields(['Quantity mode', 'Human observation / note'])).toEqual([])
  expect(screen.getByRole('combobox', { name: 'Existing Part selection' })).toBeVisible()
  // It reuses a Part already, so choosing that again changes nothing.
  await userEvent.click(screen.getByRole('button', { name: 'Reuse a Part' }))
  expect(onDirty).not.toHaveBeenCalledWith(true)
  expect(screen.queryByRole('textbox', { name: 'New Part name' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Create a Part' }))
  expect(onDirty).toHaveBeenLastCalledWith(true)
  expect(field('New Part name')).toBeVisible()
})

test('a new lot can be saved at once, with a note', async () => {
  const { edit } = show('add_lot')
  expect(save()).toBeEnabled()
  await userEvent.type(field('Lot label'), 'Loose bag')
  await userEvent.type(field('Human observation / note'), 'About 200')
  await userEvent.click(save())
  expect(edit.mock.calls[0][0]).toEqual({
    kind: 'add_lot',
    label: 'Loose bag',
    note: 'About 200',
    part_subject_id: null,
  })
})

test('a new Part asks only for its label', async () => {
  const { edit } = show('add_part')
  expect(screen.queryByRole('combobox')).toBeNull()
  await userEvent.type(field('Part label'), 'Diode')
  await userEvent.click(save())
  expect(edit.mock.calls[0][0]).toEqual({ kind: 'add_part', label: 'Diode' })
})

test('with nothing changed there is nothing to save or discard', () => {
  show(a)
  expect(save()).toBeDisabled()
  expect(screen.getByText(/^Saved values are unchanged\./)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Discard unsaved input' })).toBeNull()
})

test('a frozen batch can be read but not changed', () => {
  show(a, { frozen: true })
  expect(field('Lot label')).toBeDisabled()
  expect(picker('Shared Part proposal')).toBeDisabled()
  expect(save()).toBeDisabled()
  expect(screen.queryByText(/^Saved values are unchanged\./)).toBeNull()
})

test('while a save is sent, nothing can be changed or discarded', async () => {
  const saving = deferred<boolean>()
  show(a, { edit: () => saving.promise })
  await userEvent.type(field('Lot label'), '1')
  await userEvent.click(save())
  expect(field('Lot label')).toBeDisabled()
  expect(picker('Shared Part proposal')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Discard unsaved input' })).toBeDisabled()
  saving.resolve(true)
  await vi.waitFor(() => expect(field('Lot label')).toBeEnabled())
})

test('a chosen category is unsaved, and Save waits, until it is read', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const category = {
    observation_id: 'e0000000-0000-4000-8000-0000000000c1',
    target_context_id: fixtureScope.targetContextId,
    model: 'category' as const,
    pk: '81',
  }
  const spec = {
    name: 'Resistor',
    category,
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  const proposed = {
    ...batch,
    parts: [{ ...part, choice: { mode: 'create' as const, spec } }],
  } as Snapshot
  const onDirty = vi.fn()
  render(
    <CaptureEditor
      batch={proposed}
      selected={part.id}
      frozen={false}
      onDirty={onDirty}
      edit={vi.fn()}
    />,
    {
      clients: {
        catalogue: categoryCatalogue([inventoryCategory('34', 'Modules/Memory')], proposed),
      },
      commands: { observe: () => slow.promise },
    },
  )
  fireEvent.change(field('New Part name'), { target: { value: 'Resistor 1k' } })
  expect(save()).toBeEnabled()
  await pickOption(userEvent.setup(), 'Existing category', /^Memory/)
  expect(save()).toBeDisabled()
  // The name put back leaves only the choice being read.
  fireEvent.change(field('New Part name'), { target: { value: 'Resistor' } })
  expect(onDirty).toHaveBeenLastCalledWith(true)
  slow.resolve(null)
  await vi.waitFor(() => expect(onDirty).toHaveBeenLastCalledWith(false))
})

test.each([
  ['Location selection', 'Shelf 2 (#51)', place('51', 'Shelf 2'), 'location', 'location', a],
  ['Supplier selection', 'Mouser (#700)', supplier('700', 'Mouser'), 'company', 'context', a],
  ['Existing Part selection', 'Relay (#77)', stockedPart('77', 'Relay'), 'part', 'choice', partId],
  [
    "Location for this Part's lots",
    'Bin (#52)',
    place('52', 'Bin'),
    'location',
    'location',
    partId,
  ],
] as const)('a form waits for its %s to be read, then saves it alone', async (...given) => {
  const [name, option, record, model, sent, subject] = given
  const edit = vi.fn<Props['edit']>(async () => true)
  const onDirty = vi.fn()
  const reading = deferred<CaptureObservationDto>()
  const { user } = renderGaining(
    (shown) => (
      <CaptureEditor
        batch={shown}
        selected={subject}
        frozen={false}
        onDirty={onDirty}
        edit={edit}
      />
    ),
    { batch: batch as Snapshot, inventree: [record], read: () => reading.promise },
  )
  await pickOption(user, name, option)
  expect(onDirty).toHaveBeenLastCalledWith(true)
  expect(save()).toBeDisabled()

  const observation = observationOf(record, batch as Snapshot)
  await act(async () => reading.resolve(observation))
  await user.click(save())
  const { id: observation_id, target_context_id, pk } = observation
  const chosen = { mode: 'set', value: { observation_id, target_context_id, model, pk } }
  expect(edit.mock.calls.map(([change]) => change)).toEqual([
    {
      kind: subject === a ? 'lot' : 'part',
      id: subject,
      [sent]: sent === 'context' ? expect.objectContaining({ supplier: chosen }) : chosen,
    },
  ])
})

test('a save planned again on a newer batch is not sent with a mapping that changed meanwhile', async () => {
  const shown = { ...readBatch } as Snapshot
  const latest = withRemapped(readBatch, '301', '299') as Snapshot
  let planned: unknown
  // The server refused it because the batch moved on, so the page plans it again (`commit`, Batch).
  const edit = vi.fn<Props['edit']>(async (_change, _revision, _basis, replan) => {
    planned = replan!(latest)
    return false
  })
  show(partA, { batch: shown, edit })
  await userEvent.type(field('New Part name'), ' 5%')
  await userEvent.click(save())
  expect(edit.mock.calls[0][0]).toMatchObject({ choice: { spec: { parameters: [{}] } } })
  expect(planned).toEqual({
    problem:
      'A parameter’s mapping isn’t for its category and template now. Choose another before saving.',
  })
  expect(field('New Part name')).toHaveValue('Carbon film resistor 5%')
})
