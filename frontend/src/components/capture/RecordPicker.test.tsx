import { useState } from 'react'
import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'
import { companyChoices } from '#/records/company-choices'
import { templateChoices } from '#/records/catalogue-drafts'
import { deferred } from '#/test/deferred'
import { partBatch } from '#/test/existing-part'
import {
  maker,
  observationOf,
  readId,
  renderGaining,
  supplier,
  template,
} from '#/test/inventree-picks'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { ref } from '#/test/records-stage'
import { fixtureScope } from '#/test/render'
import { recordCatalogue } from './fixtures/record-catalogue'
import { RecordPicker } from './RecordPicker'

const empty: CaptureSnapshotDto = {
  ...partBatch,
  parts: [],
  lots: [],
  observations: [],
  catalogue_drafts: [],
}
const nexperia = maker('12345', 'Nexperia')
const inventree = [
  nexperia,
  maker('12346', 'Nexperia Labs', true),
  supplier('12347', 'Mouser Electronics'),
  template('401', 'Tolerance', '%'),
]

type Given = Partial<Parameters<typeof RecordPicker>[0]> &
  Omit<Parameters<typeof renderGaining>[1], 'batch'>

function show({ batch = empty, catalogue, read, kind = 'manufacturer', ...props }: Given = {}) {
  const onChange = vi.fn<(value: string, read?: CaptureObservationDto) => void>()
  const onReading = vi.fn<(reading: boolean) => void>()

  function Form({ shown }: { shown: CaptureSnapshotDto }) {
    const [value, setValue] = useState(props.value ?? '')
    const choices =
      kind === 'parameter_template' ? templateChoices(shown) : companyChoices(shown, kind)
    return (
      <RecordPicker
        batch={shown}
        kind={kind}
        label="Record"
        clearable
        placeholder="Search"
        disabled={false}
        onReading={onReading}
        choices={choices}
        {...props}
        value={value}
        onChange={(next, observation) => {
          onChange(next, observation)
          setValue(next)
        }}
      />
    )
  }

  const view = renderGaining((shown) => <Form shown={shown} />, {
    batch,
    inventree,
    catalogue,
    read,
  })
  return { ...view, onChange, onReading }
}

