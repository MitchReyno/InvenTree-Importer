import { createHash } from 'node:crypto'
import { strictJson } from '@invimport/contracts/json'
import {
  assertMediaGridOutputHeader,
  assertMediaLogoMatchOutputHeader,
  assertMediaOutputHeader,
  assertMediaPreviewOutputHeader,
  assertMediaRenditionOutputHeader,
  assertMediaViewOutputHeader,
  assertPdfExtractOutputHeader,
  expectedRenditionSizes,
  MEDIA_DECODER_HEADER_MAX_BYTES,
  renditionDimensions,
  viewLayout,
  type MediaOutputPageDto,
  type MediaOutputRenditionDto,
  type MediaGridOutputHeaderDto,
  type MediaLogoMatchOutputHeaderDto,
  type MediaPreviewOutputHeaderDto,
  type MediaViewOutputHeaderDto,
} from '@invimport/contracts/media'
import {
  MEDIA_LIMITS,
  MEDIA_TOOLCHAIN,
  PDF_EXTRACT_TOOLCHAIN,
  type DecodedMedia,
  type DecodedPage,
  type DecodedRendition,
  type ExtractInput,
  type ExtractResult,
  type GridResult,
  type LogoMatchResult,
  type PreviewResult,
  type RenderedPage,
  type RenditionResult,
  type ViewImage,
  type ViewInput,
  type ViewResult,
} from '@invimport/media-decoder/protocol'
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const PDF_START = Buffer.from('%PDF-')

function decodedPage(page: MediaOutputPageDto, bytes: Buffer, expectedPage: number): DecodedPage {
  const pixelCount = page.width * page.height
  if (page.page !== expectedPage || pixelCount > MEDIA_LIMITS.pixels) {
    throw new Error('invalid_decoder_output')
  }
  if (bytes.length !== page.byte_size || bytes.length > MEDIA_LIMITS.outputBytes) {
    throw new Error('invalid_decoder_output')
  }
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('invalid_decoder_output')
  }
  const pngDimensionsMatch =
    bytes.readUInt32BE(16) === page.width && bytes.readUInt32BE(20) === page.height
  if (!pngDimensionsMatch) {
    throw new Error('decoder_png_dimensions_mismatch')
  }
  if (createHash('sha256').update(bytes).digest('hex') !== page.digest) {
    throw new Error('decoder_output_digest_mismatch')
  }
  return { page: expectedPage, width: page.width, height: page.height, bytes }
}

/** Encoded dimensions of a simple-lossy, lossless or extended WebP, or null if it is not one. */
export function webpDimensions(bytes: Buffer): { width: number; height: number } | null {
  // Exact bytes: `ascii` decoding drops the high bit, so 0xD2 would read as `R`.
  const is = (start: number, text: string) =>
    bytes.subarray(start, start + 4).equals(Buffer.from(text))

  if (bytes.length < 30 || !is(0, 'RIFF') || !is(8, 'WEBP')) {
    return null
  }
  if (is(12, 'VP8 ') && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  }
  if (is(12, 'VP8L') && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
  }
  if (is(12, 'VP8X')) {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 }
  }
  return null
}

function decodedRendition(
  page: { width: number; height: number },
  item: MediaOutputRenditionDto,
  bytes: Buffer,
): DecodedRendition {
  const expected = renditionDimensions(page.width, page.height, item.size)
  const encoded = webpDimensions(bytes)
  if (
    !expected ||
    expected.width !== item.width ||
    expected.height !== item.height ||
    bytes.length !== item.byte_size ||
    bytes.length > MEDIA_LIMITS.outputBytes ||
    encoded?.width !== item.width ||
    encoded.height !== item.height
  ) {
    throw new Error('invalid_decoder_rendition')
  }
  if (createHash('sha256').update(bytes).digest('hex') !== item.digest) {
    throw new Error('decoder_output_digest_mismatch')
  }
  return { size: item.size, width: item.width, height: item.height, bytes }
}

