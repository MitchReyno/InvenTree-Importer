import { useState } from 'react'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'
import { createServerQueryClient } from '#/queries/client'
import { deferred } from '#/test/deferred'
import { mappingObservation, readId, renderGaining } from '#/test/inventree-picks'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { batch, id } from '#/test/records-stage'
import { render } from '#/test/render'
import { recordCatalogue } from './fixtures/record-catalogue'
import { MappingPicker } from './MappingPicker'

const own = { pk: '501', category: '81', template: '401' }
const mappings = [
  own,
  { pk: '502', category: '81', template: '402' },
  { pk: '503', category: '82', template: '401' },
]
const OPTION = 'Category 81 / template 401 (#501)'
const DRAFTED = { value: `draft:${id(961)}`, label: 'Tolerance in Resistors (new)' }

type Overrides = Partial<Parameters<typeof MappingPicker>[0]>

const field = (shown: CaptureSnapshotDto, props: Overrides) => (
  <MappingPicker
    batch={shown}
    category="81"
    template="401"
    choices={[DRAFTED]}
    label="Mapping"
    placeholder="Choose a mapping…"
    value=""
    disabled={false}
    onChange={vi.fn()}
    {...props}
  />
)

type Given = Partial<Parameters<typeof renderGaining>[1]>

const show = (props: Overrides = {}, given: Given = {}) =>
  renderGaining((shown) => field(shown, props), { batch, mappings, ...given })

const offered = () => listedOptions()

test('InvenTree’s mapping of the pair is listed after the batch’s own, and read when picked', async () => {
  const onChange = vi.fn()
  const { user, observe } = show({ onChange })
  await user.click(picker('Mapping'))
  await screen.findByRole('option', { name: OPTION })
  expect(offered()).toEqual([DRAFTED.label, OPTION])
  expect(screen.getByText(/^InvenTree has a mapping .* Choose it from the list\.$/)).toBeVisible()
  expect(onChange).not.toHaveBeenCalled()

  await user.click(screen.getByRole('option', { name: OPTION }))
  expect(observe.mock.calls.map(([model, pk]) => [model, pk])).toEqual([
    ['category_parameter', '501'],
  ])
  // The batch is drawn with it only later, so the record comes too.
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    readId('501'),
    expect.objectContaining({ id: readId('501'), pk: '501' }),
  )
})

test('a pair the batch has a mapping for isn’t looked up', async () => {
  const catalogue = recordCatalogue([], batch, [{ pk: '311', category: '81', template: '202' }])
  const asked = vi.spyOn(catalogue, 'categoryMappings')
  const choices = [{ value: id(906), label: 'Category 81 / template 202' }]
  const { user } = show({ template: '202', choices }, { catalogue })
  await user.click(picker('Mapping'))
  expect(offered()).toEqual(['Category 81 / template 202'])
  expect(asked).not.toHaveBeenCalled()
})

test('a pair InvenTree doesn’t map says so', async () => {
  show({ template: '499' })
  expect(
    await screen.findByText('InvenTree has no mapping for this template in this category.'),
  ).toBeVisible()
})

test('a mapping the batch read for another pair doesn’t hide it', async () => {
  const before = mappingObservation({ ...own, template: '402' }, batch)
  const held = { ...batch, observations: [...batch.observations, before] }
  const { user } = show({ choices: [] }, { batch: held })
  await user.click(picker('Mapping'))
  await screen.findByRole('option', { name: OPTION })
  expect(offered()).toEqual([OPTION])
})

test('a mapping already loaded stays listed when InvenTree can’t be read again', async () => {
  const catalogue = recordCatalogue([], batch, mappings)
  const read = vi.spyOn(catalogue, 'categoryMappings')
  const cache = createServerQueryClient()
  render(field(batch, {}), { clients: { catalogue }, cache })
  await userEvent.click(picker('Mapping'))
  await screen.findByRole('option', { name: OPTION })
  read.mockRejectedValue(new Error('catalogue_unavailable'))
  await act(() => cache.refetchQueries())
  expect(
    await screen.findByText('InvenTree can’t be read, so only mappings already loaded are listed.'),
  ).toBeVisible()
  expect(offered()).toEqual([DRAFTED.label, OPTION])
})

