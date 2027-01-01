import type { MatchListResult, MatchReader } from '#/inventory/match-reads.ts'
import type { MatchListOperation } from '#/inventory/transport.ts'

/** Rows a search reads at a time, the transport's largest page. */
export const LIST_PAGE = 100
/** Pages a search takes: a short text can match many others. */
const MAX_PAGES = 5

/** Why a search said nothing: a list not read in full, or one too long to read. */
export type Unsearched = 'unknown' | 'too_many'

/** One page of a search. A list without pages has only its first. */
export function pageOf(operation: MatchListOperation, page: number): MatchListOperation {
  return 'offset' in operation ? { ...operation, offset: page * LIST_PAGE } : operation
}

/**
 * What `find` finds in a list, or null when the whole list was read without it. A list that spans
 * pages counts as whole when its total held and every row came once: a row missed by a change
 * between pages is still refused by InvenTree when the create is sent.
 */
export async function searchList<Row extends { pk: string }, Found>(
  reader: MatchReader,
  operation: MatchListOperation,
  find: (rows: Row[]) => Found | null,
): Promise<Found | Unsearched | null> {
  const seen = new Set<string>()
  let total: number | undefined
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = (await reader.list(pageOf(operation, page))) as MatchListResult<Row>
    if (result.kind !== 'found' || (total !== undefined && result.count !== total)) {
      return 'unknown'
    }
    total = result.count
    const before = seen.size
    result.rows.forEach((row) => seen.add(row.pk))
    if (seen.size !== before + result.rows.length) {
      return 'unknown'
    }
    const found = find(result.rows)
    if (found !== null) {
      return found
    }
    if (seen.size === total) {
      return null
    }
    if (!result.rows.length) {
      return 'unknown'
    }
  }
  return 'too_many'
}
