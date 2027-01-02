/** Width and height, in any unit; only their ratio matters to most rules here. */
export interface Size {
  width: number
  height: number
}

/** How a page is framed for its shape: tall pages read like documents, wide ones like strips. */
export type PageShape = 'document' | 'portrait' | 'landscape' | 'strip'

/** `cover` fills the frame; `contain` shows the whole image on its blurred copy. */
export type FrameFit = 'cover' | 'contain'

// Narrower than this reads as a page of text, so it opens at fit-width rather than whole.
const DOCUMENT_BELOW = 0.6
const PORTRAIT_BELOW = 0.9
// Wider than this is a strip: shown at full width on a shortened stage.
const STRIP_ABOVE = 2

// Justified rows and figure thumbnails keep extremes from taking over a row.
export const STRIP_MIN_RATIO = 0.6
export const STRIP_MAX_RATIO = 2.4
// Capture's tiles stay wide enough for their handle and checkbox at the row height.
export const CAPTURE_MIN_RATIO = 0.75

// A region within this factor of its tile's shape loses little to a cover crop.
const TILE_FILL_FACTOR = 2

// Region chips: width is height × ratio within these multiples of the height.
const CHIP_MIN_WIDTH_RATIO = 0.75
const CHIP_MAX_WIDTH_RATIO = 3

// A strip's stage never gets shorter than this, so its controls keep their place.
export const STRIP_MIN_STAGE = 160

const ratioOf = (size: Size) => size.width / size.height

export function pageShape(page: Size): PageShape {
  const ratio = ratioOf(page)
  if (ratio < DOCUMENT_BELOW) {
    return 'document'
  }
  if (ratio < PORTRAIT_BELOW) {
    return 'portrait'
  }
  if (ratio <= STRIP_ABOVE) {
    return 'landscape'
  }
  return 'strip'
}

export function clampRatio(ratio: number, min = STRIP_MIN_RATIO, max = STRIP_MAX_RATIO) {
  return Math.min(max, Math.max(min, ratio))
}

/** A tile in a justified row: its ratio, and which extreme was clamped so the tile can say so. */
export function stripTile(
  page: Size | undefined,
  min = STRIP_MIN_RATIO,
): {
  ratio: number
  clamped: 'tall' | 'wide' | null
} {
  if (!page || page.width <= 0 || page.height <= 0) {
    return { ratio: 4 / 3, clamped: null }
  }
  const ratio = ratioOf(page)
  if (ratio < min) {
    return { ratio: min, clamped: 'tall' }
  }
  if (ratio > STRIP_MAX_RATIO) {
    return { ratio: STRIP_MAX_RATIO, clamped: 'wide' }
  }
  return { ratio, clamped: null }
}

/** Fill a fixed tile unless the region is so far off its shape that a crop would hide it. */
export function tileFit(region: Size, tile: Size): FrameFit {
  const relative = ratioOf(region) / ratioOf(tile)
  return relative > TILE_FILL_FACTOR || relative < 1 / TILE_FILL_FACTOR ? 'contain' : 'cover'
}

/** A region chip of fixed height whose width follows the region. */
export function chipFrame(region: Size, height: number): Size & { fit: FrameFit } {
  const natural = height * ratioOf(region)
  const width = Math.round(
    Math.min(height * CHIP_MAX_WIDTH_RATIO, Math.max(height * CHIP_MIN_WIDTH_RATIO, natural)),
  )
  // Rounding alone never warrants a letterbox.
  const fit = Math.abs(width - natural) > 1 ? 'contain' : 'cover'
  return { width, height, fit }
}

/** The largest size of `image` inside `box`, keeping its ratio. */
export function fitBox(box: Size, image: Size): Size {
  const scale = Math.min(box.width / image.width, box.height / image.height)
  return { width: Math.round(image.width * scale), height: Math.round(image.height * scale) }
}

/** The largest box of a shape that fits a stage, no wider than `maxWidth`; null until it has a size. */
export function fittedStage(stage: Size, ratio: number, maxWidth = Infinity): Size | null {
  if (stage.width <= 0 || stage.height <= 0) {
    return null
  }
  const width = Math.min(stage.width, stage.height * ratio, maxWidth)
  return { width, height: width / ratio }
}

/** The viewer's image size at Fit, and the stage height it needs, by the page's shape. */
export function viewerFit(
  stage: Size,
  page: Size,
): Size & { stageHeight: number; scrolls: boolean } {
  const shape = pageShape(page)
  if (shape === 'document' || shape === 'strip') {
    const width = stage.width
    const height = Math.round((stage.width * page.height) / page.width)
    if (shape === 'document') {
      return { width, height, stageHeight: stage.height, scrolls: height > stage.height }
    }
    const stageHeight = Math.min(stage.height, Math.max(STRIP_MIN_STAGE, height))
    if (height > stageHeight) {
      return {
        ...fitBox({ width: stage.width, height: stageHeight }, page),
        stageHeight,
        scrolls: false,
      }
    }
    return { width, height, stageHeight, scrolls: false }
  }
  return { ...fitBox(stage, page), stageHeight: stage.height, scrolls: false }
}
