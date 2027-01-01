import { expect, test } from '@playwright/test'

// Selected by name from the teardown test; `E2E_TEARDOWN_FAIL` makes it fail on purpose.
test('the app mounts', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'New batch' })).toBeVisible()
  expect(process.env.E2E_TEARDOWN_FAIL, 'a deliberately failed journey').toBeUndefined()
})
