import { storableText } from '#/db/storable-text.ts'
import { ToolRefusal } from './refusal.ts'

/** The words of a search of InvenTree, refused when they aren't plain text. */
export function searchWords(search: string) {
  const query = search.trim()
  if (!query || /\p{Cc}/u.test(query) || !storableText(query)) {
    throw new ToolRefusal('validation_failed', 'Search by plain text.', [
      { path: '/search', rule: 'schema', reason: 'Give words, without line breaks or tabs.' },
    ])
  }
  return query
}
