import type { PoolClient } from 'pg'
import {
  BRIEF_MAX_PAGES,
  validate,
  type BriefEntryDto,
  type BriefPageDto,
  type SealedBriefDto,
  type SessionBriefDto,
} from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { fail, failDamaged, sealed, unseal } from '#/processing/model.ts'
import {
  deleteOlderBriefViews,
  insertBriefView,
  insertInputPage,
  selectBriefView,
  selectInputPage,
  selectLatestBriefView,
} from './brief-pages.repository.ts'

/** Entries are packed into pages of about this; an entry larger than it has a page of its own. */
export const BRIEF_PAGE_MAX_BYTES = 32 * 1024
/**
 * The largest one entry may be. It covers the largest entries capture allows, such as a note of
 * 8,192 code points that each escape to six bytes, or an evidence item read in many regions.
 */
export const BRIEF_ENTRY_MAX_BYTES = 192 * 1024
/** A stored page's sealed bytes stay within this, matching `processing_input_page`'s bound. */
const BRIEF_PAGE_STORE_MAX_BYTES = 256 * 1024
/** The opening renders the brief within this, and summarises what is past it. */
export const BRIEF_OPENING_MAX_BYTES = 48 * 1024
/** A kept current view may be at most this, which bounds the store per view. */
export const BRIEF_VIEW_MAX_BYTES = 2 * 1024 * 1024
/** Current views kept per attempt; reading another drops the oldest. */
export const BRIEF_VIEWS_PER_ATTEMPT = 4

/** One page of a brief with its sealed bytes and digest. */
export interface SealedBriefPage {
  page: BriefPageDto
  bytes: Buffer
  digest: Buffer
}

function entryBytes(entry: BriefEntryDto) {
  return Buffer.byteLength(canonicalRecord(entry), 'utf8')
}

/**
 * Splits a brief's entries into pages, in order, packing each to about `BRIEF_PAGE_MAX_BYTES`;
 * an entry larger than that has a page to itself. An entry past `BRIEF_ENTRY_MAX_BYTES`, or a
 * brief past `BRIEF_MAX_PAGES`, is over capacity.
 */
export function briefPages(brief: SessionBriefDto): SealedBriefPage[] {
  const groups: BriefEntryDto[][] = [[]]
  let used = 0
  for (const entry of brief.entries) {
    const size = entryBytes(entry)
    if (size > BRIEF_ENTRY_MAX_BYTES) {
      fail('processing_input_capacity', 422)
    }
    const pageHasEntries = groups[groups.length - 1].length > 0
    if (pageHasEntries && used + size > BRIEF_PAGE_MAX_BYTES) {
      groups.push([])
      used = 0
    }
    groups[groups.length - 1].push(entry)
    used += size
  }
  if (groups.length > BRIEF_MAX_PAGES) {
    fail('processing_input_capacity', 422)
  }
  return groups.map((entries, offset) => {
    const page: BriefPageDto = {
      schema_version: 'bench-intake-brief-page/1',
      index: offset + 1,
      entries,
    }
    const { bytes, digest } = sealed(page)
    return { page, bytes, digest }
  })
}

/** The brief's digest: SHA-256 of its canonical bytes, which a page token is bound to. */
export function briefDigest(brief: SessionBriefDto) {
  return sealed(brief).digest.toString('hex')
}

/**
 * The brief as an input seals it, with its first `inline` pages' entries in the manifest; the
 * caller stores the rest in `processing_input_page`.
 */
export function sealBrief(
  brief: SessionBriefDto,
  pages: readonly SealedBriefPage[],
  inline: number,
): SealedBriefDto {
  return {
    schema_version: brief.schema_version,
    stage: brief.stage,
    lot_id: brief.lot_id,
    revision: brief.revision,
    sections: brief.sections,
    sha256: briefDigest(brief),
    pages: pages.map((page, offset) => ({
      index: page.page.index,
      sha256: page.digest.toString('hex'),
      entry_count: page.page.entries.length,
      ...(offset < inline ? { entries: page.page.entries } : {}),
    })),
  }
}

/** A sealed brief's page, from the manifest or the input's page store, checked against its digest. */
export async function sealedBriefPage(
  client: PoolClient,
  inputId: string,
  brief: SealedBriefDto,
  index: number,
): Promise<BriefEntryDto[]> {
  const sealedPage = brief.pages.find((page) => page.index === index)
  if (!sealedPage) {
    fail('brief_page_not_found', 404)
  }
  if (sealedPage.entries) {
    return sealedPage.entries
  }
  const rows = await selectInputPage(client, inputId, index)
  const row = rows.rows[0] ?? failDamaged('processing_input_page_missing')
  if (row.page_digest.toString('hex') !== sealedPage.sha256) {
    failDamaged('processing_input_page_corrupt')
  }
  const value = unseal(row.page_bytes, row.page_digest, BRIEF_PAGE_STORE_MAX_BYTES)
  validate('BriefPage', value)
  const page = value as BriefPageDto
  if (page.index !== index || page.entries.length !== sealedPage.entry_count) {
    failDamaged('processing_input_page_corrupt')
  }
  return page.entries
}

