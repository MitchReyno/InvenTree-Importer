import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  InventoryPartSpecDto,
} from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import {
  mappingObservation,
  observationOf,
  readId,
  renderGaining,
  template,
  unanswered,
  withRemapped,
} from '#/test/inventree-picks'
import { listedOptions, picker, pickerText, pickOption, searchAndPick } from '#/test/picker'
import { nextCapture } from '@invimport/contracts/testing'
import { batch, chooses, id, partA, partB, partC, readBatch, ref } from '#/test/records-stage'
import { render } from '#/test/render'
import type { Save } from './draft'
import { TemplateEditor } from './TemplateEditor'

const COMPOSITION = '201'

function show(shown: CaptureSnapshotDto = batch) {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const editor = (next: CaptureSnapshotDto) => (
    <TemplateEditor batch={next} pk={COMPOSITION} save={save} disabled={false} report={report} />
  )

  const view = render(editor(shown))

  return { save, report, update: (next: CaptureSnapshotDto) => view.rerender(editor(next)) }
}

const user = () => userEvent.setup()

const saveButton = () => screen.getByRole('button', { name: 'Save' })

const leaveOut = (name: string) => screen.getByRole('checkbox', { name: `Exclude ${name}` })

const change = (operation: object) => ({
  kind: 'record',
  target: { kind: 'parameter_template', pk: COMPOSITION },
  operation: { op: 'map_template', template: ref(904, 'parameter_template'), ...operation },
})

/** The batch with Part C also using Composition, in Resistors. */
function withPartC(spec: Partial<InventoryPartSpecDto> = {}) {
  const resistor = batch.parts.find((part) => part.id === partA)!
  const from = resistor.choice.mode === 'create' ? resistor.choice.spec : null

  return {
    ...batch,
    parts: batch.parts.map((part) =>
      part.id === partC
        ? { ...part, choice: { mode: 'create', spec: { ...from, name: 'Film 47R', ...spec } } }
        : part,
    ),
  } as CaptureSnapshotDto
}

test('a template is mapped to another in every category its Parts use', async () => {
  const { save, report } = show()
  expect(saveButton()).toBeDisabled()
  await userEvent.click(picker('Use another template'))
  // Neither the template itself nor one InvenTree has turned off.
  expect(listedOptions()).toEqual(['Not chosen', 'Resistor type'])
  await userEvent.keyboard('{Escape}')
  await pickOption(user(), 'Use another template', 'Resistor type')
  expect(report).toHaveBeenLastCalledWith(true)
  await pickOption(user(), 'Mapping in Resistors', 'Category 81 / template 202')
  await pickOption(user(), 'Mapping in Capacitors', 'Category 82 / template 202')
  await userEvent.click(saveButton())

  expect(save.mock.calls).toEqual([
    [
      change({
        category_mappings: [ref(906, 'category_parameter'), ref(908, 'category_parameter')],
        exclude_parts: [],
        base_parts: [partA, partB],
      }),
    ],
  ])
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a Part left out keeps its template, and so needs no mapping', async () => {
  const { save } = show()
  await pickOption(user(), 'Use another template', 'Resistor type')
  await pickOption(user(), 'Mapping in Resistors', 'Category 81 / template 202')
  await userEvent.click(leaveOut('Ceramic capacitor'))
  await userEvent.click(saveButton())
  expect(save.mock.calls).toEqual([
    [
      change({
        category_mappings: [ref(906, 'category_parameter')],
        exclude_parts: [partB],
        base_parts: [partA, partB],
      }),
    ],
  ])
})

