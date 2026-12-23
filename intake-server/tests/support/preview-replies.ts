import { sha256Hex } from '@invimport/test-kit'

/** A trusted `ask` preview reply with the given images, listed as the tool server lists them. */
export function previewReply(
  id: number,
  images: Buffer[],
  listed = images.map((bytes) => sha256Hex(bytes)),
) {
  const preview = listed.map((digest, index) => ({
    figure: index + 1,
    width: 4,
    height: 3,
    media_type: 'image/jpeg',
    sha256: digest,
  }))
  const structured = { ok: true, pending_inbox: 0, preview }
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    result: {
      content: [
        { type: 'text', text: JSON.stringify(structured) },
        ...images.map((bytes) => ({
          type: 'image',
          mimeType: 'image/jpeg',
          data: bytes.toString('base64'),
        })),
      ],
      structuredContent: structured,
      isError: false,
    },
  })
}

/** Distinct stand-ins for preview images. */
export const previewImages = (count: number) =>
  Array.from({ length: count }, (_, n) => Buffer.from(`preview-${n}-${'x'.repeat(n * 7)}`))
