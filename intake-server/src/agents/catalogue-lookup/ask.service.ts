import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { sleep } from '#/time/clock.ts'
import type { SessionPrincipal } from '#/agents/tools/capability.service.ts'
import { categoryCheck, tagCheck, type AnsweredSearch } from './category-check.ts'
import {
  CATALOGUE_LOOKUP_WAIT_MS,
  CATALOGUE_LOOKUPS_PER_ATTEMPT,
  type LookupRequest,
} from './lookup-model.ts'
import {
  countLookups,
  endLookup,
  insertLookup,
  selectAnsweredSearches,
  selectLookup,
} from './lookups.repository.ts'

const POLL_MS = 200

/**
 * Asks the web process to look InvenTree's catalogue up, and returns the request's ID, or null
 * once the attempt has made all it may. The caller holds the attempt's lock, so the count is exact.
 */
export async function requestLookup(
  client: PoolClient,
  config: ProcessingConfig,
  principal: Pick<SessionPrincipal, 'attemptId' | 'batchId'>,
  request: LookupRequest,
) {
  const { count, now } = await countLookups(client, principal.attemptId)
  if (count >= CATALOGUE_LOOKUPS_PER_ATTEMPT) {
    return null
  }
  const id = randomUUID()
  await insertLookup(client, {
    id,
    attemptId: principal.attemptId,
    batchId: principal.batchId,
    actorId: config.actorId,
    targetId: config.targetId,
    targetContextId: config.targetContextId,
    expiresAt: new Date(now.getTime() + CATALOGUE_LOOKUP_WAIT_MS),
    ...request,
  })
  return id
}

export type SettledLookup = NonNullable<Awaited<ReturnType<typeof selectLookup>>>

/**
 * The lookup once it is settled. One still pending at its expiry is settled as `expired` here, so
 * an answer that arrives later can't count. Holds no transaction while it waits.
 */
export async function settledLookup(pool: Pool, id: string): Promise<SettledLookup> {
  for (;;) {
    const lookup = await selectLookup(pool, id)
    if (!lookup) {
      throw new Error('catalogue_lookup_missing')
    }
    if (lookup.state !== 'pending') {
      return lookup
    }
    if (lookup.late) {
      await endLookup(pool, id, 'expired')
    } else {
      await sleep(POLL_MS)
    }
  }
}

type SearchRow = Awaited<ReturnType<typeof selectAnsweredSearches>>[number]

const answered = ({ query, matches, total }: SearchRow) => ({
  query,
  // Links alone have no name, and none is searched for by words.
  matches: matches as AnsweredSearch['matches'],
  total: total!,
})

/** What the attempt's answered searches say about a category it proposes as new. */
export async function checkNewCategory(client: PoolClient, attemptId: string, name: string) {
  const searches = await selectAnsweredSearches(client, attemptId, 'category')
  return categoryCheck(name, searches.map(answered))
}

/** What they say about each tag it suggests, in their order; null when it suggests none. */
export async function checkTags(
  client: PoolClient,
  attemptId: string,
  tags: readonly { name: string }[] | undefined,
) {
  if (!tags) {
    return null
  }
  const searches = (await selectAnsweredSearches(client, attemptId, 'tag')).map(answered)
  return tags.map(({ name }) => tagCheck(name, searches))
}
