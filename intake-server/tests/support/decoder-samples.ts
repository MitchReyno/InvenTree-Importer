import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { MediaViewRecipeDto } from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'
import { decodeIsolated, renderIsolated, renderViewIsolated } from '#/media/decoder-runner.ts'

const BENCH_PHOTO = new URL(
  '../../../media-decoder/tests/fixtures/parity/bench-photo.png',
  import.meta.url,
)

/** A one-page PDF built byte by byte, so the test owns its exact content. */
function literalPdf() {
  const content = '1 0 0 rg 0 0 40 60 re f 0 0 1 rg 40 0 40 60 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 60] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ]
  let bytes = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(bytes))
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = Buffer.byteLength(bytes)
  bytes += 'xref\n0 5\n0000000000 65535 f \n'
  for (const offset of offsets) {
    bytes += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  bytes += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(bytes)
}

/** The decoder package's bench photo and a literal PDF: an image and a document page. */
export async function decoderSamples() {
  return {
    photo: await readFile(BENCH_PHOTO),
    pdf: literalPdf(),
  }
}

/** What `decodeSummary` keeps of one sample's decode, renditions and view. */
export interface DecodeSummary {
  state: string
  pages: unknown[]
  renditions: { state: string } | null
  view: { state: string } | null
}

/**
 * Whether a summary shows a ready decode with at least one page, ready renditions and a ready
 * view. A page may legitimately have no renditions, as the Research PDF's does.
 */
export function completeSummary(summary: DecodeSummary) {
  const decoded = summary.state === 'ready' && summary.pages.length > 0
  return decoded && summary.renditions?.state === 'ready' && summary.view?.state === 'ready'
}

/** Runs one decoder request; a test wraps each in an admission to send it under a reservation. */
export type DecoderRequest = <T>(send: () => Promise<T>) => Promise<T>

const unreserved: DecoderRequest = (send) => send()

/**
 * Decodes one original with `image`, then renders renditions and a turned view of its first page,
 * and keeps what tests rely on: readiness, page count, dimensions and rendition sizes. Image bytes
 * are left out, because a host build may encode the same pixels differently.
 */
export async function decodeSummary(
  image: string,
  original: Buffer,
  request: DecoderRequest = unreserved,
) {
  const digest = sha256Hex(original)
  const decoded = await request(() =>
    decodeIsolated(image, { version: 'media-decode/1', digest, bytes: original }),
  )
  const pages = decoded.pages.map((page) => ({
    width: page.width,
    height: page.height,
    renditions: page.renditions.map(({ size, width, height }) => ({ size, width, height })),
  }))
  const first = decoded.pages[0]
  if (!first) {
    return { state: decoded.state, pages, renditions: null, view: null }
  }
  const retained = {
    digest: sha256Hex(first.bytes),
    bytes: first.bytes,
    width: first.width,
    height: first.height,
  }
  const rendered = await request(() =>
    renderIsolated(image, { version: 'media-renditions/1', ...retained }),
  )
  const recipe: MediaViewRecipeDto = {
    version: 'bench-intake-view/1',
    source_version_id: randomUUID(),
    source_digest: digest,
    page: 1,
    page_width: first.width,
    page_height: first.height,
    view: {
      region: { x: 0, y: 0, width: Math.ceil(first.width / 2), height: first.height },
      quarter_turns: 1,
      straighten_millidegrees: 0,
    },
  }
  const viewed = await request(() =>
    renderViewIsolated(image, { version: 'media-view/1', ...retained, recipe, marks: null }),
  )
  return {
    state: decoded.state,
    pages,
    renditions: {
      state: rendered.state,
      sizes: rendered.renditions.map(({ size, width, height }) => ({ size, width, height })),
    },
    view:
      viewed.state === 'ready'
        ? {
            state: viewed.state,
            view: [viewed.view.width, viewed.view.height],
            thumb: [viewed.thumb.width, viewed.thumb.height],
          }
        : { state: viewed.state },
  }
}
