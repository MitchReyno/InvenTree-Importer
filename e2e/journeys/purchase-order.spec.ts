import { expect, test } from '@playwright/test'
import { seeds } from '../support/seeds.ts'

test('a batch asks for a purchase order, which its lot is received on', async ({ page }) => {
  test.setTimeout(120_000)
  // TODO(#787): one seeded batch per run, so a repeat or retry opens an applied batch.
  const { order_batch_id: batch } = await seeds()

  await page.goto(`/#${batch}/capture`)
  const order = page.getByRole('group', { name: 'Purchase order' })
  const saved = page.waitForResponse((response) =>
    response.url().endsWith(`/batches/${batch}/edits`),
  )
  await order.getByRole('checkbox', { name: 'Create a purchase order in InvenTree' }).check()
  await expect(order.getByRole('radio', { name: /^Receive/ })).toBeChecked()
  expect((await saved).ok()).toBe(true)

  await page.goto(`/#${batch}/review/lots`)
  await page.getByRole('button', { name: 'Show Packet A' }).click()
  await page.getByRole('button', { name: /^Mark reviewed/ }).click()

  await page.goto(`/#${batch}/changes/ready`)
  await expect(page.getByRole('checkbox', { name: 'Packet A' })).toBeChecked()
  await page.getByRole('button', { name: 'Show what will change' }).click()
  const planned = page.getByRole('region', { name: 'Purchase order', exact: true })
  await expect(planned).toContainText('Mouser')
  await expect(page.getByRole('region', { name: 'Order lines, 1' })).toContainText('M-29')
  // Packet B is still to come, so the order stays open.
  await expect(planned.getByRole('checkbox', { name: 'This finishes the order' })).not.toBeChecked()
  await page.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }).click()
  await page.getByRole('button', { name: 'Queue supervised apply' }).click()

  // The manual runner makes the order in the owned inventory fake and receives the lot on it.
  await expect(page.getByRole('region', { name: 'Outcome' })).toContainText(
    /\b1 stock items? added/,
    { timeout: 60_000 },
  )
  await expect(page.getByRole('link', { name: /^PO-\d+$/ })).toBeVisible()
  await expect(page.getByText(/^Placed when last read/)).toBeVisible()
})
