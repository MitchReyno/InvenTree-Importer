import type { CategoryCheckDto } from '@invimport/contracts'
import type { FoundCategory } from './lookup-model.ts'

/** A search InvenTree answered: `total` over the matches held means the answer was partial. */
export interface AnsweredSearch {
  query: string
  matches: readonly Pick<FoundCategory, 'name'>[]
  total: number
}

const folded = (text: string) => text.trim().toLowerCase()

/**
 * Whether a full answer to `query` must hold any category called `name`. InvenTree requires each
 * word, split at spaces and commas, somewhere in the name, path or description
 * (`search_smart_split`, rest_framework/filters.py). It reads a quoted phrase as one word, so a
 * query with a quote or backslash is never taken to.
 */
function covers(query: string, name: string) {
  if (/["'\\]/.test(query)) {
    return false
  }
  return folded(query)
    .split(/[\s,]+/)
    .every((word) => folded(name).includes(word))
}

/** What a session's answered searches establish about the name of a category it calls new. */
export function categoryCheck(name: string, searches: readonly AnsweredSearch[]): CategoryCheckDto {
  if (
    searches.some(({ matches }) => matches.some((found) => folded(found.name) === folded(name)))
  ) {
    return 'name_exists'
  }
  const checked = searches.some(
    ({ query, matches, total }) => total <= matches.length && covers(query, name),
  )
  return checked ? 'checked' : 'unchecked'
}
