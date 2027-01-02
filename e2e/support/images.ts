import type { Page } from '@playwright/test'

/** A small PNG the browser draws, so a journey needs no image file. */
export async function drawnPng(page: Page) {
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
