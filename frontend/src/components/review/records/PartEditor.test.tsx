import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  BatchRecordDto,
  CaptureObservationDto,
  CapturePartSpecDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { specOf } from '#/records/model'
import { partName, partTags } from '#/edits/part-text'
import { deferred } from '#/test/deferred'
import { drawLive } from '#/test/live-batch'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { batch, chooses, partA, readBatch, ref } from '#/test/records-stage'
import { category } from '#/components/capture/fixtures/category-catalogue'
import {
  mappingObservation,
  observationOf,
  readId,
  renderGaining,
  unanswered,
  withRemapped,
} from '#/test/inventree-picks'
import { render } from '#/test/render'
import type { Save } from './draft'
import { PartEditor } from './PartEditor'

/** Nothing outside the form takes its focus here. */
const NO_TITLE = { current: null }

type Parameter = CapturePartSpecDto['parameters'][number]

const savedSpec = (batch.parts[0].choice as { spec: CapturePartSpecDto }).spec
const [composition] = savedSpec.parameters
const film: Parameter = {
  template: ref(904, 'parameter_template'),
  category_mapping: ref(906, 'category_parameter'),
  value: 'Film',
}

type Shown = {
  dirty?: boolean
  disabled?: boolean
  record?: Partial<Pick<BatchRecordDto, 'reuse' | 'category_reason' | 'fields'>>
}

/** Part A's editor over its saved values, some of them changed. */
function show(changes: Partial<CapturePartSpecDto> = {}, shown: Shown = {}) {
  const save = vi.fn<Save>(async () => true)
  const reports: Record<string, boolean> = {}
  const reporters: Record<string, (dirty: boolean) => void> = {}

  const reportFor = (source: string) =>
    (reporters[source] ??= (dirty) => {
      reports[source] = dirty
    })

  const editor = (next: Partial<CapturePartSpecDto>) => {
    const spec = { ...savedSpec, ...next }
    const holding = {
      ...batch,
      parts: batch.parts.map((part) =>
        part.id === partA ? { ...part, choice: { mode: 'create', spec } } : part,
      ),
    } as CaptureSnapshotDto

    return (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={holding}
        partId={partA}
        spec={spec}
        save={save}
        disabled={shown.disabled ?? false}
        reportFor={reportFor}
        dirty={shown.dirty}
        record={shown.record}
      />
    )
  }

  const view = render(editor(changes))

  return {
    save,
    reports,
    savedElsewhere: (next: Partial<CapturePartSpecDto>) => view.rerender(editor(next)),
  }
}

const noReport = () => {}

const button = (name: string) => screen.getByRole('button', { name })

const press = (name: string) => userEvent.click(button(name))

const box = (name: string) => screen.getByRole('textbox', { name })

const change = (operation: object) => ({
  kind: 'record',
  target: { kind: 'part', part_subject_id: partA },
  operation,
})

async function retype(name: string, value: string) {
  await userEvent.clear(box(name))
  if (value) {
    await userEvent.type(box(name), value)
  }
}

/** Part A's editor on a page whose saves and other clients change the batch. */
function live() {
  const reports = vi.fn()
  const page = drawLive((batch) => (
    <PartEditor
      dropped={false}
      recordTitle={NO_TITLE}
      batch={batch}
      partId={partA}
      spec={specOf(batch, partA)!}
      save={vi.fn<Save>()}
      disabled={false}
      reportFor={() => reports}
    />
  ))

  return { ...page, reports }
}

test('a name is saved trimmed over the one it replaces, and never empty', async () => {
  const { changes, reports } = live()
  expect(button('Save name')).toBeDisabled()
  await retype('Name', '')
  expect(button('Save name')).toBeDisabled()
  await retype('Name', ' Metal film resistor ')
  expect(reports.mock.lastCall![0]).toBe(true)
  await press('Save name')
  expect(changes()).toEqual([
    change({ op: 'set_name', value: 'Metal film resistor', base: 'Carbon film resistor' }),
  ])
  await waitFor(() => expect(reports.mock.lastCall![0]).toBe(false))
  expect(box('Name')).toHaveValue('Metal film resistor')
})

