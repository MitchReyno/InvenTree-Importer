import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { agentSessionOutbox } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { Statements } from '#/db/statements.ts'

export function selectReplyForItem(client: PoolClient, replyInboxItemId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ seq: agentSessionOutbox.seq })
      .from(agentSessionOutbox)
      .where(
        and(
          eq(agentSessionOutbox.kind, 'reply'),
          sql`${agentSessionOutbox.payload}->>'inbox_item_id' = ${replyInboxItemId}`,
        ),
      )
      .limit(1),
  )
}

export function selectLastOutboxSeq(client: PoolClient, sessionId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ seq: agentSessionOutbox.seq })
      .from(agentSessionOutbox)
      .where(eq(agentSessionOutbox.sessionId, sessionId))
      .orderBy(desc(agentSessionOutbox.seq))
      .limit(1),
  )
}

export function insertOutboxEntry(client: PoolClient, row: typeof agentSessionOutbox.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(agentSessionOutbox).values(row))
}

export function selectLastStatusAt(client: PoolClient, sessionId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ createdAt: agentSessionOutbox.createdAt })
      .from(agentSessionOutbox)
      .where(
        and(eq(agentSessionOutbox.sessionId, sessionId), eq(agentSessionOutbox.kind, 'status')),
      )
      .orderBy(desc(agentSessionOutbox.seq))
      .limit(1),
  )
}

export function selectLatestStatuses(client: PoolClient | Pool, sessionIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([agentSessionOutbox.sessionId], {
        sessionId: agentSessionOutbox.sessionId,
        payload: agentSessionOutbox.payload,
        createdAt: agentSessionOutbox.createdAt,
        seq: agentSessionOutbox.seq,
      })
      .from(agentSessionOutbox)
      .where(
        and(
          inArray(agentSessionOutbox.sessionId, [...sessionIds]),
          eq(agentSessionOutbox.kind, 'status'),
        ),
      )
      .orderBy(agentSessionOutbox.sessionId, desc(agentSessionOutbox.seq)),
  )
}

export function selectViewRelease(client: PoolClient, attemptId: string, viewSeq: string) {
  return client.query<{ released: boolean }>(
    `SELECT EXISTS (
           SELECT 1 FROM public.agent_session_outbox r
           WHERE r.session_id=o.session_id AND r.kind='photo_release'
             AND r.payload->>'view_seq'=o.seq::text
         ) AS released
       FROM public.agent_session_outbox o
       WHERE o.session_id=$1 AND o.seq=$2 AND o.kind='photo_view'`,
    [attemptId, viewSeq],
  )
}

export function selectReleasedPages(client: PoolClient, attemptId: string) {
  return client.query<{ version_id: string; page: number }>(
    `SELECT DISTINCT v.payload->>'version_id' AS version_id, (v.payload->>'page')::int AS page
     FROM public.agent_session_outbox v
     JOIN public.agent_session_outbox r ON r.session_id=v.session_id AND r.kind='photo_release'
       AND r.payload->>'view_seq'=v.seq::text
     WHERE v.session_id=$1 AND v.kind='photo_view'`,
    [attemptId],
  )
}

/** Serialises replies to one inbox item, which a moved lot may redeliver to another group. */
export function lockInboxReply(client: PoolClient, key: string) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key])
}

/** The status lines at these places, two lists of the same length. */
export function selectStatusLines(
  db: Statements,
  sessionIds: readonly string[],
  seqs: readonly string[],
) {
  return db.query<{ session_id: string; seq: string; text: string; created_at: Date }>(
    `SELECT o.session_id,o.seq::text AS seq,o.payload->>'text' AS text,o.created_at
     FROM unnest($1::uuid[],$2::bigint[]) AS named(session_id,seq)
     JOIN public.agent_session_outbox o ON o.session_id=named.session_id AND o.seq=named.seq
     WHERE o.kind='status'`,
    [sessionIds, seqs],
  )
}