/** Writes the pages a sealed brief keeps outside its manifest, with the input. */
export async function storeInputPages(
  client: PoolClient,
  inputId: string,
  pages: readonly SealedBriefPage[],
) {
  for (const page of pages) {
    await insertInputPage(client, inputId, page.page.index, page.bytes, page.digest)
  }
}

/** Whether a current view is within the bound a kept view may be. */
export function briefViewKeepable(brief: SessionBriefDto) {
  return sealed(brief).bytes.length <= BRIEF_VIEW_MAX_BYTES
}

/**
 * Keeps a current view for the attempt, so its later pages come from the same brief after an
 * edit. The attempt keeps its `BRIEF_VIEWS_PER_ATTEMPT` most recently read views; the rest go. A view
 * past `BRIEF_VIEW_MAX_BYTES` is not kept, and the read is refused as unavailable.
 */
export async function keepCurrentView(
  client: PoolClient,
  attemptId: string,
  brief: SessionBriefDto,
): Promise<boolean> {
  const { bytes, digest } = sealed(brief)
  if (bytes.length > BRIEF_VIEW_MAX_BYTES) {
    return false
  }
  await insertBriefView(client, attemptId, digest, bytes)
  await deleteOlderBriefViews(client, attemptId, BRIEF_VIEWS_PER_ATTEMPT)
  return true
}

/** A kept current view by its digest, or null when it is no longer kept. */
export async function keptCurrentView(
  client: PoolClient,
  attemptId: string,
  digestHex: string,
): Promise<SessionBriefDto | null> {
  const rows = await selectBriefView(client, attemptId, Buffer.from(digestHex, 'hex'))
  return storedView(rows.rows[0])
}

function storedView(row: { brief_bytes: Buffer; brief_digest: Buffer } | undefined) {
  if (!row) {
    return null
  }
  const value = unseal(row.brief_bytes, row.brief_digest, BRIEF_VIEW_MAX_BYTES)
  validate('SessionBrief', value)
  return value as SessionBriefDto
}

/**
 * The entries of the brief the attempt read last: its latest current view, or its sealed brief when
 * it has read no other.
 */
export async function lastReadEntries(
  client: PoolClient,
  attemptId: string,
  inputId: string,
  brief: SealedBriefDto,
): Promise<BriefEntryDto[]> {
  const latest = storedView((await selectLatestBriefView(client, attemptId)).rows[0])
  if (latest) {
    return latest.entries
  }
  const entries: BriefEntryDto[] = []
  for (const page of brief.pages) {
    entries.push(...(await sealedBriefPage(client, inputId, brief, page.index)))
  }
  return entries
}

/** What a page token names: an attempt's sealed or kept current view, and the page to read. */
export interface BriefPageCursor {
  attemptId: string
  view: 'sealed' | 'current'
  digest: string
  page: number
}

/** A token is the cursor's canonical JSON in base64url; the reader checks it names its own view. */
export function pageToken(cursor: BriefPageCursor) {
  return Buffer.from(canonicalRecord(cursor), 'utf8').toString('base64url')
}

/** The cursor a token names, or null for a token this server didn't issue in this shape. */
export function readPageToken(token: string): BriefPageCursor | null {
  let value: unknown
  try {
    value = strictJson(Buffer.from(token, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const cursor = value as Record<string, unknown>
  const shaped =
    Object.keys(cursor).length === 4 &&
    typeof cursor.attemptId === 'string' &&
    (cursor.view === 'sealed' || cursor.view === 'current') &&
    typeof cursor.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(cursor.digest) &&
    Number.isSafeInteger(cursor.page) &&
    (cursor.page as number) >= 1 &&
    (cursor.page as number) <= BRIEF_MAX_PAGES
  return shaped ? (cursor as unknown as BriefPageCursor) : null
}

/**
 * The opening's part of a sealed brief: the most leading entries from its manifest pages whose
 * rendered brief, with `rest` naming where the remainder is, fits `BRIEF_OPENING_MAX_BYTES`.
 */
export function openingBrief(
  brief: SealedBriefDto,
  rest: (page: number, shown: number, total: number) => unknown,
  budget = BRIEF_OPENING_MAX_BYTES,
) {
  const inline: { entry: BriefEntryDto; page: number }[] = []
  let firstStoredPage: number | null = null
  for (const page of brief.pages) {
    if (!page.entries) {
      firstStoredPage = page.index
      break
    }
    for (const entry of page.entries) {
      inline.push({ entry, page: page.index })
    }
  }
  const total = brief.pages.reduce((sum, page) => sum + page.entry_count, 0)

  const render = (count: number) => {
    const restPage = count < inline.length ? inline[count].page : firstStoredPage
    return {
      revision: brief.revision,
      sha256: brief.sha256,
      sections: brief.sections,
      entries: inline.slice(0, count).map((item) => item.entry),
      rest: restPage === null ? null : rest(restPage, count, total),
    }
  }

  const fits = (count: number) => Buffer.byteLength(JSON.stringify(render(count)), 'utf8') <= budget

  // The rendered size grows with the count, so the largest count that fits is found by halving.
  let low = 0
  let high = inline.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(middle)) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return render(low)
}
