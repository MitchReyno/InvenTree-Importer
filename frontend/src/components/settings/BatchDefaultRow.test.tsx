import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { BatchDefaultRecordDto, CatalogueModelDto } from '@invimport/contracts'
import type { CatalogueClient } from '#/catalogue/types'
import { picker, pickerText, pickOption } from '#/test/picker'
import { fixtureScope, render } from '#/test/render'
import { BatchDefaultRow } from './BatchDefaultRow'

const mouser = {
  kind: 'supplier' as const,
  pk: '7',
  name: 'Mouser Electronics',
  description: '',
  manufacturer: false,
}

function show(value: BatchDefaultRecordDto | null, busy = false, savedNow = true) {
  const onChoose = vi.fn()
  const candidatesAll = vi.fn(async (model: CatalogueModelDto) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    candidates: [mouser],
    coverage: { loaded: 1, total: 1, truncated: false },
  }))
  render(
    <BatchDefaultRow
      field="supplier"
      model="supplier"
      label="Default supplier"
      help="New batches start with it."
      clearLabel="No default supplier"
      value={value}
      savedNow={savedNow}
      busy={busy}
      onChoose={onChoose}
    />,
    { clients: { catalogue: { candidatesAll } as unknown as CatalogueClient } },
  )

  return { onChoose, candidatesAll }
}

const clear = () => screen.queryByRole('button', { name: 'No default supplier' })

test('InvenTree is asked for suppliers once the picker opens, and one is chosen', async () => {
  const { onChoose, candidatesAll } = show(null)
  expect(candidatesAll).not.toHaveBeenCalled()
  expect(clear()).toBeNull()
  await pickOption(userEvent.setup(), 'Default supplier', /Mouser Electronics/)
  expect(candidatesAll).toHaveBeenCalledExactlyOnceWith('supplier')
  expect(onChoose.mock.calls).toEqual([
    ['supplier', { pk: '7', label: 'Mouser Electronics', status: 'found' }],
  ])
})

test('a saved supplier can be cleared', async () => {
  const { onChoose } = show({ pk: '7', label: 'Mouser Electronics', status: 'found' })
  expect(pickerText('Default supplier')).toContain('Mouser Electronics')
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(clear()!)
  expect(onChoose.mock.calls).toEqual([['supplier', null]])
})

test.each([
  [
    'not_found',
    'Not found',
    "This supplier wasn't found in InvenTree, so new batches start without it.",
  ],
  ['unavailable', 'Not checked', "InvenTree couldn't be checked for this supplier just now."],
] as const)('a saved supplier that is %s says what that means', (status, shown, note) => {
  show({ pk: '9', label: null, status })
  expect(pickerText('Default supplier')).toContain(shown)
  expect(screen.getByText(note)).toBeVisible()
})

test('nothing can be chosen or cleared during a save', () => {
  show({ pk: '7', label: 'Mouser Electronics', status: 'found' }, true)
  expect(picker('Default supplier')).toBeDisabled()
  expect(clear()).toBeDisabled()
})

test('a saved supplier another save may have replaced isn’t said to be missing', () => {
  show({ pk: '9', label: null, status: 'not_found' }, false, false)
  expect(pickerText('Default supplier')).toContain('Saved supplier')
  expect(screen.queryByRole('status')).toBeNull()
})
