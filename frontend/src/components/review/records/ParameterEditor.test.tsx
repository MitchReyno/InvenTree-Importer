import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CapturePartSpecDto, CaptureSnapshotDto } from '@invimport/contracts'
import { ReloadContext } from '#/context'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { batch, id, partA, ref } from '#/test/records-stage'
import { renderGaining, template, unanswered } from '#/test/inventree-picks'
import { render } from '#/test/render'
import type { Save } from './draft'
import { NewParameter, ParameterEditor, parameterTarget } from './ParameterEditor'

type Parameter = CapturePartSpecDto['parameters'][number]

const composition: Parameter = {
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  value: 'Carbon',
}
const kind: Parameter = {
  template: ref(904, 'parameter_template'),
  category_mapping: ref(906, 'category_parameter'),
  value: 'Film',
}

/** The batch with Part A holding these parameters. */
const holding = (parameters: Parameter[]) =>
  ({
    ...batch,
    parts: batch.parts.map((part) =>
      part.id === partA && part.choice.mode === 'create'
        ? { ...part, choice: { ...part.choice, spec: { ...part.choice.spec, parameters } } }
        : part,
    ),
  }) as CaptureSnapshotDto

const specIn = (shown: CaptureSnapshotDto) => {
  const { choice } = shown.parts.find((part) => part.id === partA)!
  return (choice as { spec: CapturePartSpecDto }).spec
}

const change = (pk: string, operation: object) => ({
  kind: 'record',
  target: { kind: 'parameter', part_subject_id: partA, template_pk: pk },
  operation,
})

const button = (name: string) => screen.getByRole('button', { name })

function edit(value = 'Carbon') {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const editor = (next: string) => (
    <ReloadContext.Provider value={async () => true}>
      <ParameterEditor
        batch={holding([{ ...composition, value: next }])}
        partId={partA}
        parameter={{ ...composition, value: next }}
        save={save}
        disabled={false}
        report={report}
      />
    </ReloadContext.Provider>
  )

  const view = render(editor(value))

  return { save, report, savedElsewhere: (next: string) => view.rerender(editor(next)) }
}

test('a value is saved trimmed, over the one it replaces', async () => {
  const { save } = edit()
  const field = screen.getByRole('textbox', { name: 'Composition' })
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.clear(field)
  // An empty value isn’t a value; the parameter is removed instead.
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.type(field, ' Metal film ')
  await userEvent.click(button('Save Composition'))
  expect(save.mock.calls).toEqual([
    [
      change('201', {
        op: 'set_parameter',
        ...composition,
        value: 'Metal film',
        base: composition,
      }),
    ],
  ])
})

test('a parameter is removed as it was read', async () => {
  const { save } = edit()
  await userEvent.click(button('Remove Composition'))
  expect(save.mock.calls).toEqual([[change('201', { op: 'remove_parameter', base: composition })]])
})

test('a refused removal says nothing more once a later save is accepted', async () => {
  const { save } = edit()
  save.mockResolvedValueOnce(false)

  const retry = () => screen.queryByRole('button', { name: /^Load current values/ })

  await userEvent.click(button('Remove Composition'))
  expect(retry()).toBeVisible()
  await userEvent.type(screen.getByRole('textbox', { name: 'Composition' }), ' film')
  await userEvent.click(button('Save Composition'))
  expect(retry()).toBeNull()
})

test('a value saved elsewhere must be kept or taken first', async () => {
  const { report, savedElsewhere } = edit()
  await userEvent.type(screen.getByRole('textbox', { name: 'Composition' }), ' film')
  savedElsewhere('Ceramic')
  expect(
    screen.getByRole('group', { name: 'Composition changed since you started editing' }),
  ).toHaveTextContent('now Ceramic.')
  expect(button('Save Composition')).toBeDisabled()
  await userEvent.click(button('Take the new value'))
  expect(screen.getByRole('textbox', { name: 'Composition' })).toHaveValue('Ceramic')
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a drafted template’s parameter is addressed by its draft', () => {
  const template = { draft_id: id(950), kind: 'parameter_template' as const }
  expect(parameterTarget(partA, template)).toEqual({
    kind: 'parameter',
    part_subject_id: partA,
    template_draft_id: id(950),
  })
})

