import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { PurchaseOrderPreview } from './PurchaseOrderPreview'

test('the kept order shows on request, with nothing that can be changed', async () => {
  const typed = (value: string) => ({ mode: 'manual' as const, value })

  const order = { reference: typed('PO-12'), purchase_date: typed('2026-11-02') }
  render(<PurchaseOrderPreview order={order} orderNote="Two parcels" />)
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
