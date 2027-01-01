import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { PurchaseOrderPreview } from './PurchaseOrderPreview'

const typed = (value: string) => ({ mode: 'manual' as const, value })

const order = { reference: typed('PO-12'), purchase_date: typed('2026-11-02') }

test('the kept order shows on request, with nothing that can be changed', async () => {
  render(<PurchaseOrderPreview order={order} orderNote="Two parcels" targetKnown />)
  expect(screen.getByRole('checkbox')).toHaveAttribute('aria-disabled', 'true')
  expect(screen.queryByText('PO-12')).toBeNull()

  const toggle = screen.getByRole('button', { name: 'Show purchase order preview' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)
  expect(screen.getByRole('button', { name: /^Order number .*PO-12$/ })).toBeDisabled()
  expect(screen.getByRole('button', { name: /^Purchase date .*2026-11-02$/ })).toBeDisabled()
  expect(screen.getByDisplayValue('Two parcels')).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Hide purchase order preview' }))
  expect(screen.queryByText('PO-12')).toBeNull()
})

test('the page doesn’t say that no order can be made before the server has answered', () => {
  const { rerender } = render(
    <PurchaseOrderPreview order={order} orderNote={null} targetKnown={false} />,
  )
  const toggle = screen.getByRole('checkbox', { name: 'Create a purchase order in InvenTree' })
  expect(toggle).toHaveAccessibleDescription(/doesn’t know yet/)
  rerender(<PurchaseOrderPreview order={order} orderNote={null} targetKnown />)
  expect(toggle).toHaveAccessibleDescription(/isn’t set up to make purchase orders/)
})
