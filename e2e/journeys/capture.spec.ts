import { expect, test } from '@playwright/test'
import { newBatch } from '../support/batches.ts'
import { drawnPng } from '../support/images.ts'

test('a new batch keeps the note captured in it', async ({ page }) => {
  const title = `Journey bag ${Date.now()}`
  const note = 'Two reels of 10k resistors, counted by hand.'

  await newBatch(page, title)
  await page.getByRole('button', { name: 'Write a note' }).click()
  await page.getByRole('textbox', { name: 'Evidence note' }).fill(note)
  await page.getByRole('button', { name: 'Save note' }).click()
  await expect(page.getByText(note)).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await expect(page.getByText(note)).toBeVisible()
})

test('a new supplier keeps the logo chosen for it, and later settings still save', async ({
  page,
}) => {
  const title = `Logo bag ${Date.now()}`
  const supplier = `Rare Parts ${Date.now()}`
  await newBatch(page, title)
  const settings = page.getByRole('region', { name: 'Batch settings' })
  await settings.getByRole('combobox', { name: 'Supplier' }).fill(supplier)
  await page.getByRole('option', { name: `New supplier “${supplier}”` }).click()
  // The supplier's own save moves the batch on, which an upload isn't checked against.
  await expect(settings.getByText('Batch settings: Saved')).toBeVisible()

  const buffer = await drawnPng(page)
  await settings
    .getByLabel('Supplier logo (optional)')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer })
  await expect(settings.getByLabel('Use uploaded logo')).toBeChecked()
  await settings.getByLabel('Batch title').fill(`${title} sorted`)
  await expect(page.getByRole('heading', { name: `${title} sorted` })).toBeVisible()

  await page.reload()
  await expect(page.getByRole('heading', { name: `${title} sorted` })).toBeVisible()
  await expect(settings.getByLabel('Use uploaded logo')).toBeChecked()
})
