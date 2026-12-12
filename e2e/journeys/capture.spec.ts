import { expect, test } from '@playwright/test'

test('a new batch keeps the note captured in it', async ({ page }) => {
  const title = `Journey bag ${Date.now()}`
  const note = 'Two reels of 10k resistors, counted by hand.'

  await page.goto('/')
  await page.getByRole('button', { name: 'New batch' }).click()
  await page.getByRole('textbox', { name: 'Batch title' }).fill(title)
  await page.getByRole('button', { name: 'Create retained batch' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()

  await page.getByRole('button', { name: 'Write a note' }).click()
  await page.getByRole('textbox', { name: 'Evidence note' }).fill(note)
  await page.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByText(note)).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await expect(page.getByText(note)).toBeVisible()
})
