import { expect, test } from '@playwright/test'

import { seeds } from '../support/seeds.ts'

test('a reviewed lot is approved and added to the inventory', async ({ page }) => {
  test.setTimeout(120_000)
  // TODO(#787): one seeded batch per run, so a repeat or retry opens an applied batch.
  const { review_batch_id: batch } = await seeds()

  await page.goto(`/#${batch}/review/records`)
  await expect(
    page.getByRole('heading', { name: 'Every InvenTree record this batch touches' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /^Stock items 2 new/ })).toBeVisible()

  await page.getByRole('link', { name: /^Lots, / }).click()
  await page.getByRole('checkbox', { name: 'Select Packet A' }).click()
  await page.getByRole('button', { name: 'Mark selected reviewed' }).click()
  await expect(page.getByText('Marked 1 lot reviewed')).toBeVisible()
  await page.getByRole('button', { name: 'Prepare exact selected effects' }).click()
  await page.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' }).click()
  await page.getByRole('button', { name: 'Queue supervised apply' }).click()

  // The manual runner applies the run to the owned inventory fake.
  await expect(page.getByRole('region', { name: 'Outcome' })).toContainText(
    /\b1 stock items? added/,
    { timeout: 60_000 },
  )
})
