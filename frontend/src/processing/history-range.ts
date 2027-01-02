import type { SessionHistoryDto, SessionHistoryEntryDto } from '@invimport/contracts'
import {
  belowPage,
  joinBriefs,
  mergeNewestPage,
  sharesRow,
  type HeldHistory,
} from './session-history'

/**
 * The session page's newest read: the page as it was read, joined to what was showing then, and the
 * oldest entry shown so far, which the range is read down to even when the join had to drop it.
 */
export type NewestRead = HeldHistory & {
  readOrder: number
  page: SessionHistoryDto
  reach: SessionHistoryEntryDto | undefined
}

/** One read of every page from the newest down, which has no gaps and stands as one. */
export type RangeRead = HeldHistory & { readOrder: number; readAt: number }

/** Whether a page reaches down to an entry, or past where it was. */
function reaches(page: SessionHistoryDto, entry: SessionHistoryEntryDto) {
  const oldest = page.entries.at(-1)

  return (
    page.entries.some(({ id }) => id === entry.id) || (oldest !== undefined && oldest.at < entry.at)
  )
}

/**
 * Reads pages from the newest down to `through`, and one more when `further` is asked for. What it
 * returns counts as read when the first page was, so nothing since then is taken as covered.
 */
export async function readRange(
  readPage: (before?: string) => Promise<SessionHistoryDto>,
  readOrder: number,
  { through, further }: { through: SessionHistoryEntryDto | undefined; further: boolean },
): Promise<RangeRead> {
  const readAt = Date.now()
  const first = await readPage()
  const pages = [first]
  let reached = through === undefined || reaches(first, through)
  let more = further
  for (;;) {
    const last = pages.at(-1)!
    // A full page's own end is worth reading from only when asked; otherwise nothing is there.
    const next = reached && more ? belowPage(last) : last.before
    if (next === undefined || (reached && !more)) {
      break
    }
    more &&= !reached
    const page = await readPage(next)
    if (page.before === next) {
      // Each page ends below the last, so this would be read for ever.
      throw new Error('history_page_did_not_advance')
    }
    pages.push(page)
    reached ||= reaches(page, through!)
  }
  const last = pages.at(-1)!
  const below = belowPage(last)
  const known = new Set<string>()
  const entries = pages
    .flatMap((page) => page.entries)
    .filter(({ id }) => !known.has(id) && known.add(id))

  return {
    session: first.session,
    entries,
    ...pages.reduce<Pick<HeldHistory, 'briefs'>>(
      (joined, page) => joinBriefs(joined.briefs, page.briefs),
      {},
    ),
    ...(last.before ? { before: last.before } : {}),
    ...(below ? { below } : {}),
    readOrder,
    readAt,
    stream_cursor: first.stream_cursor,
  }
}

/**
 * The older of a list's last entry and `reach`. Rows saved together share a time, so a tie goes to
 * the list's last only when the list holds `reach` above it.
 */
function oldestOf(
  entries: readonly SessionHistoryEntryDto[],
  reach: SessionHistoryEntryDto | undefined,
) {
  const last = entries.at(-1)
  if (!last || !reach) {
    return last ?? reach
  }
  if (last.at !== reach.at) {
    return last.at < reach.at ? last : reach
  }

  return entries.some(({ id }) => id === reach.id) ? last : reach
}

/** The oldest entry shown so far, by either read. */
export const reachOf = (newest: NewestRead | undefined, range: RangeRead | undefined) =>
  oldestOf(range?.entries ?? [], newest?.reach)

/** A newest page joined to what both reads showed when it landed. */
export function joinNewest(
  page: SessionHistoryDto,
  readOrder: number,
  newest: NewestRead | undefined,
  range: RangeRead | undefined,
): NewestRead {
  const joined = mergeNewestPage(shownHistory(newest, range), page)

  return {
    ...joined,
    readOrder,
    page,
    reach: page.before ? oldestOf(joined.entries, reachOf(newest, range)) : page.entries.at(-1),
  }
}

/** The history to show: the newest page, over what was last read below it. */
export function shownHistory(
  newest: NewestRead | undefined,
  range: RangeRead | undefined,
): HeldHistory | undefined {
  if (!newest || !range) {
    return newest
  }
  if (range.readOrder > newest.readOrder) {
    return range
  }

  // Too many new rows for the range to meet the page: what was joined as they arrived still does.
  return sharesRow(range, newest.page)
    ? { ...mergeNewestPage(range, newest.page), readOrder: newest.readOrder }
    : newest
}

/** Whether entries from below the newest page show, or did, which its own reads don't cover. */
export function needsRange(newest: NewestRead | undefined, range: RangeRead | undefined) {
  const reach = reachOf(newest, range)
  if (!newest || !reach) {
    return false
  }
  // A page with nothing older was the whole history, until a later range found a row below it.
  const wholeHistory = newest.page.before === undefined
  const foundSince = range !== undefined && range.readOrder > newest.readOrder

  return (!wholeHistory || foundSince) && !newest.page.entries.some(({ id }) => id === reach.id)
}
