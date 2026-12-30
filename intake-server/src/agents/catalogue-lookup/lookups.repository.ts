import type { Pool, PoolClient } from 'pg'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { agentCatalogueLookups } from '#/agents/schema.ts'
import {
  type CatalogueLookupModel,
  type CatalogueLookupState,
  type FoundRecord,
  type FoundTag,
  type LookupRequest,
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
  } & LookupRequest,
) {
  return client.query(
    `INSERT INTO agent_catalogue_lookup
       (id,attempt_id,batch_id,actor_id,target_id,target_context_id,model,query,pk,category,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      lookup.id,
      lookup.attemptId,
      lookup.batchId,
      lookup.actorId,
      lookup.targetId,
      lookup.targetContextId,
      lookup.model,
      'query' in lookup ? lookup.query : null,
      'pk' in lookup ? lookup.pk : null,
      'category' in lookup ? lookup.category : null,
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
        now: sql`clock_timestamp()`.mapWith(agentCatalogueLookups.createdAt),
      })
      .from(agentCatalogueLookups)
      .where(eq(agentCatalogueLookups.attemptId, attemptId)),
  )
  return { count: row!.count, now: row!.now as Date }
}

export async function selectLookup(client: Pool | PoolClient, id: string) {
  const [row] = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        state: agentCatalogueLookups.state,
        matches: agentCatalogueLookups.matches,
        total: agentCatalogueLookups.total,
        observationId: agentCatalogueLookups.observationId,
        templateObservationId: agentCatalogueLookups.templateObservationId,
        late: sql<boolean>`${agentCatalogueLookups.expiresAt} <= clock_timestamp()`,
      })
      .from(agentCatalogueLookups)
      .where(eq(agentCatalogueLookups.id, id)),
  )
  return row
}

/** Ends a lookup the session stops waiting for, unless it was answered first. */
export function endLookup(client: Pool | PoolClient, id: string, state: CatalogueLookupState) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentCatalogueLookups)
      .set({ state, settledAt: databaseNow })
      .where(and(eq(agentCatalogueLookups.id, id), eq(agentCatalogueLookups.state, 'pending'))),
  )
}

/** The scope's lookups still waited for, oldest first. */
export function selectPendingLookups(client: Pool, scope: Scope, limit: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: agentCatalogueLookups.id,
        batchId: agentCatalogueLookups.batchId,
        model: agentCatalogueLookups.model,
        query: agentCatalogueLookups.query,
        pk: agentCatalogueLookups.pk,
        category: agentCatalogueLookups.category,
      })
      .from(agentCatalogueLookups)
      .where(
        and(
          eq(agentCatalogueLookups.state, 'pending'),
          gt(agentCatalogueLookups.expiresAt, databaseNow),
          eq(agentCatalogueLookups.actorId, scope.actorId),
          eq(agentCatalogueLookups.targetId, scope.targetId),
          eq(agentCatalogueLookups.targetContextId, scope.targetContextId),
        ),
      )
      .orderBy(asc(agentCatalogueLookups.createdAt), asc(agentCatalogueLookups.id))
      .limit(limit),
  )
}

export type LookupOutcome =
  | { state: 'answered'; matches: (FoundRecord | FoundTag)[]; total: number }
  | { state: 'answered'; observationId: string; templateObservationId?: string }
  | { state: Exclude<CatalogueLookupState, 'pending' | 'answered' | 'expired'> }

/** Keeps a lookup's outcome while the session still waits for it; a late one changes nothing. */
export function settleLookup(client: Pool, id: string, outcome: LookupOutcome) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentCatalogueLookups)
      .set({ ...outcome, settledAt: databaseNow })
      .where(
        and(
          eq(agentCatalogueLookups.id, id),
          eq(agentCatalogueLookups.state, 'pending'),
          gt(agentCatalogueLookups.expiresAt, databaseNow),
        ),
      ),
  )
}

/** An attempt's answered searches of one kind, for what they establish about a new record's name. */
export function selectAnsweredSearches(
  client: PoolClient,
  attemptId: string,
  model: CatalogueLookupModel,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        query: agentCatalogueLookups.query,
        matches: agentCatalogueLookups.matches,
        total: agentCatalogueLookups.total,
      })
      .from(agentCatalogueLookups)
      .where(
        and(
          eq(agentCatalogueLookups.attemptId, attemptId),
          eq(agentCatalogueLookups.model, model),
          eq(agentCatalogueLookups.state, 'answered'),
          isNull(agentCatalogueLookups.pk),
          isNull(agentCatalogueLookups.category),
        ),
      ),
  )
}