test('a name saved elsewhere must be kept or taken first', async () => {
  const { changes, savedElsewhere } = live()
  await retype('Name', 'Mine')
  savedElsewhere(partName(partA), 'Theirs')
  expect(
    screen.getByRole('group', { name: 'Name changed since you started editing' }),
  ).toHaveTextContent('now Theirs.')
  expect(button('Save name')).toBeDisabled()
  await press('Keep mine')
  await press('Save name')
  expect(changes()).toEqual([change({ op: 'set_name', value: 'Mine', base: 'Theirs' })])
})

test('tags are saved once each, without blanks, and may all be removed', async () => {
  const { changes } = live()
  expect(box('Tags')).toHaveValue('SMD')
  await retype('Tags', ' SMD, , axial,SMD ')
  await press('Save tags')
  await retype('Tags', '')
  await press('Save tags')
  expect(changes()).toEqual([
    change({ op: 'set_tags', tags: ['SMD', 'axial'], base: ['SMD'] }),
    change({ op: 'set_tags', tags: [], base: ['SMD', 'axial'] }),
  ])
})

test('tags emptied elsewhere say so', async () => {
  const { savedElsewhere } = live()
  await retype('Tags', 'axial')
  savedElsewhere(partTags(partA), [])
  expect(
    screen.getByRole('group', { name: 'Tags changed since you started editing' }),
  ).toHaveTextContent('now empty.')
})

const MOVE = 'Move to category'

const mapping = (name: string) => `${name} in Capacitors`

async function moveToCapacitors() {
  await pickOption(userEvent.setup(), MOVE, 'Capacitors')
}

test('a move offers the other categories, and maps or drops each parameter', async () => {
  const { save, reports } = show({ parameters: [composition, film] })
  await userEvent.click(picker(MOVE))
  expect(listedOptions()).toEqual(['Keep Resistors', 'Capacitors'])
  await userEvent.keyboard('{Escape}')

  await moveToCapacitors()
  expect(reports.category).toBe(true)
  await pickOption(userEvent.setup(), mapping('Composition'), 'Category 82 / template 201')
  await userEvent.click(screen.getByRole('checkbox', { name: 'Drop Resistor type' }))
  expect(picker(mapping('Resistor type'))).toBeDisabled()
  await press('Save category')

  expect(save.mock.calls).toEqual([
    [
      change({
        op: 'set_category',
        reference: ref(902, 'category'),
        parameter_mappings: [
          { template_pk: '201', category_mapping: ref(907, 'category_parameter') },
        ],
        drop_parameters: ['202'],
        base: savedSpec.category,
        base_dropped: [film],
      }),
    ],
  ])
  await waitFor(() => expect(pickerText(MOVE)).not.toContain('Capacitors'))
  expect(reports.category).toBe(false)
})

test('a parameter neither mapped nor dropped is never guessed', async () => {
  const { save } = show()
  await moveToCapacitors()
  await press('Save category')
  expect(save).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeVisible()
  expect(pickerText(MOVE)).toContain('Capacitors')
})

test('a dropped parameter can be picked up again', async () => {
  const { save } = show()
  await moveToCapacitors()
  await pickOption(userEvent.setup(), mapping('Composition'), 'Category 82 / template 201')
  const drop = screen.getByRole('checkbox', { name: 'Drop Composition' })
  await userEvent.click(drop)
  await userEvent.click(drop)
  await press('Save category')
  expect(save.mock.lastCall![0]).toMatchObject({
    operation: {
      drop_parameters: [],
      base_dropped: [],
      parameter_mappings: [{ template_pk: '201' }],
    },
  })
})

test('keeping the category gives up the move', async () => {
  const { reports } = show()
  await moveToCapacitors()
  await pickOption(userEvent.setup(), MOVE, 'Keep Resistors')
  expect(reports.category).toBe(false)
  expect(screen.queryByRole('checkbox', { name: 'Drop Composition' })).toBeNull()
  expect(button('Save category')).toBeDisabled()
})

test('a dropped value changed since is not dropped unseen', async () => {
  const { save, savedElsewhere } = show()
  await moveToCapacitors()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
  const newer = { ...composition, value: 'Ceramic' }
  savedElsewhere({ parameters: [newer] })
  const changed = within(
    screen.getByRole('group', { name: 'Composition changed since you started editing' }),
  )
  expect(button('Save category')).toBeDisabled()
  await userEvent.click(changed.getByRole('button', { name: 'Keep mine' }))
  await press('Save category')
  expect(save.mock.lastCall![0]).toMatchObject({ operation: { base_dropped: [newer] } })
})

