import { useForm } from 'react-hook-form'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { captureEditorDefaults, type CaptureEditorValues } from '#/capture/editor-model'
import type { Snapshot } from '#/capture/types'
import { deferred } from '#/test/deferred'
import {
  maker,
  observationOf,
  readId,
  renderGaining,
  supplier,
  template,
  withRemapped,
} from '#/test/inventree-picks'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { batch, id } from '#/test/records-stage'
import { DRAFT_SUPPLIER, withNewSupplier } from '#/test/existing-part'
import { render } from '#/test/render'
import { PartCreationFields } from './PartCreationFields'

const DRAFTED = id(960)
/** The batch once it also drafts a category of its own. */
const withDraft: CaptureSnapshotDto = {
  ...batch,
  catalogue_drafts: [
    {
      draft_id: DRAFTED,
      kind: 'category',
      value: { name: 'Thermistors', parent: null },
      version: batch.revision,
      actor_id: batch.actor_id,
      created_at: batch.updated_at,
    },
  ],
}

function show(shown: CaptureSnapshotDto = batch, disabled = false) {
  const { Form, submit, onParameters } = partForm(disabled)
  render(<Form shown={shown} />)

  return { submit, onParameters }
}

function partForm(disabled = false) {
  const submit = vi.fn()
  const onParameters = vi.fn()
  const onReading = vi.fn<(reading: boolean) => void>()

  function Form({ shown }: { shown: CaptureSnapshotDto }) {
    const { control, register, handleSubmit, getValues } = useForm<CaptureEditorValues>({
      defaultValues: { ...captureEditorDefaults(shown as Snapshot, 'none'), partMode: 'create' },
    })
    return (
      <form aria-label="New Part" noValidate onSubmit={handleSubmit((values) => submit(values))}>
        <PartCreationFields
          batch={shown as Snapshot}
          control={control}
          register={register}
          disabled={disabled}
          observe={vi.fn()}
          onReading={onReading}
          onParameters={() => onParameters(getValues('parameters').length)}
        />
        <button type="submit">Save</button>
      </form>
    )
  }

  return { Form, submit, onParameters, onReading }
}

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

const pick = (name: string, option: string | RegExp) => pickOption(userEvent.setup(), name, option)

test('only records of the right kind are offered, drafts among them', async () => {
  show(withDraft)
  await userEvent.click(picker('Existing category'))
  const offered = listedOptions()
  expect(offered.some((option) => option?.startsWith('Thermistors'))).toBe(true)
  const categories = batch.observations.filter((item) => item.model === 'category')
  expect(categories.length).toBeGreaterThan(0)
  for (const { label } of categories) {
    expect(offered).toContain(label)
  }
  const template = batch.observations.find((item) => item.model === 'parameter_template')!
  expect(offered).not.toContain(template.label)
})

test('a drafted category is chosen by its draft', async () => {
  const { submit } = show(withDraft)
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'NTC 10k')
  await pick('Existing category', /^Thermistors/)
  await press('Save')
  expect(submit.mock.lastCall![0]).toMatchObject({
    partName: 'NTC 10k',
    categoryId: `draft:${DRAFTED}`,
  })
})

test('the batch’s new supplier is offered, and no other company draft', async () => {
  const { submit } = show(withNewSupplier())
  await userEvent.click(picker('Existing manufacturer'))
  expect(listedOptions()).not.toContain('Rockby (new)')
  await userEvent.keyboard('{Escape}')
  await pick('Existing supplier', 'Rockby (new)')
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'NTC 10k')
  await pick('Existing category', /^Resistors/)
  await press('Save')
  expect(submit.mock.lastCall![0]).toMatchObject({
    supplierId: `draft:${DRAFT_SUPPLIER.draft_id}`,
  })
})

