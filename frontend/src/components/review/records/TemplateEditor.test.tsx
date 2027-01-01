import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  InventoryPartSpecDto,
} from '@invimport/contracts'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { batch, context, id, partA, partB, partC, ref } from '#/test/records-stage'
import { deferred } from '#/test/deferred'
import { observationOf, readId, renderGaining, template, unanswered } from '#/test/inventree-picks'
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
  await pickOption(user(), 'Mapping in Resistors', 'Resistors · Resistor type')
  await pickOption(user(), 'Mapping in Capacitors', 'Capacitors · Resistor type')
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
  await pickOption(user(), 'Mapping in Resistors', 'Resistors · Resistor type')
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
  await pickOption(user(), 'Mapping in Resistors', 'Resistors · Resistor type')
  await pickOption(user(), 'Mapping in Capacitors', 'Capacitors · Resistor type')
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

test('a template found in InvenTree is read into the batch and mapped to', async () => {
  // Both categories already map the template, as a batch that read the links has it.
  const mapped: CaptureSnapshotDto = {
    ...batch,
    target_context_id: context,
    observations: [
      ...batch.observations,
      ...batch.observations.flatMap((item, index) =>
        item.mapping?.kind === 'category_parameter' && item.mapping.template_id === COMPOSITION
          ? [
              {
                ...item,
                id: id(970 + index),
                pk: String(970 + index),
                // As `decodeInventoryObservation` names a mapping (capture/read.ts).
                label: `Category ${item.mapping.category_id} / template 401`,
                mapping: { ...item.mapping, template_id: '401' },
              },
            ]
          : [],
      ),
    ],
  }
  const save = vi.fn<Save>(async () => true)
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
      batch: mapped,
      inventree: [template(COMPOSITION, 'Composition'), template('401', 'Material')],
    },
  )
  await user.click(picker('Use another template'))
  await screen.findByRole('option', { name: 'Material (#401)' })
  expect(screen.queryByRole('option', { name: /^Composition/ })).toBeNull()
  await user.keyboard('{Escape}')
  await pickOption(user, 'Use another template', 'Material (#401)')
  await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 401')
  await pickOption(user, 'Mapping in Capacitors', 'Category 82 / template 401')
  await user.click(saveButton())
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { op: 'map_template', template: { observation_id: readId('401'), pk: '401' } },
  })
})

test('the rest of the form waits while another template is being read', async () => {
  const { user, change } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch, inventree: [template('401', 'Material')], read: unanswered },
  )
  await pickOption(user, 'Use another template', 'Resistor type')
  change(() => withPartC())
  expect(screen.getByRole('button', { name: 'Take the new value' })).toBeEnabled()
  await pickOption(user, 'Use another template', 'Material (#401)')
  expect(screen.getByRole('button', { name: 'Take the new value' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /^Keep/ })).toBeDisabled()
  expect(picker('Mapping in Resistors')).toBeDisabled()
  expect(leaveOut('Ceramic capacitor')).toBeDisabled()
})

test('a Part that starts using it during the read is not changed unseen', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const material = template('401', 'Material')
  const { user, change } = renderGaining(
    (shown) => (
      <TemplateEditor
        batch={shown}
        pk={COMPOSITION}
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch, inventree: [material], read: () => slow.promise },
  )
  await pickOption(user, 'Use another template', 'Material (#401)')
  change((now) => ({ ...now, parts: withPartC().parts }))
  await act(async () => slow.resolve(observationOf(material, batch)))
  expect(screen.getByRole('group', { name: /Parts using this template/ })).toHaveTextContent(
    'Film 47R',
  )
  expect(saveButton()).toBeDisabled()
})
