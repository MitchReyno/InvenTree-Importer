import type { SessionHistoryDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { belowPage, joinBriefs, mergeNewestPage, type HeldHistory } from './session-history'

/** The session page's newest read: what is held since, and the page as it was read. */
export type NewestRead = HeldHistory & { readOrder: number; page: SessionHistoryDto }

/** One read of every page from the newest down, which has no gaps and stands as one. */
export type RangeRead = HeldHistory & { readOrder: number }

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
    stream_cursor: first.stream_cursor,
  }
}

/** The history to show: the newest page, over what the range read below it. */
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

  return { ...mergeNewestPage(range, newest.page), readOrder: newest.readOrder }
}

/** Whether entries show from below the newest page, which that page's own reads don't cover. */
export function showsOlder(newest: NewestRead | undefined, shown: HeldHistory | undefined) {
  const oldest = shown?.entries.at(-1)

  return (
    newest !== undefined &&
    oldest !== undefined &&
    !newest.page.entries.some(({ id }) => id === oldest.id)
  )
}