test('a category that holds only subcategories is not offered to a new Part', async () => {
  const observations = batch.observations.map((item) =>
    item.id === id(901) ? { ...item, structural: true } : item,
  )
  show({ ...batch, observations })
  await userEvent.click(picker('Existing category'))
  expect(screen.getByRole('option', { name: /^Resistors/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
})

test('a Part needs a category, and says so', async () => {
  const { submit } = show()
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'NTC 10k')
  await press('Save')
  expect(submit).not.toHaveBeenCalled()
  expect(screen.getByText(/^Choose a category\./)).toBeVisible()
})

test('a parameter is added with its template and mapping, or taken away', async () => {
  const { submit } = show()
  await userEvent.type(screen.getByRole('textbox', { name: 'New Part name' }), 'R')
  await pick('Existing category', /^Resistors/)
  await press('Add mapped parameter')
  await press('Save')
  expect(submit).not.toHaveBeenCalled()
  expect(screen.getByText(/^Choose a template\./)).toBeVisible()
  expect(screen.getByText('Choose a mapping.')).toBeVisible()

  await pick('Parameter template', /^Composition/)
  await pick('Category parameter mapping', /^Category 81 \/ template 201/)
  await userEvent.type(screen.getByRole('textbox', { name: 'Parameter value' }), 'Carbon')
  await press('Save')
  expect(submit.mock.lastCall![0].parameters).toEqual([
    { templateId: id(903), mappingId: id(905), value: 'Carbon' },
  ])

  await press('Remove parameter')
  await press('Save')
  expect(submit.mock.lastCall![0]).toMatchObject({ parameters: [] })
})

test('a manufacturer and a supplier are each offered in their own field', async () => {
  show()
  const makers = batch.observations.filter(
    (item) => item.mapping?.kind === 'company' && item.mapping.manufacturer,
  )
  const suppliers = batch.observations.filter(
    (item) => item.mapping?.kind === 'company' && item.mapping.supplier,
  )

  const labels = (items: typeof makers) => items.map((item) => `${item.label} (#${item.pk})`)

  await userEvent.click(picker('Existing manufacturer'))
  expect(listedOptions()).toEqual(['No manufacturer relationship', ...labels(makers)])
  await userEvent.keyboard('{Escape}')
  await userEvent.click(picker('Existing supplier'))
  expect(listedOptions()).toEqual(['No supplier relationship', ...labels(suppliers)])
  expect(labels(makers)).not.toEqual(labels(suppliers))
})

test('the pickers close with the form', () => {
  show(batch, true)
  for (const name of ['Existing category', 'Existing manufacturer', 'Existing supplier']) {
    expect(picker(name)).toBeDisabled()
  }
})

test('a parameter added or removed is told at once, with the list as it now is', async () => {
  const { onParameters } = show()
  await press('Add mapped parameter')
  expect(onParameters.mock.calls).toEqual([[1]])
  await press('Remove parameter')
  expect(onParameters.mock.calls).toEqual([[1], [0]])
})

test('a new batch’s Part takes its manufacturer, supplier and template from InvenTree', async () => {
  const { Form, submit } = partForm()
  const { user } = renderGaining((shown) => <Form shown={shown} />, {
    batch: {
      ...batch,
      parts: [],
      lots: [],
      observations: batch.observations.filter(({ model }) => model === 'category'),
    },
    inventree: [
      maker('701', 'Nexperia'),
      supplier('700', 'Mouser'),
      template('401', 'Tolerance', '%'),
    ],
  })
  await user.type(screen.getByRole('textbox', { name: 'New Part name' }), 'BC847')
  await pickOption(user, 'Existing manufacturer', 'Nexperia (#701)')
  await pickOption(user, 'Existing supplier', 'Mouser (#700)')
  await press('Add mapped parameter')
  await pickOption(user, 'Parameter template', 'Tolerance · % (#401)')
  await press('Remove parameter')
  await pickOption(user, 'Existing category', /^Resistors/)
  await press('Save')
  expect(submit.mock.lastCall![0]).toMatchObject({
    manufacturerId: readId('701'),
    supplierId: readId('700'),
  })
})

test('a parameter’s mapping is found in InvenTree once its category and template are chosen', async () => {
  const { Form, submit } = partForm()
  const { user } = renderGaining((shown) => <Form shown={shown} />, {
    batch: {
      ...batch,
      parts: [],
      lots: [],
      observations: batch.observations.filter(({ model }) => model === 'category'),
    },
    inventree: [template('401', 'Tolerance', '%')],
    mappings: [
      { pk: '501', category: '81', template: '401' },
      { pk: '502', category: '82', template: '401' },
    ],
  })
  await user.type(screen.getByRole('textbox', { name: 'New Part name' }), 'R')
  await press('Add mapped parameter')
  await user.type(screen.getByRole('textbox', { name: 'Parameter value' }), '1')
  await pickOption(user, 'Parameter template', 'Tolerance · % (#401)')
  await pickOption(user, 'Existing category', /^Resistors/)
  await pickOption(user, 'Category parameter mapping', 'Category 81 / template 401 (#501)')
  await press('Save')
  expect(submit.mock.lastCall![0].parameters).toEqual([
    { templateId: readId('401'), mappingId: readId('501'), value: '1' },
  ])
})

test('a template InvenTree has turned off isn’t offered', async () => {
  show()
  await press('Add mapped parameter')
  await userEvent.click(picker('Parameter template'))
  expect(listedOptions()).toEqual(['Not chosen', 'Composition (#201)', 'Resistor type (#202)'])
})

test('the form is told of a read until the last of two ends', async () => {
  const { Form, onReading } = partForm()
  const reads = {
    '701': deferred<CaptureObservationDto | null>(),
    '700': deferred<CaptureObservationDto | null>(),
  }
  const [nexperia, mouser] = [maker('701', 'Nexperia'), supplier('700', 'Mouser')]
  const { user } = renderGaining((shown) => <Form shown={shown} />, {
    batch,
    inventree: [nexperia, mouser],
    read: (_model, pk) => reads[pk as keyof typeof reads].promise,
  })
  await pickOption(user, 'Existing manufacturer', 'Nexperia (#701)')
  await pickOption(user, 'Existing supplier', 'Mouser (#700)')
  await act(async () => reads['701'].resolve(observationOf(nexperia, batch)))
  expect(onReading).toHaveBeenLastCalledWith(true)
  await act(async () => reads['700'].resolve(observationOf(mouser, batch)))
  expect(onReading).toHaveBeenLastCalledWith(false)
})

test('only mappings for the category and template are offered, and one for another can’t be saved', async () => {
  const { Form, submit } = partForm()
  const { user, change } = renderGaining((shown) => <Form shown={shown} />, { batch })

  const offered = async () => {
    await user.click(picker('Category parameter mapping'))
    const options = listedOptions()
    await user.keyboard('{Escape}')
    return options
  }

  await user.type(screen.getByRole('textbox', { name: 'New Part name' }), 'R')
  await pickOption(user, 'Existing category', /^Resistors/)
  await press('Add mapped parameter')
  await user.type(screen.getByRole('textbox', { name: 'Parameter value' }), 'Film')
  await pickOption(user, 'Parameter template', /^Composition/)
  expect(await offered()).toEqual(['Not chosen', 'Category 81 / template 201'])
  await pickOption(user, 'Category parameter mapping', 'Category 81 / template 201')

  await pickOption(user, 'Parameter template', /^Resistor type/)
  expect(screen.getByRole('alert')).toHaveTextContent('isn’t for this category and template now')
  await press('Save')
  expect(submit).not.toHaveBeenCalled()
  expect(screen.getByText(/^Choose a mapping for this category and template\./)).toBeVisible()

  await pickOption(user, 'Parameter template', /^Composition/)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/^Choose a mapping for this category/)).toBeNull()

  await pickOption(user, 'Parameter template', /^Resistor type/)
  await pickOption(user, 'Category parameter mapping', 'Category 81 / template 202')
  expect(screen.queryByRole('alert')).toBeNull()
  change((now) => withRemapped(now, '311', '299'))
  await press('Save')
  expect(submit).not.toHaveBeenCalled()
})
