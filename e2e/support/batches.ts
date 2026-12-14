import { expect, type Page } from '@playwright/test'

/** Creates a batch from the home page and waits for its Capture page. */
export async function newBatch(page: Page, title: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'New batch' }).click()
  await page.getByRole('textbox', { name: 'Batch title' }).fill(title)
  await page.getByRole('button', { name: 'Create retained batch' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
}
