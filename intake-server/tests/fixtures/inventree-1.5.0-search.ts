import { tagKey } from '@invimport/contracts'
import type { Json } from './inventree-1.5.0-shared.ts'

// A list's text search and name order, as 1.5.0 does them.

/**
 * A search's words as `search_smart_split` gives them (rest_framework/filters.py in DRF 3.17.1):
 * split at spaces and, outside quotes, at commas. `InvenTreeSearchFilter.get_search_terms`
 * (InvenTree/filters.py) then trims each and drops blank ones.
 */
export function searchWords(search: string): string[] {
  // `smart_split_re`, django/utils/text.py in Django 5.2.16.
  const terms = search.match(
    /(?:[^\s'"]*(?:(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')[^\s'"]*)+)|\S+/g,
  )
  return (terms ?? [])
    .map((term) => term.replace(/^,+|,+$/g, ''))
    .flatMap((term) => {
      const quote = term[0]
      return (quote === '"' || quote === "'") && term.endsWith(quote)
        ? [term.slice(1, -1).replaceAll(`\\${quote}`, quote).replaceAll('\\\\', '\\')]
        : term.split(',')
    })
    .map((word) => word.trim())
    .filter((word) => word !== '')
}

/**
 * Rows that hold every word in one field or another, in any case (`location_list_search_*.json`),
 * compared in PostgreSQL's upper case, as tags are.
 */
export function found(rows: Json[], fields: string[], search: string | null) {
  const words = searchWords(search ?? '').map((word) => tagKey(word))
  return rows.filter((row) =>
    words.every((word) => fields.some((name) => tagKey(String(row[name])).includes(word))),
  )
}

const collator = new Intl.Collator('en')

/** `location_list.json`: by name whatever its case, then by PK (`get_ordering`, InvenTree/filters.py). */
export function byName(left: Json, right: Json) {
  return (
    collator.compare(String(left.name), String(right.name)) || Number(left.pk) - Number(right.pk)
  )
}
