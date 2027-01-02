import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  effectiveSettingsIntent,
  type CapturePurchaseOrderDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { settingsSave, testId } from '@invimport/contracts/testing'
import { beforeAll, expect, test } from 'vitest'
import App from './App'
import { appServer, batchId, editedRead, fixture, warmUpBatchRoute } from './test/app-feature'
import { render } from './test/render'
import { savedSettings } from './test/saved-settings'

const SUPPLIER = testId('c', 1)
const KEEP = 'Keep my edits and save them over the newer version'

type Choices = { description: string; order: Partial<CapturePurchaseOrderDto> }

/** The batch once these are saved for its new supplier and its purchase order. */
function withSettings(read: CaptureSnapshotDto, { description, order }: Choices) {
  const value = { name: 'Rare Parts', description, also_manufacturer: false, logo: null }
  const change = settingsSave(read, {
    drafts: [{ draft_id: SUPPLIER, kind: 'company', value }],
    intent: {
      ...effectiveSettingsIntent(read),
      supplier: { absent: false, selection: { mode: 'draft', draft_id: SUPPLIER } },
      purchase_order: {
        draft_id: testId('d', 1),
        enabled: true,
        receiving: 'receive',
        missing_sku: 'link',
        ...order,
      },
    },
  })
  return editedRead(read, (saved) => savedSettings(saved, change, saved.revision))
}

const replaced = () =>
  within(screen.getByText('Keep my edits would replace what was saved since:'))
    .getAllByRole('listitem')
    .map((item) => item.textContent)

beforeAll(() => warmUpBatchRoute())

test('a page that holds its batch names what Keep my edits would replace, and asks again about anything newer', async () => {
  const user = userEvent.setup()
  const server = appServer()
  server.batch = withSettings(fixture, { description: '', order: {} })
  location.hash = batchId
  const view = render(<App />)
  const description = await screen.findByLabelText('Supplier description')

  await user.type(description, 'Mine')
  server.batch = withSettings(server.batch, {
    description: 'Theirs',
    order: { missing_sku: 'ask' },
  })
  await user.click(screen.getByRole('radio', { name: 'Only link their stock' }))
  const keep = await screen.findByRole('button', { name: KEEP })
  const order = [
    'Receiving: “Receive the lots on it” becomes “Only link their stock”',
    'Lots without a supplier part number: “Ask for the number” becomes “Link without a line”',
  ]
  await waitFor(() =>
    expect(replaced()).toEqual(['Supplier description: “Theirs” becomes “Mine”', ...order]),
  )
  expect(description).toHaveValue('Mine')

  server.batch = withSettings(server.batch, {
    description: 'Newer',
    order: { missing_sku: 'ask' },
  })
  await user.click(keep)
  await waitFor(() =>
    expect(replaced()).toEqual(['Supplier description: “Newer” becomes “Mine”', ...order]),
  )
  expect(server.accepted).toEqual([])

  await user.click(keep)
  await waitFor(() => expect(server.accepted).toHaveLength(1))
  expect(server.batch).toMatchObject({
    reference_drafts: [{ value: { description: 'Mine' } }],
    settings_intent: { value: { purchase_order: { receiving: 'link', missing_sku: 'link' } } },
  })
  await waitFor(() => expect(screen.queryByRole('button', { name: KEEP })).toBeNull())
  view.unmount()
})
