import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { PurchaseOrderSettings } from './PurchaseOrderSettings'

type Props = Parameters<typeof PurchaseOrderSettings>[0]

const ORDER = {
  draft_id: 'd0000000-0000-4000-8000-000000000001',
  enabled: true,
  receiving: 'receive',
  missing_sku: 'link',
} as const

function setup(facts: Partial<Props> = {}) {
  const props: Props = {
    batchId: 'batch-1',
    order: { reference: { mode: 'manual', value: 'R-7' }, purchase_date: { mode: 'auto' } },
    orderNote: null,
    purchaseOrder: ORDER,
    held: null,
    needsSupplier: false,
    problems: {},
    refusal: null,
    disabled: false,
    onEnabled: vi.fn(),
    onChoice: vi.fn(),
    onOrder: vi.fn(),
    onNote: vi.fn(),
    ...facts,
  }
  render(<PurchaseOrderSettings {...props} />)
  return props
}

test('while off, only the switch shows', async () => {
  const { onEnabled } = setup({ purchaseOrder: { ...ORDER, enabled: false }, needsSupplier: true })
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.queryByText(/needs a supplier/)).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: /^Create a purchase order/ }))
  expect(onEnabled).toHaveBeenCalledWith(true)
})

test('typing a number waits, and choosing another kind doesn’t', async () => {
  const { onOrder } = setup()
  await userEvent.click(screen.getByRole('button', { name: /^Order number/ }))
  await userEvent.type(screen.getByDisplayValue('R-7'), '1')
  expect(onOrder).toHaveBeenLastCalledWith(
    expect.objectContaining({ reference: { mode: 'manual', value: 'R-71' } }),
    true,
  )
  await userEvent.click(screen.getByRole('radio', { name: 'None' }))
  expect(onOrder).toHaveBeenLastCalledWith(
    expect.objectContaining({ reference: { mode: 'none' } }),
    false,
  )
})

test('a problem shows with its field, and a refusal under the switch', () => {
  setup({ problems: { number: 'Too long' }, refusal: 'The batch keeps PO-0012.' })
  expect(screen.getByText('Too long')).toBeVisible()
  expect(screen.getByText('The batch keeps PO-0012.')).toHaveRole('alert')
})

test('nothing can be changed while the settings can’t be', () => {
  setup({ disabled: true })
  for (const control of [...screen.getAllByRole('radio'), ...screen.getAllByRole('checkbox')]) {
    expect(control).toBeDisabled()
  }
})
