import {
  extractedPages,
  imageSizes,
  observationCropRevision,
  type ImageSizeDto,
} from '@invimport/contracts/media'
import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'
import { fitBox, type Size } from './photo-frame'
import { mediaResource, observationCrop, photoViewCrop, type QuestionFigureSize } from './types'

/** How an image is shown, which bounds the largest size worth loading; `zoom` may need them all. */
export type ImageUsage = 'thumbnail' | 'card' | 'viewer' | 'zoom'

type SizeName = ImageSizeDto['size']

/** An image as a read describes it: its dimensions and the sizes its route serves. */
type SizedImage = { width: number; height: number; sizes: readonly ImageSizeDto[] }

type SizedPage = SizedImage & { preview_id: string }

/** Attributes for an `<img>`; spread them onto the element. */
export interface ImageAttributes {
  src: string
  srcSet?: string
  sizes?: string
  width: number
  height: number
}

const USAGE_SIZES: Record<ImageUsage, SizeName[]> = {
  // A narrow region in a cover-cropped thumbnail can need the view size at high density.
  thumbnail: ['thumb', 'card', 'view'],
  card: ['thumb', 'card'],
  viewer: ['thumb', 'card', 'view'],
  zoom: ['thumb', 'card', 'view', 'full'],
}

const DEFAULT_SIZES: Record<ImageUsage, string> = {
  thumbnail: '64px',
  card: '(max-width: 700px) 100vw, 360px',
  viewer: '(max-width: 700px) 100vw, 60vw',
  zoom: '100vw',
}

/** Attributes offering these sizes, which are listed smallest first. */
function offered(
  image: { width: number; height: number },
  candidates: readonly ImageSizeDto[],
  url: (size: SizeName) => string,
  sizes: string,
): ImageAttributes {
  // A very narrow source can round several sizes to one width; keep the most detailed of each.
  const unique = [...new Map(candidates.map((item) => [item.width, item])).values()]
  return {
    src: url(unique[unique.length - 1].size),
    srcSet: unique.map((item) => `${url(item.size)} ${item.width}w`).join(', '),
    sizes,
    width: image.width,
    height: image.height,
  }
}

/**
 * The listed sizes a usage may load. The full image joins them only when the usage's largest size
 * is not listed because the source is no larger than it, so a high-density screen never skips to
 * a large original.
 */
function attributes(
  image: SizedImage,
  usage: ImageUsage,
  url: (size: SizeName) => string,
  sizes: string,
): ImageAttributes {
  const allowed = USAGE_SIZES[usage]
  const largest = allowed[allowed.length - 1]
  const needsFull = !image.sizes.some((item) => item.size === largest)
  const candidates = image.sizes.filter(
    (item) => allowed.includes(item.size) || (item.size === 'full' && needsFull),
  )
  return offered(image, candidates, url, sizes)
}

function sizedUrl(base: string, size: SizeName, extra = '') {
  const query = [size === 'full' ? '' : `size=${size}`, extra].filter(Boolean).join('&')
  return query ? `${base}?${query}` : base
}

/**
 * The version a file is shown by: a ready crop in place of its original, else the newest. Pages
 * cut from a PDF never stand in for the whole document.
 */
export function shownVersion(evidence: MediaEvidenceDto): MediaVersionDto | undefined {
  const versions = evidence.versions.filter((version) => !extractedPages(version))
  const ready = versions.filter((version) => version.state === 'ready')
  return (
    ready.findLast((version) => version.kind === 'derived') ??
    ready.find((version) => version.kind === 'original') ??
    versions.at(-1)
  )
}

/** A decoded page at the size its surface needs. */
export function previewImage(
  batchId: string,
  page: SizedPage,
  usage: ImageUsage,
  sizes = DEFAULT_SIZES[usage],
): ImageAttributes {
  const base = mediaResource(batchId, 'previews', page.preview_id)
  return attributes(page, usage, (size) => sizedUrl(base, size), sizes)
}

/** A page at the thumbnail size: the delete dialog, and the only size a deleted file still has. */
export function thumbnailUrl(batchId: string, previewId: string) {
  return sizedUrl(mediaResource(batchId, 'previews', previewId), 'thumb')
}