test('taking the new value stops dropping it', async () => {
  const { savedElsewhere } = show()
  await moveToCapacitors()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
  savedElsewhere({ parameters: [{ ...composition, value: 'Ceramic' }] })
  await press('Use the saved one')
  expect(screen.getByRole('checkbox', { name: 'Drop Composition' })).not.toBeChecked()
})

test('a move that lands elsewhere clears this one', async () => {
  const { reports, savedElsewhere } = show()
  await moveToCapacitors()
  savedElsewhere({ category: ref(902, 'category'), parameters: [] })
  expect(reports.category).toBe(false)
  expect(pickerText(MOVE)).not.toContain('Resistors')
  expect(button('Save category')).toBeDisabled()
})

const reuse = {
  reference: {
    observation_id: ref(909, 'company').observation_id,
    target_context_id: ref(909, 'company').target_context_id,
    model: 'part' as const,
    pk: '55',
  },
  label: 'CF-47 (55)',
  reason: 'its tolerance differs',
}

test('a Part its step didn’t reuse can still be used', async () => {
  const { save } = show({}, { record: { reuse } })
  expect(screen.getByText(/Not reusing CF-47 \(55\): its tolerance differs/)).toBeVisible()
  await press('Use CF-47 (55) instead')
  expect(save.mock.calls).toEqual([
    [{ kind: 'part', id: partA, choice: { mode: 'set', value: reuse.reference } }],
  ])
})

test('using it waits for unsaved changes, which it would lose', () => {
  show({}, { record: { reuse }, dirty: true })
  expect(button('Use CF-47 (55) instead')).toBeDisabled()
  expect(screen.getByText('Save or discard this Part’s changes first.')).toBeVisible()
})

test('why the category was chosen is said in whole sentences', () => {
  show(
    {},
    {
      record: {
        category_reason: {
          reason: 'it is a fixed resistor.',
          alternative: { name: 'Thermistors', reason: 'the code is similar' },
        } as BatchRecordDto['category_reason'],
      },
    },
  )
  expect(
    screen.getByText(
      'Chosen because it is a fixed resistor. Alternative considered: Thermistors (the code is similar).',
    ),
  ).toBeVisible()
})

test('a Part without parameters says so', () => {
  show({ parameters: [] })
  expect(screen.getByText('No parameters.')).toBeVisible()
})

test('where the Part’s image is confirmed is a link to that step', () => {
  show()
  expect(screen.getByRole('link', { name: 'Processing › Images' })).toHaveAttribute(
    'href',
    expect.stringContaining('/processing/images'),
  )
})

test('a closed editor changes nothing', () => {
  show({}, { disabled: true, record: { reuse } })
  for (const name of ['Name', 'Tags']) {
    expect(box(name)).toBeDisabled()
  }
  expect(picker(MOVE)).toBeDisabled()
  expect(button('Use CF-47 (55) instead')).toBeDisabled()
})

test('the rest of a move waits while another category is being read', async () => {
  const { user } = renderGaining(
    (shown) => (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={shown}
        partId={partA}
        spec={savedSpec}
        save={vi.fn()}
        disabled={false}
        reportFor={() => noReport}
      />
    ),
    { batch, inventree: [category('77', 'Fuses')], read: unanswered },
  )
  await pickOption(user, 'Move to category', /Capacitors/)
  expect(screen.getByRole('checkbox', { name: 'Drop Composition' })).toBeEnabled()
  await pickOption(user, 'Move to category', /Fuses/)
  expect(screen.getByRole('checkbox', { name: 'Drop Composition' })).toBeDisabled()
  expect(picker('Composition in Capacitors')).toBeDisabled()
})

/** Part A moved by another operator, its parameter dropped. */
const movedElsewhere = (now: CaptureSnapshotDto) =>
  chooses(now, partA, {
    mode: 'create',
    spec: { ...specOf(now, partA)!, category: ref(902, 'category'), parameters: [] },
  })

