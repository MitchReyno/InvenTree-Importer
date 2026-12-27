/** How long a session waits for one lookup. The web process never answers one past it. */
export const CATEGORY_LOOKUP_WAIT_MS = 15_000

/** The lookups one session attempt may make: a few searches and a read for each lot of a group. */
export const CATEGORY_LOOKUPS_PER_ATTEMPT = 60

/** Research stops adding categories here, which leaves the operator room under the batch's limit. */
export const RESEARCH_OBSERVATION_CAPACITY = 80

/**
 * `answered` holds a search's matches or the category saved. The rest say why there is none:
 * InvenTree has no such category, it holds only subcategories, the batch has no room, InvenTree
 * couldn't be read, or the session stopped waiting.
 */
export type CategoryLookupState =
  'pending' | 'answered' | 'not_found' | 'parent_only' | 'full' | 'unavailable' | 'expired'

/** An InvenTree category as a search found it. */
export interface FoundCategory {
  pk: string
  name: string
  path: string
  structural: boolean
}

export type CategoryLookupRequest = { query: string } | { categoryPk: string }
