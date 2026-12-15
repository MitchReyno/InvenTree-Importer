import { systemClock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { MediaViewRecipeDto } from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'
import { decodeIsolated, renderIsolated, renderViewIsolated } from '#/media/decoder-runner.ts'
import { literalResearchPdf } from './research-input.ts'

const BENCH_PHOTO = new URL(
  '../../../media-decoder/tests/fixtures/parity/bench-photo.png',
  import.meta.url,
)

/** The decoder package's bench photo and the Research PDF: an image and a document page. */
export async function decoderSamples() {
  return {
    photo: await readFile(BENCH_PHOTO),
    pdf: literalResearchPdf(),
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
    decodeIsolated(
      image,
      { version: 'media-decode/1', digest, bytes: original },
      { clock: systemClock },
    ),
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
    renderIsolated(image, { version: 'media-renditions/1', ...retained }, { clock: systemClock }),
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
    renderViewIsolated(
      image,
      { version: 'media-view/1', ...retained, recipe, marks: null },
      { clock: systemClock },
    ),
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