/** TypeBox owns structural validation; byte/hash/domain checks remain explicit. */
export function parseDecoderOutput(bytes: Buffer): DecodedMedia {
  const headerEnd = bytes.indexOf(10)
  if (headerEnd < 0 || headerEnd > MEDIA_DECODER_HEADER_MAX_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const header = strictJson(bytes.subarray(0, headerEnd).toString('utf8'))
  assertMediaOutputHeader(header)
  const payload = bytes.subarray(headerEnd + 1)
  if (header.state !== 'ready') {
    if (payload.length) {
      throw new Error('decoder_output_trailing_bytes')
    }
    return { state: header.state, toolchain: MEDIA_TOOLCHAIN, pages: [] }
  }
  return {
    state: 'ready',
    toolchain: MEDIA_TOOLCHAIN,
    pages: renderedPages(header.pages, payload, MEDIA_LIMITS.totalOutputBytes),
  }
}

/** The described pages and their renditions, which must be exactly the bytes given. */
function renderedPages(described: MediaOutputPageDto[], payload: Buffer, budget: number) {
  if (payload.length > budget) {
    throw new Error('invalid_decoder_output')
  }
  let offset = 0
  let totalPixels = 0
  const pages: RenderedPage[] = []
  for (const [index, page] of described.entries()) {
    const decoded = decodedPage(page, payload.subarray(offset, offset + page.byte_size), index + 1)
    offset += page.byte_size
    totalPixels += decoded.width * decoded.height
    if (totalPixels > MEDIA_LIMITS.totalPixels) {
      throw new Error('invalid_decoder_output')
    }
    // Exactly the sizes the page's dimensions call for, smallest first.
    const sizes = page.renditions.map((item) => item.size)
    if (sizes.join() !== expectedRenditionSizes(page.width, page.height).join()) {
      throw new Error('invalid_decoder_rendition')
    }
    const renditions = page.renditions.map((item) => {
      const bytes = payload.subarray(offset, offset + item.byte_size)
      offset += item.byte_size
      return decodedRendition(page, item, bytes)
    })
    pages.push({ ...decoded, renditions })
  }
  if (offset !== payload.length) {
    throw new Error('decoder_output_trailing_bytes')
  }
  return pages
}

/** A page extract: the PDF, then exactly as many rendered pages as the range asked for. */
export function parseExtractOutput(
  bytes: Buffer,
  range: Pick<ExtractInput, 'first_page' | 'last_page'>,
): ExtractResult {
  const headerEnd = bytes.indexOf(10)
  if (headerEnd < 0 || headerEnd > MEDIA_DECODER_HEADER_MAX_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const header = strictJson(bytes.subarray(0, headerEnd).toString('utf8'))
  assertPdfExtractOutputHeader(header)
  const payload = bytes.subarray(headerEnd + 1)
  if (header.state !== 'ready') {
    if (payload.length) {
      throw new Error('decoder_output_trailing_bytes')
    }
    return { state: 'refused', toolchain: PDF_EXTRACT_TOOLCHAIN, reason: header.reason }
  }
  const extract = payload.subarray(0, header.extract.byte_size)
  if (extract.length !== header.extract.byte_size || !extract.subarray(0, 5).equals(PDF_START)) {
    throw new Error('invalid_decoder_extract')
  }
  if (createHash('sha256').update(extract).digest('hex') !== header.extract.digest) {
    throw new Error('decoder_output_digest_mismatch')
  }
  if (header.pages.length !== range.last_page - range.first_page + 1) {
    throw new Error('invalid_decoder_extract')
  }
  const pages = renderedPages(
    header.pages,
    payload.subarray(extract.length),
    MEDIA_LIMITS.totalOutputBytes - extract.length,
  )
  return { state: 'ready', toolchain: PDF_EXTRACT_TOOLCHAIN, extract, pages }
}

/** A renditions-only result for one retained page of the given dimensions. */
export function parseRenditionOutput(
  bytes: Buffer,
  page: { width: number; height: number },
): RenditionResult {
  const headerEnd = bytes.indexOf(10)
  if (headerEnd < 0 || headerEnd > MEDIA_DECODER_HEADER_MAX_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const header = strictJson(bytes.subarray(0, headerEnd).toString('utf8'))
  assertMediaRenditionOutputHeader(header)
  const payload = bytes.subarray(headerEnd + 1)
  if (header.state !== 'ready') {
    if (payload.length) {
      throw new Error('decoder_output_trailing_bytes')
    }
    return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN, renditions: [] }
  }
  const sizes = header.renditions.map((item) => item.size)
  if (sizes.join() !== expectedRenditionSizes(page.width, page.height).join()) {
    throw new Error('invalid_decoder_rendition')
  }
  let offset = 0
  const renditions = header.renditions.map((item) => {
    const slice = payload.subarray(offset, offset + item.byte_size)
    offset += item.byte_size
    return decodedRendition({ width: page.width, height: page.height }, item, slice)
  })
  if (offset !== payload.length) {
    throw new Error('decoder_output_trailing_bytes')
  }
  return { state: 'ready', toolchain: MEDIA_TOOLCHAIN, renditions }
}

type ViewOutputImageDto = Extract<MediaViewOutputHeaderDto, { state: 'ready' }>['view']

/** One image of a view result, checked against its header entry and the size the layout predicts. */
function viewImage(
  item: ViewOutputImageDto,
  bytes: Buffer,
  expected: { width: number; height: number; format: 'webp' | 'png' },
): ViewImage {
  if (
    item.width !== expected.width ||
    item.height !== expected.height ||
    bytes.length !== item.byte_size ||
    bytes.length > MEDIA_LIMITS.outputBytes
  ) {
    throw new Error('invalid_decoder_view')
  }
  if (expected.format === 'webp') {
    const encoded = webpDimensions(bytes)
    if (encoded?.width !== item.width || encoded.height !== item.height) {
      throw new Error('invalid_decoder_view')
    }
  } else {
    const isPng = bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    if (!isPng || bytes.readUInt32BE(16) !== item.width || bytes.readUInt32BE(20) !== item.height) {
      throw new Error('invalid_decoder_view')
    }
  }
  if (createHash('sha256').update(bytes).digest('hex') !== item.digest) {
    throw new Error('decoder_output_digest_mismatch')
  }
  return { width: item.width, height: item.height, bytes }
}

/**
 * A rendered view: the WebP view and thumbnail at the sizes `viewLayout` gives the recipe, then a
 * PNG preview at the view's size exactly when marks were sent.
 */
export function parseViewOutput(
  bytes: Buffer,
  input: Pick<ViewInput, 'recipe' | 'marks'>,
): ViewResult {
  const headerEnd = bytes.indexOf(10)
  if (headerEnd < 0 || headerEnd > MEDIA_DECODER_HEADER_MAX_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const header = strictJson(bytes.subarray(0, headerEnd).toString('utf8'))
  assertMediaViewOutputHeader(header)
  const payload = bytes.subarray(headerEnd + 1)
  if (header.state !== 'ready') {
    if (payload.length) {
      throw new Error('decoder_output_trailing_bytes')
    }
    return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }
  }
  const previewExpected = input.marks !== null
  if (previewExpected !== (header.preview !== null)) {
    throw new Error('invalid_decoder_view')
  }
  const layout = viewLayout(input.recipe)
  let offset = 0

  const next = (item: ViewOutputImageDto) => {
    const slice = payload.subarray(offset, offset + item.byte_size)
    offset += item.byte_size
    return slice
  }

  const view = viewImage(header.view, next(header.view), {
    width: layout.width,
    height: layout.height,
    format: 'webp',
  })
  const thumb = viewImage(header.thumb, next(header.thumb), {
    width: layout.thumbWidth,
    height: layout.thumbHeight,
    format: 'webp',
  })
  let preview: ViewImage | null = null
  if (header.preview) {
    preview = viewImage(header.preview, next(header.preview), {
      width: layout.width,
      height: layout.height,
      format: 'png',
    })
  }
  if (offset !== payload.length) {
    throw new Error('decoder_output_trailing_bytes')
  }
  return { state: 'ready', toolchain: MEDIA_TOOLCHAIN, view, thumb, preview }
}

type FailedImageOperation = { state: 'malformed' | 'limit_exceeded'; toolchain: string }

/**
 * A one-image result of an image tool's operation: its header, then exactly the PNG it describes
 * under `key`. A failed operation is its header alone.
 */
function oneImageOutput<Header extends { state: string }>(
  bytes: Buffer,
  assertHeader: (value: unknown) => asserts value is Header,
  key: 'montage' | 'image' | 'sheet',
): { failed: FailedImageOperation } | { header: Header; image: ViewImage } {
  const headerEnd = bytes.indexOf(10)
  if (headerEnd < 0 || headerEnd > MEDIA_DECODER_HEADER_MAX_BYTES) {
    throw new Error('invalid_decoder_header')
  }
  const header = strictJson(bytes.subarray(0, headerEnd).toString('utf8'))
  assertHeader(header)
  const payload = bytes.subarray(headerEnd + 1)
  if (header.state !== 'ready') {
    if (payload.length) {
      throw new Error('decoder_output_trailing_bytes')
    }
    return {
      failed: { state: header.state as FailedImageOperation['state'], toolchain: MEDIA_TOOLCHAIN },
    }
  }
  const item = (header as unknown as Record<string, ViewOutputImageDto>)[key]
  const image = viewImage(item, payload, { width: item.width, height: item.height, format: 'png' })
  return { header, image }
}

/** A `preview_images` result: the labelled montage and each crop's outcome. */
export function parsePreviewOutput(bytes: Buffer): PreviewResult {
  const output = oneImageOutput(bytes, assertMediaPreviewOutputHeader, 'montage')
  if ('failed' in output) {
    return output.failed
  }
  const header = output.header as Extract<MediaPreviewOutputHeaderDto, { state: 'ready' }>
  return { state: 'ready', toolchain: MEDIA_TOOLCHAIN, montage: output.image, crops: header.crops }
}

/** An `inspect_region` result: the grid PNG and what it drew, in page pixels. */
export function parseGridOutput(bytes: Buffer): GridResult {
  const output = oneImageOutput(bytes, assertMediaGridOutputHeader, 'image')
  if ('failed' in output) {
    return output.failed
  }
  const header = output.header as Extract<MediaGridOutputHeaderDto, { state: 'ready' }>
  return { ...header, toolchain: MEDIA_TOOLCHAIN, image: output.image }
}

/** A `match_logo` result: the ranked candidates and their sheet. */
export function parseLogoMatchOutput(bytes: Buffer): LogoMatchResult {
  const output = oneImageOutput(bytes, assertMediaLogoMatchOutputHeader, 'sheet')
  if ('failed' in output) {
    return output.failed
  }
  const header = output.header as Extract<MediaLogoMatchOutputHeaderDto, { state: 'ready' }>
  return { ...header, toolchain: MEDIA_TOOLCHAIN, sheet: output.image }
}
