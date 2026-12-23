import { expect, test } from '@playwright/test'
import { seeds } from '../support/seeds.ts'

test('a lot waits for its flagged problem, then is approved and added to the inventory', async ({
  page,
}) => {
  test.setTimeout(120_000)
  // TODO(#787): one seeded batch per run, so a repeat or retry opens an applied batch.
  const { review_batch_id: batch } = await seeds()

  await page.goto(`/#${batch}/review/records`)
  await expect(
    page.getByRole('heading', { name: 'Every InvenTree record this batch touches' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /^Stock items 2 new/ })).toBeVisible()

  // An open problem holds the lot: Changes says so and links to it, and settling it with a reason
  // frees the lot with no reload.
  await page.goto(`/#${batch}/changes`)
  const held = page.getByRole('region', { name: 'Packet A' })
  await expect(held).toContainText(
    'Resolve the problem the agent flagged on this lot before approving it.',
  )
  await expect(page.getByRole('button', { name: /need you$/ })).toBeVisible()
  await held.getByRole('link', { name: 'Resolve' }).click()
  const flagged = page.getByRole('region', { name: 'Flagged by agents' })
  await expect(flagged).toBeFocused()
  await expect(flagged).toContainText('The label says 20 pieces, but 17 were counted.')
  await page.getByRole('checkbox', { name: 'Select Packet A' }).click()
  const review = page.getByRole('button', { name: 'Mark selected reviewed' })
  await expect(page.getByText('Fix blocking problems in the selected lots first.')).toBeVisible()
  await expect(review).toBeDisabled()

  await flagged.getByRole('button', { name: 'Resolve' }).click()
  const settle = flagged.getByRole('button', { name: 'Resolve problem' })
  await expect(settle).toBeDisabled()
  await flagged.getByLabel('How did you settle it?').fill('Counted again: 17 is right.')
  await settle.click()
  await expect(page.getByText('Problem resolved')).toBeVisible()
  await expect(page.getByText('Nothing needs you')).toBeVisible()
  await expect(review).toBeEnabled()

  await review.click()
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