test('nothing is looked up for a category or template InvenTree doesn’t have', async () => {
  const catalogue = recordCatalogue([], batch, mappings)
  const asked = vi.spyOn(catalogue, 'categoryMappings')
  const { user } = show({ category: '' }, { catalogue })
  await user.click(picker('Mapping'))
  expect(offered()).toEqual([DRAFTED.label])
  expect(asked).not.toHaveBeenCalled()
  expect(screen.queryByText(/InvenTree/)).toBeNull()
})

test('when InvenTree can’t be read, the batch’s own can still be picked', async () => {
  const onChange = vi.fn()

  const down = async () => Promise.reject(new Error('catalogue_unavailable'))

  const catalogue = { categoryMappings: down } as unknown as CatalogueClient
  const { user } = show({ onChange, status: 'Choose a mapping.' }, { catalogue })
  expect(
    await screen.findByText(
      'Choose a mapping. InvenTree can’t be read, so only this batch’s mappings are listed.',
    ),
  ).toBeVisible()
  await pickOption(user, 'Mapping', DRAFTED.label)
  expect(onChange).toHaveBeenCalledExactlyOnceWith(DRAFTED.value)
})

test.each<[string, CaptureObservationDto | null, string]>([
  ['can’t be read', null, 'could not be read into this batch'],
  [
    'maps another template by now',
    mappingObservation({ ...own, template: '402' }, batch),
    'now maps another category or template',
  ],
])('one that %s leaves the earlier choice', async (_name, answer, reason) => {
  const onChange = vi.fn()
  const { user } = show({ onChange }, { read: async () => answer })
  await pickOption(user, 'Mapping', OPTION)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    `“Category 81 / template 401” ${reason}. The earlier choice is kept.`,
  )
  expect(onChange).not.toHaveBeenCalled()
})

test('a choice made while one is read stands, and the late read doesn’t', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const onChange = vi.fn()
  const onReading = vi.fn()
  const { user } = show({ onChange, onReading }, { read: () => slow.promise })
  await pickOption(user, 'Mapping', OPTION)
  expect(onReading.mock.calls).toEqual([[true]])
  await pickOption(user, 'Mapping', DRAFTED.label)
  expect(onReading.mock.calls).toEqual([[true], [false]])
  await act(async () => slow.resolve(mappingObservation(own, batch)))
  expect(onChange.mock.calls).toEqual([[DRAFTED.value]])
})

test('a read for an earlier pair ends with its picker', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const onChange = vi.fn()
  const onReading = vi.fn()

  let turnTo: (template: string) => void = () => {}

  function Form({ shown }: { shown: CaptureSnapshotDto }) {
    const [template, setTemplate] = useState('401')
    turnTo = setTemplate
    return <div key={template}>{field(shown, { template, onChange, onReading })}</div>
  }

  const { user } = renderGaining((shown) => <Form shown={shown} />, {
    batch,
    mappings,
    read: () => slow.promise,
  })
  await pickOption(user, 'Mapping', OPTION)
  act(() => turnTo('402'))
  expect(onReading.mock.calls).toEqual([[true], [false]])
  await act(async () => slow.resolve(mappingObservation(own, batch)))
  expect(onChange).not.toHaveBeenCalled()
})

test('a choice that isn’t for the pair any more says so, and InvenTree’s is offered instead', async () => {
  show({ value: id(906) })
  expect(screen.getByRole('alert')).toHaveTextContent('isn’t for this category and template now')
  expect(await screen.findByText(/Choose it from the list\.$/)).toBeVisible()
})