/** A pick of Fuses, with the Part moved elsewhere before the read of it ends. */
async function movedDuringRead() {
  const save = vi.fn<Save>(async () => true)
  const fuses = category('77', 'Fuses')
  const slow = deferred<CaptureObservationDto | null>()
  const { user, change: saved } = renderGaining(
    (shown) => (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={shown}
        partId={partA}
        spec={specOf(shown, partA)!}
        save={save}
        disabled={false}
        reportFor={() => noReport}
      />
    ),
    { batch: readBatch, inventree: [fuses], read: () => slow.promise },
  )
  await pickOption(user, MOVE, /Fuses/)
  saved(movedElsewhere)
  return { user, save, slow, found: observationOf(fuses, readBatch) }
}

const moved = () =>
  screen.queryByRole('group', { name: 'Category changed since you started editing' })

test('a category saved elsewhere while one is read is never replaced unasked', async () => {
  const { user, save, slow, found } = await movedDuringRead()
  await act(async () => slow.resolve(found))
  expect(moved()).toHaveTextContent('now Capacitors')
  expect(button('Save category')).toBeDisabled()
  await user.click(button('Keep mine'))
  await user.click(button('Save category'))
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: {
      op: 'set_category',
      reference: { observation_id: found.id, pk: '77' },
      base: ref(902, 'category'),
    },
  })
})

test('a move given up by a failed read asks nothing about the category saved elsewhere', async () => {
  const { slow } = await movedDuringRead()
  await act(async () => slow.resolve(null))
  expect(moved()).toBeNull()
  expect(pickerText(MOVE)).toBe('Keep Capacitors')
})

test('a move refused before it was sent is asked about once someone else makes it', async () => {
  const save = vi.fn<Save>(async () => true)
  const fuses = category('77', 'Fuses')
  const { user, change: saved } = renderGaining(
    (shown) => (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={shown}
        partId={partA}
        spec={specOf(shown, partA)!}
        save={save}
        disabled={false}
        reportFor={() => noReport}
      />
    ),
    { batch: readBatch, inventree: [fuses], read: async () => observationOf(fuses, readBatch) },
  )
  await pickOption(user, MOVE, /Capacitors/)
  await user.click(button('Save category'))
  expect(screen.getByRole('alert')).toBeVisible()
  expect(save).not.toHaveBeenCalled()
  await pickOption(user, MOVE, /Fuses/)
  await waitFor(() => expect(pickerText(MOVE)).toContain('Fuses'))
  saved(movedElsewhere)
  expect(moved()).toHaveTextContent('now Capacitors')
  expect(button('Save category')).toBeDisabled()
})

/** Part A's editor over a batch that gains what is read into it. */
function moving(given: Omit<Parameters<typeof renderGaining>[1], 'batch'>, start = batch) {
  const save = vi.fn<Save>(async () => true)
  const view = renderGaining(
    (shown) => (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={shown}
        partId={partA}
        spec={specOf(shown, partA)!}
        save={save}
        disabled={false}
        reportFor={() => vi.fn()}
      />
    ),
    { batch: start, ...given },
  )
  return { ...view, save }
}

test('a move’s mappings are found in InvenTree, and it waits while one is read', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const found = { pk: '501', category: '82', template: '201' }
  const unmapped = {
    ...batch,
    observations: batch.observations.filter(
      ({ id: read }) => read !== ref(907, 'category_parameter').observation_id,
    ),
  }
  const { user, save } = moving({ mappings: [found], read: () => slow.promise }, unmapped)
  await moveToCapacitors()
  await pickOption(user, mapping('Composition'), 'Category 82 / template 201 (#501)')
  expect(button('Save category')).toBeDisabled()
  await act(async () => slow.resolve(mappingObservation(found, batch)))
  await press('Save category')
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: {
      parameter_mappings: [
        { template_pk: '201', category_mapping: { observation_id: readId('501'), pk: '501' } },
      ],
    },
  })
})

test('a mapping read again for another template holds the move until it is replaced or dropped', async () => {
  const { user, change } = moving({})
  await moveToCapacitors()
  await pickOption(user, mapping('Composition'), 'Category 82 / template 201')
  expect(button('Save category')).toBeEnabled()
  change((now) => withRemapped(now, '312', '299'))
  expect(screen.getByRole('alert')).toHaveTextContent('isn’t for this category and template now')
  expect(button('Save category')).toBeDisabled()
  await user.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button('Save category')).toBeEnabled()
})
