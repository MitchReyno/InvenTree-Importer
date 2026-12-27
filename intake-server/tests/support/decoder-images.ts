import {
  expectedRenditionSizes,
  MEDIA_TOOLCHAIN,
  PDF_EXTRACT_TOOLCHAIN,
  renditionDimensions,
} from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'

/** The start of a PNG of this size, as far as a header check reads. */
export function fakePng(width: number, height: number) {
  const bytes = Buffer.alloc(33)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

/** An extended WebP's header of this size. */
export function fakeWebp(width: number, height: number) {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'ascii')
  bytes.writeUInt32LE(22, 4)
  bytes.write('WEBP', 8, 'ascii')
  bytes.write('VP8X', 12, 'ascii')
  bytes.writeUInt32LE(10, 16)
  bytes.writeUIntLE(width - 1, 24, 3)
  bytes.writeUIntLE(height - 1, 27, 3)
  return bytes
}

/** The header entry the decoder writes for an image that follows it. */
export const describedImage = (bytes: Buffer, width: number, height: number) => ({
  width,
  height,
  byte_size: bytes.length,
  digest: sha256Hex(bytes),
})

/** What the decoder writes to its output: a header line, then each image's bytes. */
export const decoderReply = (header: object, ...images: Buffer[]) =>
  Buffer.concat([
    Buffer.from(`${JSON.stringify({ toolchain: MEDIA_TOOLCHAIN, ...header })}\n`),
    ...images,
  ])

/** The renditions the decoder makes of a page this size, as header entries and their bytes. */
export function renditionsOf(width: number, height: number) {
  const items = expectedRenditionSizes(width, height).map((size) => {
    const target = renditionDimensions(width, height, size)!
    const bytes = fakeWebp(target.width, target.height)
    return { header: { size, ...describedImage(bytes, target.width, target.height) }, bytes }
  })
  return { headers: items.map((item) => item.header), images: items.map((item) => item.bytes) }
}

/** The decoder's reply for a file of one page this size. */
export function decodedPage(width: number, height: number) {
  const page = fakePng(width, height)
  const { headers, images } = renditionsOf(width, height)
  const pages = [{ page: 1, ...describedImage(page, width, height), renditions: headers }]
  return decoderReply({ state: 'ready', pages }, page, ...images)
}

/** The decoder's reply for an extract whose one page is this size. */
export function extractedPage(pdf: Buffer, width: number, height: number) {
  const page = fakePng(width, height)
  const { headers, images } = renditionsOf(width, height)
  return decoderReply(
    {
      state: 'ready',
      toolchain: PDF_EXTRACT_TOOLCHAIN,
      extract: { byte_size: pdf.length, digest: sha256Hex(pdf) },
      pages: [{ page: 1, ...describedImage(page, width, height), renditions: headers }],
    },
    pdf,
    page,
    ...images,
  )
}