test('ticking a Part and unticking it leaves nothing unsaved', async () => {
  const { report } = show()
  await userEvent.click(leaveOut('Ceramic capacitor'))
  expect(report).toHaveBeenLastCalledWith(true)
  await userEvent.click(leaveOut('Ceramic capacitor'))
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a Part that starts using it meanwhile is not changed unseen', async () => {
  const { save, update } = show()
  await pickOption(user(), 'Use another template', 'Resistor type')
  await pickOption(user(), 'Mapping in Resistors', 'Category 81 / template 202')
  await pickOption(user(), 'Mapping in Capacitors', 'Category 82 / template 202')
  update(withPartC())
  expect(saveButton()).toBeDisabled()
  const joined = screen.getByRole('group', { name: /Parts using this template/ })
  expect(joined).toHaveTextContent('Film 47R')

  await userEvent.click(screen.getByRole('button', { name: /^Keep/ }))
  await userEvent.click(saveButton())
  expect(save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      operation: expect.objectContaining({ base_parts: [partA, partB, partC] }),
    }),
  )
})

test('a Part in a new category is always left out, and says why', () => {
  show(
    withPartC({
      category: { draft_id: id(960), kind: 'category' },
      parameters: [
        {
          template: ref(903, 'parameter_template'),
          category_mapping: { draft_id: id(961), kind: 'category_parameter' },
          value: 'Carbon',
        },
      ],
    } as unknown as Partial<InventoryPartSpecDto>),
  )
  expect(leaveOut('Film 47R')).toBeChecked()
  expect(leaveOut('Film 47R')).toBeDisabled()
  expect(leaveOut('Ceramic capacitor')).toBeEnabled()
  expect(screen.getByText(/^Left out: Film 47R\. A new category/)).toBeVisible()
  expect(screen.queryByText(/uses a new link/)).toBeNull()
})

test('so is one whose parameter uses a new link', () => {
  show(
    withPartC({
      parameters: [
        {
          template: ref(903, 'parameter_template'),
          category_mapping: { draft_id: id(961), kind: 'category_parameter' },
          value: 'Carbon',
        },
      ],
    } as unknown as Partial<InventoryPartSpecDto>),
  )
  expect(leaveOut('Film 47R')).toBeDisabled()
  expect(screen.getByText(/^Left out: Film 47R\. Its parameter uses a new link/)).toBeVisible()
  expect(screen.queryByText(/A new category/)).toBeNull()
})

test('a template found in InvenTree is read first, and a Part that joins meanwhile is asked about', async () => {
  const save = vi.fn<Save>(async () => true)
  const tolerance = template('700', 'Tolerance', '%')
  const inResistors: CaptureObservationDto = {
    ...readBatch.observations.find((item) => item.model === 'category_parameter')!,
    id: id(990),
    pk: '399',
    label: 'Category 81 / template 700',
    mapping: { kind: 'category_parameter', category_id: '81', template_id: '700' },
  }
  const slow = deferred<CaptureObservationDto | null>()
  const { user, change } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: nextCapture(readBatch, { events: 1 }, (read) => ({
        ...read,
        observations: [...read.observations, inResistors],
      })),
      inventree: [template(COMPOSITION, 'Composition'), tolerance],
      read: () => slow.promise,
    },
  )
  await user.click(picker('Use another template'))
  await screen.findByRole('option', { name: /Tolerance/ })
  expect(listedOptions()).toEqual(['Not chosen', 'Resistor type', 'Tolerance · % (#700)'])
  await user.keyboard('{Escape}')
  await searchAndPick(user, 'Use another template', 'toler', /Tolerance/)
  expect(saveButton()).toBeDisabled()
  const { choice } = withPartC().parts.find((part) => part.id === partC)!
  change((now) => chooses(now, partC, choice))
  await act(async () => slow.resolve(observationOf(tolerance, readBatch)))
  expect(pickerText('Use another template')).toMatch(/^Tolerance/)
  await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 700')
  expect(screen.getByRole('group', { name: /Parts using this template/ })).toHaveTextContent(
    'Film 47R',
  )
  expect(saveButton()).toBeDisabled()
  await user.click(screen.getByRole('button', { name: /^Keep/ }))
  await user.click(leaveOut('Ceramic capacitor'))
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: {
      template: { observation_id: readId('700'), pk: '700' },
      exclude_parts: [partB],
      base_parts: [partA, partB, partC],
    },
  })
})

