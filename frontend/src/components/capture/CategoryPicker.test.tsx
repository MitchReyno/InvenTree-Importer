import { useState } from 'react'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'
import type { CaptureObserve } from '#/capture/types'
import { category, categoryCatalogue } from '#/components/capture/fixtures/category-catalogue'
import { deferred } from '#/test/deferred'
import { IDENTITY_IDS, identityBatch, identityId } from '#/test/identity-batch'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { fixtureScope, render } from '#/test/render'
import { CategoryPicker } from './CategoryPicker'

const leds = identityBatch()
const empty: CaptureSnapshotDto = { ...leds, observations: [] }

const tree = [
  category('12', 'ICs/Memory'),
  category('34', 'Modules/Memory'),
  category('5', 'ICs', true),
]

const observationOf = (pk: string, path: string): CaptureObservationDto => ({
  id: identityId(Number(pk) + 2000),
  model: 'category',
  pk,
  target_context_id: leds.target_context_id,
  label: path.split('/').at(-1)!,
  path,
  observed_at: '2026-12-01T00:00:00.000Z',
  mapping: { kind: 'category' },
})

const readAs: CaptureObserve = async (_model, pk) =>
  observationOf(pk, tree.find((item) => item.pk === pk)!.path)

type Setup = Partial<Parameters<typeof CategoryPicker>[0]> & {
  catalogue?: CatalogueClient
  read?: CaptureObserve
}

/** The picker over a batch that gains each category read, as `Batch` keeps it. */
function show({
  batch: first = empty,
  catalogue = categoryCatalogue(tree, fixtureScope.targetContextId),
  read = readAs,
  ...props
}: Setup = {}) {
  const onChange = vi.fn<(value: string) => void>()
  const onReading = vi.fn<(reading: boolean) => void>()

  let gained: (observation: CaptureObservationDto) => void = () => {}

  const observe = vi.fn<CaptureObserve>(async (model, pk) => {
    const observation = await read(model, pk)
    if (observation) {
      gained(observation)
    }
    return observation
  })

  function Form() {
    const [batch, setBatch] = useState(first)
    const [value, setValue] = useState(props.value ?? '')
    gained = (observation) =>
      setBatch((now) => ({ ...now, observations: [...now.observations, observation] }))
    return (
      <CategoryPicker
        batch={batch}
        label="Category"
        use="part"
        clearable
        placeholder="Search"
        disabled={false}
        onReading={onReading}
        {...props}
        value={value}
        onChange={(next) => {
          onChange(next)
          setValue(next)
        }}
      />
    )
  }

  const view = render(<Form />, { clients: { catalogue }, commands: { observe } })
  return { user: userEvent.setup(), onChange, onReading, observe, unmount: view.unmount }
}

