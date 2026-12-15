import { expect, test, type Page } from '@playwright/test'

import { newBatch } from '../support/batches.ts'

/** A small PNG the browser draws, so the journey needs no image file. */
async function drawnPng(page: Page) {
  const url = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 96
    canvas.height = 64
    const context = canvas.getContext('2d')!
    const gradient = context.createLinearGradient(0, 0, 96, 64)
    gradient.addColorStop(0, '#2a6f97')
    gradient.addColorStop(1, '#f4a261')
    context.fillStyle = gradient
    context.fillRect(0, 0, 96, 64)
    return canvas.toDataURL('image/png')
  })
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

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
