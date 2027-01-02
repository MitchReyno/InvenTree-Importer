import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { BatchDefaultsDto, CatalogueModelDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { BatchDefaultsClient, CatalogueClient } from '#/catalogue/types'
import { deferred } from '#/test/deferred'
import { pickerText, pickOption } from '#/test/picker'
import { fixtureScope, render } from '#/test/render'
import { BatchDefaultsForm } from './BatchDefaultsForm'

const loaded: BatchDefaultsDto = {
  revision: '3',
  location: { pk: '11', label: 'Drawer 4', status: 'found' },
  supplier: { pk: '7', label: 'Mouser Electronics', status: 'found' },
}
const newer: BatchDefaultsDto = { ...loaded, revision: '5', location: null }

/** InvenTree's own suppliers, as the pickers read them. */
const catalogue = {
  candidatesAll: async (model: CatalogueModelDto) => ({
    model,
    target_context_id: fixtureScope.targetContextId,
    candidates: [
      {
        kind: 'supplier',
        pk: '7',
        name: 'Mouser Electronics',
        description: '',
        manufacturer: false,
      },
    ],
    coverage: { loaded: 1, total: 1, truncated: false },
  }),
} as unknown as CatalogueClient

function show(client: Partial<BatchDefaultsClient> = {}) {
  const save = vi.fn(async () => ({ ...loaded, revision: '4', supplier: null }))
  const read = vi.fn(async () => newer)
  const onDirtyChange = vi.fn()
  const onLoaded = vi.fn((saved: BatchDefaultsDto) => saved)
  const calls = { save, read, ...client } as unknown as BatchDefaultsClient & { save: typeof save }

  const form = (current: BatchDefaultsDto) => (
    <BatchDefaultsForm
      client={calls}
      loaded={current}
      onLoaded={onLoaded}
      onDirtyChange={onDirtyChange}
    />
  )

  const view = render(form(loaded), { clients: { catalogue } })

  return {
    save,
    onDirtyChange,
    onLoaded,
    unmount: view.unmount,
    reread: (next: BatchDefaultsDto) => view.rerender(form(next)),
  }
}

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

const refuse = (status: number, code: string) => ({
  save: vi.fn(async () => {
    throw new IntakeRequestError(status, code)
  }),
})

test('a change is saved whole, over the revision it was made on', async () => {
  const { save, onDirtyChange, onLoaded, reread } = show()
  await press('No supplier')
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  // Read again meanwhile: the edit stays on what it was made over.
  reread(newer)
  expect(pickerText('Default location')).toContain('Drawer 4')
  await press('Save')

  expect(save.mock.calls).toEqual([
    [{ expected_revision: '3', location_pk: '11', supplier_pk: null }],
  ])
  expect(onLoaded).toHaveBeenCalledExactlyOnceWith({ ...loaded, revision: '4', supplier: null })
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(screen.getByRole('status')).toHaveTextContent('Batches created from now on')
})

test('until it is edited, the form follows the newest read', () => {
  const { reread } = show()
  reread(newer)
  expect(pickerText('Default location')).not.toContain('Drawer 4')
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
})

test.each([
  [422, 'batch_default_not_found', /isn't in InvenTree any more/],
  [503, 'catalogue_unavailable', /couldn't be checked, so nothing was saved/],
])('a %i %s keeps the choice, to change or save again', async (status, code, words) => {
  const client = refuse(status, code)
  const { onDirtyChange } = show(client)
  await press('No supplier')
  await press('Save')
  expect(await screen.findByRole('alert')).toHaveTextContent(words)
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await press('Save')
  expect(client.save).toHaveBeenCalledTimes(2)
})

test('a conflict waits for a Reload, whatever is chosen meanwhile', async () => {
  const client = refuse(412, 'revision_conflict')
  const { onDirtyChange, onLoaded } = show(client)
  await press('No supplier')
  await press('Save')
  expect(await screen.findByRole('alert')).toHaveTextContent('changed in another tab')
  await press('No default location')
  await press('Save')
  expect(client.save).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert')).toBeVisible()

  await press('Reload')
  expect(onLoaded).toHaveBeenCalledExactlyOnceWith(newer)
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a Reload that fails keeps the choice, which can still be dropped', async () => {
  const { onDirtyChange } = show({
    save: vi.fn(async () => {
      throw new Error('lost')
    }),
    read: vi.fn(async () => {
      throw new Error('down')
    }),
  })
  await press('No supplier')
  await press('Save')
  await press('Reload')
  expect(await screen.findByText(/couldn’t be loaded/)).toBeVisible()
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await press('Discard my edit')
  expect(pickerText('Default supplier')).toContain('Mouser Electronics')
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('a save that lands after leaving changes nothing here', async () => {
  const saving = deferred<BatchDefaultsDto>()
  const { onDirtyChange, onLoaded, unmount } = show({ save: vi.fn(() => saving.promise) })
  await press('No supplier')
  await press('Save')
  unmount()
  // Leaving drops the edit, so the page's guard goes with it.
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await act(async () => saving.resolve(newer))
  expect(onLoaded).not.toHaveBeenCalled()
})

test('a choice undone back to what is saved is no longer unsaved', async () => {
  const { onDirtyChange } = show()
  await press('No supplier')
  expect(screen.getByRole('button', { name: 'Save' })).toBeVisible()
  await pickOption(userEvent.setup(), 'Default supplier', /Mouser Electronics/)
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
})

test('with a choice open, a saved record’s state is the newest read’s, not the one chosen over', async () => {
  const { reread } = show()
  const location = { pk: '11', label: null, status: 'not_found' as const }
  reread({ ...loaded, location })
  expect(screen.getByText(/location wasn't found in InvenTree/)).toBeVisible()
  await press('No supplier')
  expect(screen.getByText(/location wasn't found in InvenTree/)).toBeVisible()

  reread(loaded)
  expect(screen.queryByText(/wasn't found in InvenTree/)).toBeNull()
  expect(pickerText('Default location')).toContain('Drawer 4')
  // Replaced by another save, it is no longer what new batches start with.
  reread({ ...loaded, location })
  reread({ ...newer, location: { pk: '12', label: 'Drawer 5', status: 'found' } })
  expect(screen.queryByText(/wasn't found in InvenTree/)).toBeNull()
})