describe('RecordPicker', () => {
  it('finds a manufacturer in a batch with none, and reads it in when chosen', async () => {
    const { user, observe, onChange } = show()
    await user.type(picker('Record'), 'nexp')
    await waitFor(() =>
      expect(listedOptions()).toEqual(['Nexperia (#12345)', 'Nexperia Labs (#12346)']),
    )
    await user.keyboard('{Enter}')
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      'company',
      '12345',
      undefined,
      expect.any(Function),
    )
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      readId('12345'),
      observationOf(nexperia, empty),
    )
    expect(pickerText('Record')).toBe('Nexperia (#12345)')
  })

  it('finds a supplier by its exact ID', async () => {
    const { user } = show({ kind: 'supplier' })
    await user.type(picker('Record'), '12347')
    await waitFor(() => expect(listedOptions()).toEqual(['Mouser Electronics (#12347)']))
  })

  it('finds a company that is both in the other role too', async () => {
    const { user } = show({ kind: 'supplier' })
    await pickOption(user, 'Record', 'Nexperia Labs (#12346)')
    expect(pickerText('Record')).toBe('Nexperia Labs (#12346)')
  })

  it('names a template’s units, and reads it as a template', async () => {
    const { user, observe } = show({ kind: 'parameter_template' })
    await pickOption(user, 'Record', 'Tolerance · % (#401)')
    expect(observe).toHaveBeenCalledExactlyOnceWith(
      'parameter_template',
      '401',
      undefined,
      expect.any(Function),
    )
    expect(pickerText('Record')).toBe('Tolerance')
  })

  it('lists one the batch holds once, as its own, and doesn’t read it again', async () => {
    const batch = { ...empty, observations: [observationOf(nexperia, empty)] }
    const { user, observe, onChange } = show({ batch })
    await user.click(picker('Record'))
    await screen.findByRole('option', { name: 'Nexperia Labs (#12346)' })
    expect(listedOptions()).toEqual(['Not chosen', 'Nexperia (#12345)', 'Nexperia Labs (#12346)'])
    await user.click(screen.getByRole('option', { name: 'Nexperia (#12345)' }))
    expect(onChange.mock.calls).toEqual([[readId('12345'), undefined]])
    expect(observe).not.toHaveBeenCalled()
  })

  it('doesn’t offer one that can’t be the answer', async () => {
    const { user } = show({ exclude: ['12345'] })
    await user.click(picker('Record'))
    await screen.findByRole('option', { name: 'Nexperia Labs (#12346)' })
    expect(listedOptions()).toEqual(['Not chosen', 'Nexperia Labs (#12346)'])
  })

  it('says so when InvenTree can’t be searched, with the batch’s own still to choose', async () => {
    const down = async () => Promise.reject(new Error('unavailable'))

    const catalogue = { candidates: down, search: down } as unknown as CatalogueClient
    const { user, onChange } = show({ batch: partBatch, kind: 'supplier', catalogue })
    await user.click(picker('Record'))
    expect(
      await screen.findByText(
        'InvenTree can’t be searched, so only this batch’s suppliers are listed.',
      ),
    ).toBeVisible()
    await user.type(picker('Record'), 'digi')
    await user.keyboard('{Enter}')
    expect(onChange.mock.calls).toEqual([[ref(911, 'company').observation_id, undefined]])
  })

  it('doesn’t offer one InvenTree listed earlier that is no longer a manufacturer', async () => {
    const then = recordCatalogue(inventree, fixtureScope.targetContextId)
    const now = recordCatalogue([supplier('12345', 'Nexperia')], fixtureScope.targetContextId)
    const { user } = show({ catalogue: { ...then, search: now.search } })
    await user.click(picker('Record'))
    await screen.findByRole('option', { name: 'Nexperia (#12345)' })
    await user.type(picker('Record'), '12345')
    expect(await screen.findByText('No manufacturers match')).toBeVisible()
  })

  it('doesn’t offer the batch’s own once InvenTree has none to offer under its ID', async () => {
    const gone = recordCatalogue([], fixtureScope.targetContextId)
    const batch = { ...empty, observations: [observationOf(nexperia, empty)] }
    const { user } = show({ batch, catalogue: gone })
    await user.type(picker('Record'), '12345')
    expect(await screen.findByText('No manufacturers match')).toBeVisible()
  })

  it('keeps the choice made listed, whatever InvenTree says of its ID now', async () => {
    const gone = recordCatalogue([], fixtureScope.targetContextId)
    const search = vi.fn(gone.search)
    const batch = { ...empty, observations: [observationOf(nexperia, empty)] }
    const { user } = show({ batch, catalogue: { ...gone, search }, value: readId('12345') })
    await user.type(picker('Record'), '12345')
    await waitFor(() => expect(search).toHaveBeenCalled())
    await act(async () => {})
    expect(listedOptions()).toEqual(['Nexperia (#12345)'])
  })

  it('doesn’t list one again after its read was refused', async () => {
    const then = recordCatalogue(inventree, fixtureScope.targetContextId)
    const now = recordCatalogue([supplier('12345', 'Nexperia')], fixtureScope.targetContextId)
    const candidates = vi.fn(now.candidates).mockImplementationOnce(then.candidates)
    const { user } = show({
      catalogue: { ...now, candidates },
      read: async () => observationOf(supplier('12345', 'Nexperia'), empty),
    })
    await pickOption(user, 'Record', 'Nexperia (#12345)')
    expect(await screen.findByText(/isn’t a manufacturer now/)).toBeVisible()
    await user.click(picker('Record'))
    await waitFor(() => expect(candidates).toHaveBeenCalledTimes(2))
    expect(listedOptions()).toEqual(['Not chosen'])
  })

  it('says those already loaded are listed when loading them again fails', async () => {
    const loaded = recordCatalogue(inventree, fixtureScope.targetContextId)
    const candidates = vi
      .fn(loaded.candidates)
      .mockImplementationOnce(loaded.candidates)
      .mockRejectedValue(new Error('catalogue_unavailable'))
    const { user } = show({ catalogue: { ...loaded, candidates } })
    await user.click(picker('Record'))
    await screen.findByRole('option', { name: 'Nexperia (#12345)' })
    await user.keyboard('{Escape}')
    const later = Date.now() + 6 * 60_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    await user.click(picker('Record'))
    expect(
      await screen.findByText(
        'InvenTree can’t be searched, so only manufacturers already loaded are listed.',
      ),
    ).toBeVisible()
    expect(screen.getByRole('option', { name: 'Nexperia (#12345)' })).toBeVisible()
    clock.mockRestore()
  })

  it('says nothing of a failed list while a search InvenTree answered is shown', async () => {
    const list = deferred<never>()
    const catalogue = {
      ...recordCatalogue(inventree, fixtureScope.targetContextId),
      candidates: () => list.promise,
    }
    const { user } = show({ catalogue })
    await user.type(picker('Record'), 'labs')
    await screen.findByRole('option', { name: 'Nexperia Labs (#12346)' })
    await act(async () => list.reject(new Error('catalogue_unavailable')))
    expect(listedOptions()).toEqual(['Nexperia Labs (#12346)'])
    expect(screen.queryByText(/can’t be searched/)).toBeNull()
    await user.type(picker('Record'), 'x')
    expect(await screen.findByText(/InvenTree can’t be searched/)).toBeVisible()
    // The same text again isn't what InvenTree answered, which has failed since.
    await user.keyboard('{Backspace}')
    expect(screen.getByText(/InvenTree can’t be searched/)).toBeVisible()
  })

  it('says a search failed, with those already loaded still to choose', async () => {
    const catalogue = {
      ...recordCatalogue(inventree, fixtureScope.targetContextId),
      search: async () => Promise.reject(new Error('catalogue_unavailable')),
    }
    const { user } = show({ catalogue })
    await user.click(picker('Record'))
    await user.type(picker('Record'), 'nexp')
    expect(
      await screen.findByText(
        'InvenTree can’t be searched, so only manufacturers already loaded are listed.',
      ),
    ).toBeVisible()
    expect(listedOptions()).toEqual(['Nexperia (#12345)', 'Nexperia Labs (#12346)'])
  })

  it.each([
    ['it can’t be read', async () => null, '“Nexperia” could not be read into this batch.'],
    [
      'it is no longer a manufacturer',
      async () => observationOf(supplier('12345', 'Nexperia'), empty),
      '“Nexperia” isn’t a manufacturer now.',
    ],
  ])('keeps the earlier choice when %s, and says so', async (_when, read, told) => {
    const value = ref(909, 'company').observation_id
    const { user, onChange } = show({ batch: partBatch, value, read })
    await pickOption(user, 'Record', 'Nexperia (#12345)')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      `${told} The earlier choice is kept.`,
    )
    expect(onChange).not.toHaveBeenCalled()
    expect(pickerText('Record')).toBe('Yageo (#12)')
  })

  it('a later choice stands when an earlier read finishes after it', async () => {
    const slow = deferred<CaptureObservationDto | null>()
    const { user, onChange, onReading } = show({ batch: partBatch, read: () => slow.promise })
    await pickOption(user, 'Record', 'Nexperia (#12345)')
    expect(screen.getByText('Reading “Nexperia” into this batch…')).toBeVisible()
    expect(onReading.mock.calls).toEqual([[true]])
    await pickOption(user, 'Record', 'Vishay (#601)')
    await act(async () => slow.resolve(observationOf(nexperia, empty)))
    expect(onChange.mock.calls).toEqual([[ref(910, 'company').observation_id, undefined]])
    expect(onReading.mock.calls).toEqual([[true], [false]])
  })
})
