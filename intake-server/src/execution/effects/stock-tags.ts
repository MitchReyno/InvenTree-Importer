import { tagSetsMatch } from '#/inventory/tags.ts'
import { recordGone, responseObject, responsePk } from '#/execution/response.ts'

/** The journalled specification of a tags step's read; `step` keeps each read's bytes distinct. */
export interface TagsReadSpecification {
  kind: 'get_tagged_stock'
  step: 'before_tags' | 'read_back'
  pk: string
}

/** What one read of an item with its tags proves about the tags a plan would set. */
export type TagsFound = 'none' | 'planned' | 'other' | 'gone' | 'unreadable'

/** Only a reply naming the item with a list of tags, or its deletion, proves anything. */
export function classifyTags(
  status: number,
  bytes: Buffer,
  pk: string,
  planned: readonly string[],
): TagsFound {
  if (recordGone(status, bytes, 'StockItem')) {
    return 'gone'
  }
  if (status !== 200) {
    return 'unreadable'
  }
  let tags: unknown
  try {
    const row = responseObject(bytes)
    if (responsePk(row.pk) !== pk) {
      return 'unreadable'
    }
    tags = row.tags
  } catch {
    return 'unreadable'
  }
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string')) {
    return 'unreadable'
  }
  if (!tags.length) {
    return 'none'
  }
  return tagSetsMatch(planned, tags) ? 'planned' : 'other'
}
