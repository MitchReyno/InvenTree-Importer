import { inventreeTagKey, type CategoryCheckDto } from '@invimport/contracts'

/** A search InvenTree answered: `total` over the matches held means the answer was partial. */
export interface AnsweredSearch {
  /** Null for a list of every record, which only tags have. */
  query: string | null
  matches: readonly { name: string }[]
  total: number
}

type Fold = (text: string) => string

const folded: Fold = (text) => text.trim().toLowerCase()

/**
 * Whether a full answer to `query` must hold any record called `name`. InvenTree requires each
 * word, split at spaces and commas, somewhere in the fields it searches, the name among them
 * (`search_smart_split`, rest_framework/filters.py). It reads a quoted phrase as one word, so a
 * query with a quote or backslash is never taken to.
 */
function covers(query: string | null, name: string, fold: Fold) {
  if (query === null) {
    return true
  }
  if (/["'\\]/.test(query)) {
    return false
  }
  return fold(query.trim())
    .split(/[\s,]+/)
    .every((word) => fold(name).includes(word))
}

function nameCheck(
  name: string,
  searches: readonly AnsweredSearch[],
  fold: Fold,
): CategoryCheckDto {
  if (searches.some(({ matches }) => matches.some((found) => fold(found.name) === fold(name)))) {
    return 'name_exists'
  }
  const checked = searches.some(
    ({ query, matches, total }) => total <= matches.length && covers(query, name, fold),
  )
  return checked ? 'checked' : 'unchecked'
}

/** What a session's answered searches establish about the name of a category it calls new. */
export const categoryCheck = (name: string, searches: readonly AnsweredSearch[]) =>
  nameCheck(name, searches, folded)

/** What they establish about a tag it suggests, which InvenTree compares its own way. */
export const tagCheck = (name: string, searches: readonly AnsweredSearch[]) =>
  nameCheck(name, searches, inventreeTagKey)
