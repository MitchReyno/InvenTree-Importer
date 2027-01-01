import { screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'
import { partBatch } from '#/test/existing-part'
import { maker, readId, renderGaining } from '#/test/inventree-picks'
import { picker, pickOption } from '#/test/picker'
import { CataloguePicker } from './CataloguePicker'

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