describe('CategoryPicker', () => {
  it('reads InvenTree’s category into a batch with none, then chooses it', async () => {
    const { user, onChange, observe } = show()
    await pickOption(user, 'Category', 'Memory · Modules/Memory · #34')
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      'category',
      '34',
      undefined,
      expect.any(Function),
    )
    expect(onChange).toHaveBeenCalledExactlyOnceWith(identityId(2034))
    expect(pickerText('Category')).toBe('Memory · Modules/Memory')
  })

  it('finds one by a typed ID or a word of its path', async () => {
    const { user } = show()
    await user.type(picker('Category'), '12')
    await waitFor(() => expect(listedOptions()).toEqual(['Memory · ICs/Memory · #12']))
    await user.clear(picker('Category'))
    await user.type(picker('Category'), 'modules')
    await waitFor(() => expect(listedOptions()).toEqual(['Memory · Modules/Memory · #34']))
  })

  it.each([
    ['whose description', 'LEDs', 'Optoelectronics/LEDs', 'lamps'],
    ['whose path, unknown when it was read,', 'LEDs', 'Optoelectronics/LEDs', 'optoelectronics'],
  ])('still lists the batch’s own %s InvenTree matched', async (_what, own, path, typed) => {
    const found = { ...category('81', path), description: 'Indicator lamps' }
    const { user } = show({
      batch: leds,
      catalogue: categoryCatalogue([found], fixtureScope.targetContextId),
    })
    await user.type(picker('Category'), typed)
    await waitFor(() => expect(listedOptions()).toEqual([own]))
  })

  it('Enter takes the category typed in full, not a near spelling the batch holds', async () => {
    const batch = { ...empty, observations: [observationOf('56', 'Passives/Resistors')] }
    const found = [category('56', 'Passives/Resistors'), category('78', 'Discretes/Transistors')]
    const { user, observe } = show({
      batch,
      catalogue: categoryCatalogue(found, fixtureScope.targetContextId),
      read: async () => observationOf('78', 'Discretes/Transistors'),
    })
    await user.type(picker('Category'), 'Transistors')
    await screen.findByRole('option', { name: /#78/ })
    await user.keyboard('{Enter}')
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      'category',
      '78',
      undefined,
      expect.any(Function),
    )
  })

  it('Enter takes the category the keys reached when InvenTree answers just before it', async () => {
    const answer = deferred<void>()
    const catalogue = categoryCatalogue(
      [...tree, category('9', 'Memory')],
      fixtureScope.targetContextId,
    )
    const search = vi.fn<typeof catalogue.search>(async (...asked) => {
      await answer.promise
      return catalogue.search(...asked)
    })
    const { user, observe } = show({
      catalogue: {
        ...catalogue,
        // #9 was made after the list was read, so only the search finds it: the server reads
        // InvenTree for each (`candidates` and `search`, intake-server/src/capture/catalogue.ts).
        candidates: categoryCatalogue(tree, fixtureScope.targetContextId).candidates,
        search,
      },
    })
    await user.click(picker('Category'))
    await screen.findByRole('option', { name: /#34/ })
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    fireEvent.change(picker('Category'), { target: { value: 'memory' } })
    fireEvent.keyDown(picker('Category'), { key: 'ArrowDown' })
    await act(() => vi.advanceTimersByTimeAsync(250))
    expect(search).toHaveBeenCalled()
    answer.resolve()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(listedOptions()[0]).toBe('Memory · #9')
    fireEvent.keyDown(picker('Category'), { key: 'Enter' })
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      'category',
      '34',
      undefined,
      expect.any(Function),
    )
  })

  it('keeps the earlier choice when the category read holds only subcategories by now', async () => {
    const { user, onChange } = show({
      read: async () => ({ ...observationOf('12', 'ICs/Memory'), structural: true }),
    })
    await pickOption(user, 'Category', /#12/)
    expect(await screen.findByRole('alert')).toHaveTextContent('“Memory” now holds only')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('says a pick is being read until it is, or the picker goes', async () => {
    const slow = deferred<CaptureObservationDto | null>()
    const { user, onReading, unmount } = show({ read: () => slow.promise })
    await pickOption(user, 'Category', /#12/)
    expect(onReading.mock.calls).toEqual([[true]])
    unmount()
    expect(onReading.mock.calls).toEqual([[true], [false]])
  })

  it('chooses the batch’s own without reading it again', async () => {
    const catalogue = categoryCatalogue(
      [...tree, category('81', 'Opto/LEDs')],
      fixtureScope.targetContextId,
    )
    const { user, onChange, observe } = show({ batch: leds, catalogue })
    await user.click(picker('Category'))
    await screen.findByRole('option', { name: /#12/ })
    expect(listedOptions().filter((option) => option?.startsWith('LEDs'))).toEqual(['LEDs'])
    await user.click(screen.getByRole('option', { name: 'LEDs' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(IDENTITY_IDS.category)
    expect(observe).not.toHaveBeenCalled()
  })

  it('keeps the earlier choice when the read fails, and says so', async () => {
    const { user, onChange } = show({
      batch: leds,
      value: IDENTITY_IDS.category,
      read: async () => null,
    })
    await pickOption(user, 'Category', /#12/)
    expect(await screen.findByRole('alert')).toHaveTextContent('“Memory” could not be read')
    expect(onChange).not.toHaveBeenCalled()
    expect(pickerText('Category')).toBe('LEDs')
  })

  it('a later choice stands when an earlier read finishes after it', async () => {
    const slow = deferred<CaptureObservationDto | null>()
    const { user, onChange } = show({ batch: leds, read: () => slow.promise })
    await pickOption(user, 'Category', /#12/)
    expect(screen.getByText('Reading “Memory” into this batch…')).toBeVisible()
    await pickOption(user, 'Category', 'LEDs')
    await act(async () => slow.resolve(observationOf('12', 'ICs/Memory')))
    expect(onChange.mock.calls).toEqual([[IDENTITY_IDS.category]])
    expect(pickerText('Category')).toBe('LEDs')
  })

  it('lists a parent-only category for a Part but does not take it', async () => {
    const { user, observe } = show()
    await user.click(picker('Category'))
    const option = await screen.findByRole('option', { name: /holds only subcategories/ })
    expect(option).toHaveAttribute('aria-disabled', 'true')
    await user.click(option)
    expect(observe).not.toHaveBeenCalled()
  })

  it('takes a parent-only category for a new category’s parent', async () => {
    const { user, onChange } = show({ use: 'parent' })
    await pickOption(user, 'Category', 'ICs · #5')
    expect(onChange).toHaveBeenCalledExactlyOnceWith(identityId(2005))
  })

  it('still offers the batch’s own when InvenTree can’t be searched, and says so', async () => {
    const catalogue = {
      ...categoryCatalogue(tree, fixtureScope.targetContextId),
      candidates: async () => {
        throw new Error('catalogue_unavailable')
      },
    }
    const { user, onChange } = show({ batch: leds, catalogue })
    await user.click(picker('Category'))
    expect(await screen.findByText(/InvenTree can’t be searched/)).toBeVisible()
    await user.type(picker('Category'), 'relay')
    expect(screen.getByText('No match in this batch’s categories')).toBeVisible()
    await user.clear(picker('Category'))
    await user.click(screen.getByRole('option', { name: 'LEDs' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(IDENTITY_IDS.category)
  })
})
