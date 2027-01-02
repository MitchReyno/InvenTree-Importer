import { useState } from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { captureSnapshot, nextCapture } from '@invimport/contracts/testing'
import type { CatalogueClient } from '#/catalogue/types'
import { deferred } from '#/test/deferred'
import { partBatch } from '#/test/existing-part'
import { maker, readId, renderGaining } from '#/test/inventree-picks'
import { picker, pickOption } from '#/test/picker'
import { fixtureScope, render } from '#/test/render'
import { CataloguePicker } from './CataloguePicker'
import { recordCatalogue } from './fixtures/record-catalogue'

const empty: CaptureSnapshotDto = { ...partBatch, parts: [], lots: [], observations: [] }
const nexperia = maker('701', 'Nexperia')

const option = (value: string, name: string) => ({
  value,
  known: [{ name }],
  label: name,
  disabled: false,
})

function show(
  props: Partial<Parameters<typeof CataloguePicker>[0]> = {},
  catalogue?: CatalogueClient,
) {
  const onChange = vi.fn()
  const onReselect = vi.fn()
  const view = renderGaining(
    (batch) => (
      <CataloguePicker
        batch={batch}
        model="manufacturer"
        reads="company"
        noun="manufacturers"
        label="Maker"
        placeholder="Search"
        value="own"
        disabled={false}
        list={(records) => ({
          held: [option('own', 'Vishay')],
          found: records.map((record) => ({ ...option('inventree:701', record.name), record })),
        })}
        unfit={() => null}
        onChange={onChange}
        onReselect={onReselect}
        {...props}
      />
    ),
    { batch: empty, inventree: [nexperia], catalogue },
  )
  return { ...view, onChange, onReselect }
}

it('tells a pick of the choice already shown apart from a change', async () => {
  const { user, onChange, onReselect } = show()
  await pickOption(user, 'Maker', 'Vishay')
  expect(onReselect).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

it('gives the observation with the value it just read', async () => {
  const { user, onChange } = show()
  await pickOption(user, 'Maker', 'Nexperia')
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    readId('701'),
    expect.objectContaining({ pk: '701', label: 'Nexperia' }),
  )
})

it('keeps the earlier choice when the caller refuses what was read', async () => {
  const { user, onChange } = show({ unfit: ({ label }) => `is not ${label.toLowerCase()} now` })
  await pickOption(user, 'Maker', 'Nexperia')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '“Nexperia” is not nexperia now. The earlier choice is kept.',
  )
  expect(onChange).not.toHaveBeenCalled()
})

it('shows the form’s own message with the search’s, not in place of it', async () => {
  const down = async () => Promise.reject(new Error('catalogue_unavailable'))

  const catalogue = { candidates: down, search: down } as unknown as CatalogueClient
  const { user } = show({ status: 'Choose a manufacturer.' }, catalogue)
  await user.click(picker('Maker'))
  expect(
    await screen.findByText(/^Choose a manufacturer\. InvenTree can’t be searched/),
  ).toBeVisible()
})

it('shows the form’s own message, and asks InvenTree nothing while disabled', async () => {
  show({ disabled: true, status: 'Choose a manufacturer.' })
  expect(screen.getByText('Choose a manufacturer.')).toBeVisible()
  expect(picker('Maker')).toBeDisabled()
})

it('says a pick is being read from the click, over what the form showed then', async () => {
  const told: string[] = []

  let replace: (batch: CaptureSnapshotDto) => void = () => {}

  const first = captureSnapshot({ target_context_id: fixtureScope.targetContextId })

  function Form() {
    const [batch, setBatch] = useState(first)
    replace = setBatch
    return (
      <CataloguePicker
        batch={batch}
        model="manufacturer"
        reads="company"
        noun="manufacturers"
        label="Maker"
        placeholder="Search"
        value=""
        disabled={false}
        list={(records) => ({
          held: [],
          found: records.map((record) => ({ ...option('inventree:701', record.name), record })),
        })}
        unfit={() => null}
        onReading={(now) => told.push(`${now} at ${batch.revision}`)}
        onChange={vi.fn()}
      />
    )
  }

  const slow = deferred<CaptureObservationDto | null>()
  render(<Form />, {
    clients: { catalogue: recordCatalogue([nexperia], first) },
    commands: { observe: () => slow.promise },
  })
  await userEvent.click(picker('Maker'))
  const found = await screen.findByRole('option', { name: 'Nexperia' })
  // The newer batch arrives with the click, before the page is drawn again.
  act(() => {
    fireEvent.click(found)
    replace(nextCapture(first, { events: 1, batch: 1 }))
  })
  expect(told).toEqual([`true at ${first.revision}`])
  await act(async () => slow.resolve(null))
  expect(told).toHaveLength(2)
  expect(told[1]).toMatch(/^false/)
})

it('ends a read whose picker goes in the render that began it', async () => {
  const onReading = vi.fn()

  let close: () => void = () => {}

  function Form() {
    const [open, setOpen] = useState(true)
    close = () => setOpen(false)
    return (
      open && (
        <CataloguePicker
          batch={empty}
          model="manufacturer"
          reads="company"
          noun="manufacturers"
          label="Maker"
          placeholder="Search"
          value=""
          disabled={false}
          list={(records) => ({
            held: [],
            found: records.map((record) => ({ ...option('inventree:701', record.name), record })),
          })}
          unfit={() => null}
          onReading={onReading}
          onChange={vi.fn()}
        />
      )
    )
  }

  render(<Form />, {
    clients: { catalogue: recordCatalogue([nexperia], empty) },
    commands: { observe: () => new Promise(() => {}) },
  })
  await userEvent.click(picker('Maker'))
  const found = await screen.findByRole('option', { name: 'Nexperia' })
  act(() => {
    fireEvent.click(found)
    close()
  })
  expect(onReading.mock.calls).toEqual([[true], [false]])
})
