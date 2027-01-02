import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp, { type Sharp } from 'sharp'
import type { EvidenceRegionDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { renditionDimensions, type MediaRenditionSize } from '@invimport/contracts/media'
import { CaptureError } from '#/capture/model.ts'

type PixelRegion = Extract<EvidenceRegionDto, { kind: 'pixels' }>

type SizedImage = { bytes: Buffer; mediaType: 'image/png' | 'image/webp' }

/** The file kept under this name, or the bytes `make` gives, kept for next time. */
async function keptFile(directory: string, name: string, make: () => Promise<Buffer>) {
  const path = join(directory, name)
  try {
    return await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }
  const bytes = await make()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // A unique staging name, so concurrent makers of one image cannot rename each other's file.
  const staging = `${path}.${randomUUID()}.tmp`
  await writeFile(staging, bytes, { mode: 0o600 })
  await rename(staging, path)
  return bytes
}

/** The one encoding of a sized copy, at exactly the size's dimensions. */
function resized(image: Sharp, target: { width: number; height: number }) {
  return image.resize({ ...target, fit: 'fill' }).webp({ quality: 80, effort: 4 })
}

/** What a recorded photo view shows: a page's region, or the whole page, at the size delivered. */
type ViewedPage = {
  versionId: string
  page: number
  region?: { x: number; y: number; width: number; height: number }
  pageSize: { width: number; height: number }
  delivered: { width: number; height: number }
}

/**
 * Photo views resized to the size delivered, or to a display size of it, kept beside the region
 * crops. The name covers everything the pixels depend on, so a kept image is never out of date.
 */
export function photoViewCache(directory: string) {
  return {
    async image(
      view: ViewedPage,
      cut: () => Promise<Buffer>,
      size: MediaRenditionSize | 'full' = 'full',
    ): Promise<SizedImage> {
      const { width, height } = view.delivered
      const target = size === 'full' ? null : renditionDimensions(width, height, size)
      const shown = canonicalRecord({
        region: view.region ?? null,
        page_size: view.pageSize,
        delivered: { width, height },
      })
      const digest = createHash('sha256').update(shown).digest('hex')
      const name = `${view.versionId}-${view.page}-view-${digest}-${target ? size : 'full'}`
      const bytes = await keptFile(directory, `${name}.${target ? 'webp' : 'png'}`, async () => {
        const source = sharp(await cut(), { limitInputPixels: false })
        return (
          target ? resized(source, target) : source.resize({ width, height, fit: 'fill' }).png()
        ).toBuffer()
      })
      return { bytes, mediaType: target ? 'image/webp' : 'image/png' }
    },
  }
}

/**
 * Region crops are cut from the already-decoded preview PNG, never the original upload, so
 * untrusted originals stay inside the decoder boundary. They are cached in a private directory
 * outside the blob store, keyed by version, page and region, and are never evidence versions.
 */
export function regionCropCache(directory: string) {
  return {
    /**
     * The region cut from the full-resolution page, then resized to the size's exact dimensions.
     * A region no larger than the size is returned unscaled, as PNG.
     */
    async crop(
      key: { versionId: string; page: number },
      region: PixelRegion,
      preview: () => Promise<Buffer>,
      size: MediaRenditionSize | 'full' = 'full',
    ): Promise<SizedImage> {
      const target = size === 'full' ? null : renditionDimensions(region.width, region.height, size)
      const mediaType = target ? 'image/webp' : 'image/png'
      const digest = createHash('sha256').update(canonicalRecord(region)).digest('hex')
      const name = `${key.versionId}-${key.page}-${digest}-${target ? size : 'full'}`
      const bytes = await keptFile(directory, `${name}.${target ? 'webp' : 'png'}`, async () => {
        const source = sharp(await preview(), { limitInputPixels: false })
        const { width, height } = await source.metadata()
        if (width !== region.source_width || height !== region.source_height) {
          // The page was re-rendered at another size; the region no longer applies.
          throw new CaptureError(409, 'region_preview_mismatch')
        }
        const cut = source.extract({
          left: region.x,
          top: region.y,
          width: region.width,
          height: region.height,
        })
        return (target ? resized(cut, target) : cut.png()).toBuffer()
      })
      return { bytes, mediaType }
    },
  }
}