function add(shown = holding([composition])) {
  const save = vi.fn<Save>(async () => true)
  const report = vi.fn()

  const form = (next: CaptureSnapshotDto) => (
    <NewParameter
      batch={next}
      partId={partA}
      spec={specIn(next)}
      save={save}
      disabled={false}
      report={report}
    />
  )

  const view = render(form(shown))

  return { save, report, update: (next: CaptureSnapshotDto) => view.rerender(form(next)) }
}

/** Fills the form in for Resistor type. */
async function fill(value: string) {
  const user = userEvent.setup()
  await pickOption(user, 'Add a parameter', 'Resistor type')
  await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
  await user.type(screen.getByRole('textbox', { name: 'Value' }), value)
}

test('a parameter the Part lacks is added with its mapping', async () => {
  const { save, report } = add()
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
  await userEvent.click(picker('Add a parameter'))
  // Composition is on the Part already, and Legacy note is turned off in InvenTree.
  expect(listedOptions()).toEqual(['Not chosen', 'Resistor type'])
  await userEvent.keyboard('{Escape}')
  await fill('Film ')
  expect(report).toHaveBeenLastCalledWith(true)
  await userEvent.click(button('Add parameter'))
  expect(save.mock.calls).toEqual([[change('202', { op: 'set_parameter', ...kind, base: null })]])
  expect(report).toHaveBeenLastCalledWith(false)
})

test('one needs a mapping and a value', async () => {
  add()
  await pickOption(userEvent.setup(), 'Add a parameter', 'Resistor type')
  await userEvent.type(screen.getByRole('textbox', { name: 'Value' }), 'Film')
  expect(button('Add parameter')).toBeDisabled()
  await pickOption(userEvent.setup(), 'Mapping in this category', 'Category 81 / template 202')
  expect(button('Add parameter')).toBeEnabled()
  await userEvent.clear(screen.getByRole('textbox', { name: 'Value' }))
  expect(button('Add parameter')).toBeDisabled()
})

test('one added elsewhere meanwhile isn’t replaced unseen', async () => {
  const { save, update } = add()
  await fill('Film')
  const wound = { ...kind, value: 'Wirewound' }
  update(holding([composition, wound]))
  expect(
    screen.getByRole('group', { name: 'Resistor type changed since you started editing' }),
  ).toHaveTextContent('now Wirewound.')
  expect(button('Add parameter')).toBeDisabled()

  await userEvent.click(button('Keep mine'))
  await userEvent.click(button('Add parameter'))
  expect(save.mock.calls).toEqual([[change('202', { op: 'set_parameter', ...kind, base: wound })]])
})

test('and one added elsewhere just the same leaves nothing to save', async () => {
  const { report, update } = add()
  await fill('Film')
  update(holding([composition, kind]))
  expect(report).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull()
})

test('a template found in InvenTree can be chosen, unless the Part already uses it', async () => {
  const { user, observe } = renderGaining(
    (next) => (
      <NewParameter
        batch={next}
        partId={partA}
        spec={specIn(next)}
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: holding([composition]),
      inventree: [template('201', 'Composition'), template('401', 'Tolerance', '%')],
    },
  )
  await user.click(picker('Add a parameter'))
  await screen.findByRole('option', { name: 'Tolerance · % (#401)' })
  expect(screen.queryByRole('option', { name: /^Composition/ })).toBeNull()
  await user.keyboard('{Escape}')
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  expect(observe).toHaveBeenCalledExactlyOnceWith(
    'parameter_template',
    '401',
    undefined,
    expect.any(Function),
  )
  expect(picker('Mapping in this category')).toBeVisible()
})

test('the mapping and the newer value wait while another template is being read', async () => {
  const { user, change: update } = renderGaining(
    (next) => (
      <NewParameter
        batch={next}
        partId={partA}
        spec={specIn(next)}
        save={vi.fn()}
        disabled={false}
        report={vi.fn()}
      />
    ),
    {
      batch: holding([composition]),
      inventree: [template('401', 'Tolerance', '%')],
      read: unanswered,
    },
  )
  await pickOption(user, 'Add a parameter', 'Resistor type')
  await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
  await user.type(screen.getByRole('textbox', { name: 'Value' }), 'Film')
  update(() => holding([composition, { ...kind, value: 'Wirewound' }]))
  expect(button('Take the new value')).toBeEnabled()
  await pickOption(user, 'Add a parameter', 'Tolerance · % (#401)')
  expect(button('Take the new value')).toBeDisabled()
  expect(button('Keep mine')).toBeDisabled()
  expect(picker('Mapping in this category')).toBeDisabled()
})