test('leaving no Part out after all still counts as unsaved while a template is read', async () => {
  const report = vi.fn()
  const { user } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={vi.fn()}
        disabled={false}
        report={report}
      />
    ),
    { batch: readBatch, inventree: [template('700', 'Tolerance')], read: unanswered },
  )
  await searchAndPick(user, 'Use another template', 'toler', /Tolerance/)
  await user.click(leaveOut('Ceramic capacitor'))
  await user.click(leaveOut('Ceramic capacitor'))
  expect(report).toHaveBeenLastCalledWith(true)
})

test('mappings found in InvenTree are kept when two reads land together', async () => {
  const save = vi.fn<Save>(async () => true)
  const mappings = [
    { pk: '501', category: '81', template: '700' },
    { pk: '502', category: '82', template: '700' },
  ]
  const slow = {
    '501': deferred<CaptureObservationDto>(),
    '502': deferred<CaptureObservationDto>(),
  }
  const { user } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: readBatch,
      inventree: [template('700', 'Tolerance')],
      mappings,
      read: async (model, pk) =>
        model === 'category_parameter'
          ? slow[pk as keyof typeof slow].promise
          : observationOf(template('700', 'Tolerance'), readBatch),
    },
  )
  await searchAndPick(user, 'Use another template', 'toler', /Tolerance/)
  await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 700 (#501)')
  await pickOption(user, 'Mapping in Capacitors', 'Category 82 / template 700 (#502)')
  expect(saveButton()).toBeDisabled()
  await act(async () => {
    slow['501'].resolve(mappingObservation(mappings[0], readBatch))
    slow['502'].resolve(mappingObservation(mappings[1], readBatch))
  })
  await user.click(saveButton())

  const sent = save.mock.calls[0][0] as { operation: { category_mappings: { pk: string }[] } }
  expect(sent.operation.category_mappings.map(({ pk }) => pk)).toEqual(['501', '502'])
})

test('a mapping read again for another template holds the save until one is chosen', async () => {
  const { save, update } = show()
  await pickOption(user(), 'Use another template', 'Resistor type')
  await pickOption(user(), 'Mapping in Resistors', 'Category 81 / template 202')
  await pickOption(user(), 'Mapping in Capacitors', 'Category 82 / template 202')
  expect(saveButton()).toBeEnabled()
  update(withRemapped(batch, '311', '299'))
  expect(screen.getByRole('alert')).toHaveTextContent('isn’t for this category and template now')
  expect(saveButton()).toBeDisabled()

  await pickOption(user(), 'Mapping in Resistors', 'No mapping in Resistors')
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(leaveOut('Carbon film resistor'))
  await userEvent.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { category_mappings: [ref(908, 'category_parameter')], exclude_parts: [partA] },
  })
})

test('a mapping’s read that ends with a new template’s never becomes its mapping', async () => {
  const mapping = { pk: '501', category: '81', template: '700' }
  const [tolerance, rating] = [template('700', 'Tolerance'), template('701', 'Rating')]
  const slow = {
    '501': deferred<CaptureObservationDto>(),
    '701': deferred<CaptureObservationDto>(),
  }
  const { user } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: readBatch,
      inventree: [tolerance, rating],
      mappings: [mapping],
      read: async (_model, pk) =>
        pk === '700' ? observationOf(tolerance, readBatch) : slow[pk as keyof typeof slow].promise,
    },
  )
  await searchAndPick(user, 'Use another template', 'toler', /Tolerance/)
  await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 700 (#501)')
  await searchAndPick(user, 'Use another template', 'rating', /Rating/)
  await act(async () => {
    slow['701'].resolve(observationOf(rating, readBatch))
    slow['501'].resolve(mappingObservation(mapping, readBatch))
  })
  expect(pickerText('Use another template')).toMatch(/^Rating/)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(saveButton()).toBeEnabled()
})
