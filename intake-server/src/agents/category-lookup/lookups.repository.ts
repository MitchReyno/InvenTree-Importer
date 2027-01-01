import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, gt, isNotNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { agentCategoryLookups } from '#/agents/schema.ts'
import {
  type CategoryLookupRequest,
  type CategoryLookupState,
  type FoundCategory,
} from './lookup-model.ts'

type Scope = { actorId: string; targetId: string; targetContextId: string }

/** The database's clock decides expiry, since two processes compare it. */
const databaseNow = sql`clock_timestamp()`

/** Names only the columns the runner may insert, so it can't store an outcome. */
export function insertLookup(
  client: PoolClient,
  lookup: Scope & {
    id: string
    attemptId: string
    batchId: string
    expiresAt: Date
  } & CategoryLookupRequest,
) {
  return client.query(
    `INSERT INTO agent_category_lookup
       (id,attempt_id,batch_id,actor_id,target_id,target_context_id,query,category_pk,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      lookup.id,
      lookup.attemptId,
      lookup.batchId,
      lookup.actorId,
      lookup.targetId,
      lookup.targetContextId,
      'query' in lookup ? lookup.query : null,
      'categoryPk' in lookup ? lookup.categoryPk : null,
      lookup.expiresAt,
    ],
  )
}

/** How many lookups an attempt has made, and the database's time, which their expiry goes by. */
export async function countLookups(client: PoolClient, attemptId: string) {
  const [row] = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        count: sql<number>`count(*)::int`,
        now: sql`clock_timestamp()`.mapWith(agentCategoryLookups.createdAt),
      })
      .from(agentCategoryLookups)
      .where(eq(agentCategoryLookups.attemptId, attemptId)),
  )
  return { count: row!.count, now: row!.now as Date }
}

export async function selectLookup(client: Pool | PoolClient, id: string) {
  const [row] = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        state: agentCategoryLookups.state,
        matches: agentCategoryLookups.matches,
        total: agentCategoryLookups.total,
        observationId: agentCategoryLookups.observationId,
        late: sql<boolean>`${agentCategoryLookups.expiresAt} <= clock_timestamp()`,
      })
      .from(agentCategoryLookups)
      .where(eq(agentCategoryLookups.id, id)),
  )
  return row
}

/** Ends a lookup the session stops waiting for, unless it was answered first. */
export function endLookup(client: Pool | PoolClient, id: string, state: CategoryLookupState) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentCategoryLookups)
      .set({ state, settledAt: databaseNow })
      .where(and(eq(agentCategoryLookups.id, id), eq(agentCategoryLookups.state, 'pending'))),
  )
}

/** The scope's lookups still waited for, oldest first. */
export function selectPendingLookups(client: Pool, scope: Scope, limit: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: agentCategoryLookups.id,
        batchId: agentCategoryLookups.batchId,
        query: agentCategoryLookups.query,
        categoryPk: agentCategoryLookups.categoryPk,
      })
      .from(agentCategoryLookups)
      .where(
        and(
          eq(agentCategoryLookups.state, 'pending'),
          gt(agentCategoryLookups.expiresAt, databaseNow),
          eq(agentCategoryLookups.actorId, scope.actorId),
          eq(agentCategoryLookups.targetId, scope.targetId),
          eq(agentCategoryLookups.targetContextId, scope.targetContextId),
        ),
      )
      .orderBy(asc(agentCategoryLookups.createdAt), asc(agentCategoryLookups.id))
      .limit(limit),
  )
}

export type LookupOutcome =
  | { state: 'answered'; matches: FoundCategory[]; total: number }
  | { state: 'answered'; observationId: string }
  | { state: Exclude<CategoryLookupState, 'pending' | 'answered' | 'expired'> }

/** Keeps a lookup's outcome while the session still waits for it; a late one changes nothing. */
export function settleLookup(client: Pool, id: string, outcome: LookupOutcome) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentCategoryLookups)
      .set({ ...outcome, settledAt: databaseNow })
      .where(
        and(
          eq(agentCategoryLookups.id, id),
          eq(agentCategoryLookups.state, 'pending'),
          gt(agentCategoryLookups.expiresAt, databaseNow),
        ),
      ),
  )
}

/** An attempt's answered searches, for what they establish about a new category's name. */
export function selectAnsweredSearches(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        query: agentCategoryLookups.query,
        matches: agentCategoryLookups.matches,
        total: agentCategoryLookups.total,
      })
      .from(agentCategoryLookups)
      .where(
        and(
          eq(agentCategoryLookups.attemptId, attemptId),
          eq(agentCategoryLookups.state, 'answered'),
          isNotNull(agentCategoryLookups.query),
        ),
      ),
  )
}
