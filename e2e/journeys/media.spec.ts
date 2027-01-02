import { expect, test } from '@playwright/test'
import { newBatch } from '../support/batches.ts'
import { drawnPng } from '../support/images.ts'

test('an uploaded photo shows its decoded thumbnail', async ({ page }) => {
  await newBatch(page, `Photo bag ${Date.now()}`)
  const buffer = await drawnPng(page)

  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Take photos' }).click()
  await (await chooser).setFiles({ name: 'Packet front.png', mimeType: 'image/png', buffer })

  // The tile shows an image only once the decoder has made its preview.
  const thumbnail = page.getByRole('button', { name: 'Open Packet front.png' }).locator('img')
  await expect(thumbnail).toBeVisible({ timeout: 45_000 })
  await expect
    .poll(() =>
      thumbnail.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth),
    )
    .toBeGreaterThan(0)
})
