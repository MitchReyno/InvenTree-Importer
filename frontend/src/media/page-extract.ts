import {
  extractedPages,
  isUsableVersion,
  overInvenTreeLimit,
  pageRangeText,
  PDF_EXTRACT_MAX_PAGES,
  PDF_SOURCE_MAX_PAGES,
  pdfExtractRangeRefusal,
  type PdfExtractFailureDto,
} from '@invimport/contracts/media'
import {
  TOO_LARGE_FOR_INVENTREE,
  type MediaSnapshotDto,
  type MediaVersionDto,
} from '@invimport/contracts'

type Derivation = MediaSnapshotDto['derivations'][number]

export type PageRange = { first_page: number; last_page: number }

/** Why the decoder made no extract, and what to do instead. */
const FAILURES: Record<PdfExtractFailureDto, string> = {
  page_range_out_of_bounds: 'the document has fewer pages. Enter a range inside it.',
  pdf_encrypted: 'the PDF is protected. Save an unprotected copy and add that.',
  pdf_malformed: 'the PDF is damaged. Download it again and add the new copy.',
  pdf_too_many_pages: 'the PDF has too many pages to cut. Cut it yourself and add the result.',
  extract_too_large: 'those pages are too large to keep. Choose fewer.',
}

/** Whether pages can be cut from a version: a PDF original the decoder could open. */
export const canCutPages = (version: MediaVersionDto) =>
  version.kind === 'original' &&
  version.media_type === 'application/pdf' &&
  isUsableVersion(version)

/** What a PDF's size leaves the operator to do with it, or null when nothing needs saying. */
export function documentSizeText(version: MediaVersionDto) {
  const large = overInvenTreeLimit(version.byte_size)
  if (version.kind === 'derived') {
    return large && extractedPages(version)
      ? `These pages are ${TOO_LARGE_FOR_INVENTREE}. Cut fewer from the original.`
      : null
  }
  if (!canCutPages(version)) {
    return null
  }
  if (large) {
    return `The whole file is ${TOO_LARGE_FOR_INVENTREE}. Cut out the pages you need below.`
  }
  return isUnpreviewed(version) ? 'It can still be attached whole, or cut below.' : null
}

const UNPREVIEWED = 'too long or too large to preview'

/** A version's state as the operator reads it; a usable file with no previews isn't at fault. */
export function versionStateText(version: Pick<MediaVersionDto, 'kind' | 'media_type' | 'state'>) {
  return isUnpreviewed(version) ? UNPREVIEWED : wordedState(version.state)
}

/** Whether a file is usable whole though the decoder made no previews of it. */
export const isUnpreviewed = (version: Pick<MediaVersionDto, 'kind' | 'media_type' | 'state'>) =>
  version.state !== 'ready' && isUsableVersion(version)

const wordedState = (state: MediaVersionDto['state']) => state.replaceAll('_', ' ')

/**
 * The crops and extracts of a list, oldest first, that aren't made: each still being made, and a
 * failure until the same crop, or any pages of the same file, are asked for again.
 */
export function unfinishedDerivations(derivations: readonly Derivation[]) {
  const newest = new Map(derivations.map((item) => [tryKey(item), item]))
  return derivations.filter(
    (item) =>
      item.state === 'queued' || (item.state !== 'ready' && newest.get(tryKey(item)) === item),
  )
}

/** What a later try replaces: any cut of the file, or the same crop, sent from canonical bytes. */
const tryKey = ({ recipe, evidence_id: file }: Derivation) =>
  recipe.version === 'pdf-page-extract/1' ? file : JSON.stringify(recipe)

/** What a version of a file is, beside the file's own name. */
export function versionKindText(version: Pick<MediaVersionDto, 'kind' | 'recipe'>) {
  if (version.kind === 'original') {
    return 'Original'
  }
  const pages = extractedPages(version)
  return pages ? `P${pages.slice(1)}` : 'Documentary crop'
}

/** What a crop or extract still being made, or refused, says on Capture. */
export function derivationText({ recipe, state, extract_failure: failure }: Derivation) {
  if (recipe.version !== 'pdf-page-extract/1') {
    return `Crop preparation: ${wordedState(state)}`
  }
  const pages = pageRangeText(recipe)
  if (failure) {
    return `Couldn’t cut ${pages}: ${FAILURES[failure]}`
  }
  return state === 'queued' ? `Cutting ${pages}…` : `Couldn’t cut ${pages}. Try again.`
}

/** The range typed, or why it can't be cut; `length` is 0 when the document's isn't known. */
export function parsePageRange(first: string, last: string, length: number): PageRange | string {
  const pages = [first, last.trim() || first].map((text) => text.trim())
  if (!pages.every((text) => /^[1-9][0-9]{0,3}$/.test(text))) {
    return 'Enter whole page numbers, starting from 1.'
  }
  const [first_page, last_page] = pages.map(Number)
  if (Math.max(first_page, last_page) > PDF_SOURCE_MAX_PAGES) {
    return `Enter page numbers up to ${PDF_SOURCE_MAX_PAGES}. Pages of a longer document can’t be cut.`
  }
  if (length && Math.max(first_page, last_page) > length) {
    return `This document has ${length} pages.`
  }
  const range = { first_page, last_page }
  const refusal = pdfExtractRangeRefusal(range)
  if (refusal === 'page_range_invalid') {
    return 'The last page can’t come before the first.'
  }
  return refusal ? `Choose at most ${PDF_EXTRACT_MAX_PAGES} pages.` : range
}
