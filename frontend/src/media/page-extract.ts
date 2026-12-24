import {
  isUsableVersion,
  PDF_EXTRACT_MAX_PAGES,
  pdfExtractRangeRefusal,
  type PdfExtractFailureDto,
} from '@invimport/contracts/media'
import type { MediaSnapshotDto, MediaVersionDto } from '@invimport/contracts'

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

export function pageRangeText({ first_page: first, last_page: last }: PageRange) {
  return first === last ? `page ${first}` : `pages ${first}–${last}`
}

/** The pages an extract holds, or null for any other version. */
export function extractedPages(version: Pick<MediaVersionDto, 'recipe'>) {
  return version.recipe?.version === 'pdf-page-extract/1' ? pageRangeText(version.recipe) : null
}

/** What a crop or extract still being made, or refused, says on Capture. */
export function derivationText({ recipe, state, extract_failure: failure }: Derivation) {
  if (recipe.version !== 'pdf-page-extract/1') {
    return `Crop preparation: ${state.replaceAll('_', ' ')}`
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