/** The full-resolution page, for zoomed inspection or opening the image on its own. */
export function fullPreview(
  batchId: string,
  page: { preview_id: string; width: number; height: number },
): ImageAttributes {
  return {
    src: mediaResource(batchId, 'previews', page.preview_id),
    width: page.width,
    height: page.height,
  }
}

export type PixelObservation = {
  id: string
  /** With its page, names the region's revision; a citation may not know them. */
  evidence_version_id?: string
  page?: number
  region: { kind: 'pixels'; x: number; y: number; width: number; height: number }
}

/** An observation's region at the size its surface needs, under its current region revision. */
export function observationImage(
  batchId: string,
  { id, evidence_version_id: versionId, page, region }: PixelObservation,
  usage: ImageUsage,
  sizes = DEFAULT_SIZES[usage],
): ImageAttributes {
  const base = observationCrop(batchId, id)
  const rev =
    versionId !== undefined && page !== undefined
      ? `rev=${observationCropRevision(versionId, page, region)}`
      : ''
  const { width, height } = region
  return attributes(
    // The region is the image's size, so its sizes follow without a read listing them.
    { width, height, sizes: imageSizes(width, height) },
    usage,
    (size) => sizedUrl(base, size, rev),
    sizes,
  )
}

/** A photo prepared for an agent, recut, at the size its surface needs. */
export function photoViewImage(
  context: { batchId: string; jobId: string },
  delivered: { width: number; height: number },
  crop: { attempt_id: string; seq: string; sizes: readonly ImageSizeDto[] },
  usage: ImageUsage,
  sizes = DEFAULT_SIZES[usage],
): ImageAttributes {
  const base = photoViewCrop(context.batchId, context.jobId, crop.attempt_id, crop.seq)
  return attributes(
    { width: delivered.width, height: delivered.height, sizes: crop.sizes },
    usage,
    (size) => sizedUrl(base, size),
    sizes,
  )
}

/**
 * A rendered view or its thumbnail, as its route serves them. `shape` stands in for a picture
 * that lists no sizes, which has none to offer.
 */
export function renderedView(
  listed: readonly ImageSizeDto[],
  shape: { width: number; height: number },
  url: (size: QuestionFigureSize) => string,
  sizes: string,
): ImageAttributes {
  const largest = listed[listed.length - 1]
  if (!largest) {
    return { src: url('view'), ...shape }
  }
  return offered(largest, listed, (size) => url(size === 'thumb' ? 'thumb' : 'view'), sizes)
}

/** The same image asked for again, past a failed answer the browser may have kept. */
export function retriedImage(image: ImageAttributes, attempt: number): ImageAttributes {
  if (attempt === 0) {
    return image
  }

  const again = (url: string) => `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`

  const srcSet = image.srcSet
    ?.split(', ')
    .map((candidate) => {
      const [url, width] = candidate.split(' ')
      return `${again(url)} ${width}`
    })
    .join(', ')
  return { ...image, src: again(image.src), ...(srcSet ? { srcSet } : {}) }
}

/** Which picture a URL shows, whatever its size or retry, so a sharper copy is the same picture. */
export function pictureKey(src: string) {
  // `currentSrc` is absolute where the app's own URLs are relative.
  const { pathname, search } = new URL(src, 'http://relative')
  const query = search.slice(1).split('&')
  return [pathname, ...query.filter((part) => part && !/^(size|retry)=/.test(part))].join('&')
}

/** The `sizes` width for an image fitted whole inside a fixed box. */
export function containSizes(box: Size, image: Size) {
  return `${fitBox(box, image).width}px`
}

/**
 * The `sizes` width for an image drawn with `object-fit: cover` in a fixed box: a wide image
 * fills the box's height, so it needs more width than the box itself.
 */
export function coverSizes(
  box: { width: number; height: number },
  image: { width: number; height: number },
) {
  const widen = Math.max(1, image.width / image.height / (box.width / box.height))
  return `${Math.ceil(box.width * widen)}px`
}

/** Whether a viewer at this zoom and density needs more detail than the view size holds. */
export function needsFullResolution(
  page: SizedImage,
  renderedWidth: number,
  zoom: number,
  devicePixelRatio: number,
) {
  const view = page.sizes.find((item) => item.size === 'view')
  return view !== undefined && zoom * renderedWidth * devicePixelRatio > view.width
}
