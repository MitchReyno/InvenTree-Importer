import { and, asc, count, desc, eq, gt, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { agentSessionAcks, agentSessionCursors, agentSessionInbox } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { NOTICE_PERIODS, type NoticePeriods } from './notice-periods.ts'
import type { DeliveryRow } from '#/processing/model.ts'

type InboxRow = typeof agentSessionInbox.$inferInsert

/**
 * Holds for an inbox item that may still be given to session `reader`: one not withdrawn (a
 * retired group's instruction a stage session hadn't read) and not a message for another session.
 * Every reader of pending items applies it.
 */
export function deliverableInboxItem(reader: string | SQLWrapper) {
  return sql`(NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id = ${agentSessionInbox.id})
    AND public.inbox_item_reads(${agentSessionInbox.id}, ${agentSessionInbox.expectedAttemptId}, ${reader}::uuid))`
}

const periodAgo = (ms: number) => sql`now() - ${ms}::double precision * interval '1 millisecond'`

/** A value notice (`valueNotices`), by its key, so a long one's every part is one too. */
function valueNotice(item: SQL) {
  return sql`(${item}.idempotency_key LIKE 'override:%' OR ${item}.idempotency_key LIKE 'value:%')`
}

/**
 * An item that wakes no session, and waits for the next turn something else starts: a context
 * notice, or a hold, which only says to stop work.
 */
const quietItem = (item: SQL) =>
  sql`(${item}.idempotency_key LIKE 'context:%' OR ${item}.idempotency_key LIKE 'identity_hold:%')`

/**
 * Holds for an inbox item that may wake an idle session: any but a context notice, an identity
 * hold or a value notice, and a value notice once the newest on `lineages` is `quietMs` old or it
 * has itself waited `maxWaitMs`, so a run of the operator's edits wakes the session once. A lot
 * group reads several lineages, and must give them all: the item's own alone is only enough to pick
 * out groups that may be woken. `item` names the inbox row in the query. Only the decisions to wake
 * a session apply it; a running session is given every item at once.
 */
export function wakingInboxItem(
  item: SQL = sql.raw('"agent_session_inbox"'),
  lineages?: readonly string[],
  { quietMs, maxWaitMs }: NoticePeriods = NOTICE_PERIODS,
) {
  const together = lineages
    ? sql`newer.session_lineage_id IN ${[...lineages]}`
    : sql`newer.session_lineage_id = ${item}.session_lineage_id`
  return sql`(NOT ${quietItem(item)} AND (NOT ${valueNotice(item)}
    OR ${item}.created_at <= ${periodAgo(maxWaitMs)}
    OR NOT EXISTS (
      SELECT 1 FROM public.agent_session_inbox newer
       WHERE ${together}
         AND ${valueNotice(sql.raw('newer'))}
         AND newer.created_at > ${periodAgo(quietMs)})))`
}

export function selectDeliverableAfter(
  client: PoolClient,
  sessionLineageId: string,
  reader: string,
  afterSeq: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, sessionLineageId),
          sql`${agentSessionInbox.seq} > ${afterSeq}::bigint`,
          deliverableInboxItem(reader),
        ),
      )
      .orderBy(agentSessionInbox.seq)
      .limit(1),
  )
}

export function selectAckedSeqs(client: PoolClient, lineageIds: readonly string[]) {
  return client.query<{ session_lineage_id: string; acked_seq: string }>(
    `SELECT session_lineage_id, acked_seq::text FROM public.agent_session_cursor
      WHERE session_lineage_id = ANY($1::uuid[])`,
    [[...lineageIds]],
  )
}

export function selectEvidenceItems(client: PoolClient, principalLineageId: string | null) {
  return client.query<{ evidence_id: string; version_id: string }>(
    `SELECT payload->>'evidence_id' AS evidence_id, payload->>'version_id' AS version_id
     FROM public.agent_session_inbox WHERE session_lineage_id=$1 AND kind='evidence'`,
    [principalLineageId],
  )
}

export function selectEvidenceVersions(client: PoolClient, principalLineageId: string | null) {
  return client.query<{ version_id: string }>(
    `SELECT payload->>'version_id' AS version_id FROM public.agent_session_inbox
             WHERE session_lineage_id=$1 AND kind='evidence'`,
    [principalLineageId],
  )
}

export function selectAckedSeqText(client: PoolClient, jobId: string) {
  return client.query<{ acked_seq: string }>(
    'SELECT acked_seq::text FROM public.agent_session_cursor WHERE session_lineage_id=$1',
    [jobId],
  )
}

/**
 * The proposals that items about these lots' identities, keyed like one of these, call stale, and
 * why. The items are the batch lead's and the lots' Research's.
 */
export function selectToldStale(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
  keys: readonly string[],
) {
  return client.query<{ id: string; reason: string }>(
    `SELECT change->>'proposal_id' AS id, change->>'reason' AS reason
     FROM public.agent_session_inbox i
     CROSS JOIN LATERAL jsonb_array_elements(i.payload->'changes') change
     WHERE i.session_lineage_id IN (
         SELECT j.id FROM public.processing_job j WHERE j.batch_id=$1
           AND (j.stage='examine' OR (j.stage='research' AND j.subject_id=ANY($2::uuid[]))))
       AND i.idempotency_key LIKE ANY($3::text[])
       AND change->>'kind'='proposal' AND change->>'state'='stale'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(i.payload->'changes') about
         WHERE about->>'kind'='identity' AND (about->>'lot_id')::uuid=ANY($2::uuid[]))
     ORDER BY i.session_lineage_id, i.seq`,
    [batchId, [...lotIds], [...keys]],
  )
}

/** The lineage's revision items whose key starts so, with the proposals each names. */
export function selectItemsKeyed(
  client: PoolClient,
  lineageId: string,
  prefixes: readonly string[],
) {
  return client.query<{ key: string; proposals: string[] }>(
    `SELECT i.idempotency_key AS key,
       ARRAY(SELECT change->>'proposal_id' FROM jsonb_array_elements(i.payload->'changes') change
             WHERE change->>'kind'='proposal') AS proposals
     FROM public.agent_session_inbox i
     WHERE i.session_lineage_id=$1 AND i.kind='revision'
       AND EXISTS (SELECT 1 FROM unnest($2::text[]) prefix WHERE starts_with(i.idempotency_key, prefix))
     ORDER BY i.seq`,
    [lineageId, [...prefixes]],
  )
}

export function selectItemByKey(
  client: PoolClient,
  sessionLineageId: string,
  idempotencyKey: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, sessionLineageId),
          eq(agentSessionInbox.idempotencyKey, idempotencyKey),
        ),
      ),
  )
}

export function selectLastSeq(client: PoolClient, sessionLineageId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ seq: agentSessionInbox.seq })
      .from(agentSessionInbox)
      .where(eq(agentSessionInbox.sessionLineageId, sessionLineageId))
      .orderBy(desc(agentSessionInbox.seq))
      .limit(1),
  )
}

export function insertInboxItem(client: PoolClient, row: typeof agentSessionInbox.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(agentSessionInbox).values(row))
}

export function selectCursor(client: PoolClient, sessionLineageId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ ackedSeq: agentSessionCursors.ackedSeq })
      .from(agentSessionCursors)
      .where(eq(agentSessionCursors.sessionLineageId, sessionLineageId)),
  )
}

/**
 * How many items a query's rows hold, how many of them may wake an idle session now, and how many
 * wake it once they settle. Asked in one statement, so a browser's read asks once
 * (`readTransaction`).
 */
export function pendingCounts(lineages?: readonly string[]) {
  return {
    pending: count(),
    waking: sql`count(*) FILTER (WHERE ${wakingInboxItem(undefined, lineages)})`.mapWith(Number),
    settling: sql`count(*) FILTER (WHERE ${valueNotice(sql.raw('"agent_session_inbox"'))})`.mapWith(
      Number,
    ),
  }
}

export function selectPendingCount(
  client: PoolClient,
  sessionLineageId: string,
  reader: string,
  ackedSeq: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select(pendingCounts())
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, sessionLineageId),
          gt(agentSessionInbox.seq, ackedSeq),
          deliverableInboxItem(reader),
        ),
      ),
  )
}

export function lockCursor(client: PoolClient, sessionLineageId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ ackedSeq: agentSessionCursors.ackedSeq })
      .from(agentSessionCursors)
      .where(eq(agentSessionCursors.sessionLineageId, sessionLineageId))
      .for('update'),
  )
}

export function upsertCursor(
  client: PoolClient,
  row: typeof agentSessionCursors.$inferInsert,
  ackedSeq: bigint,
  ackedAt: Date,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(agentSessionCursors)
      .values(row)
      .onConflictDoUpdate({
        target: agentSessionCursors.sessionLineageId,
        set: { ackedSeq: ackedSeq, ackedAt },
      }),
  )
}

export function insertAck(client: PoolClient, row: typeof agentSessionAcks.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(agentSessionAcks).values(row))
}

export function selectDeliverableItems(
  client: PoolClient,
  sessionLineageId: string,
  reader: string,
  seq: bigint,
  inboxReadLimit: 20,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, sessionLineageId),
          gt(agentSessionInbox.seq, seq),
          deliverableInboxItem(reader),
        ),
      )
      .orderBy(asc(agentSessionInbox.seq))
      .limit(inboxReadLimit),
  )
}

/** The lineage's item with this ID, unless it is a message for another session than `reader`. */
export function selectInboxItem(
  client: PoolClient,
  sessionLineageId: string,
  reader: string,
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: agentSessionInbox.id,
        kind: agentSessionInbox.kind,
        payload: agentSessionInbox.payload,
      })
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, sessionLineageId),
          eq(agentSessionInbox.id, id),
          sql`public.inbox_item_reads(${agentSessionInbox.id}, ${agentSessionInbox.expectedAttemptId}, ${reader}::uuid)`,
        ),
      ),
  )
}

export function selectLineageBatch(client: PoolClient, lineageId: string) {
  return client.query<{
    batch_id: string
    stream_id: string
    actor_id: string
    target_id: string
    target_context_id: string
    archived: boolean
  }>(
    `SELECT b.id AS batch_id, b.stream_id, b.actor_id, b.target_id, b.target_context_id, b.archived
     FROM public.agent_session_lineage l
     JOIN public.capture_batch b ON b.id=l.batch_id
     WHERE l.id=$1`,
    [lineageId],
  )
}

export function selectLineageLive(client: PoolClient, lineageId: string) {
  return client.query(
    `SELECT 1 FROM public.agent_session s WHERE s.session_lineage_id=$1
     UNION ALL
     SELECT 1 FROM public.processing_job j WHERE j.id=$1
       AND (j.state='unclaimed' OR EXISTS (
         SELECT 1 FROM public.processing_attempt_lot m
         JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
         WHERE m.job_id=j.id))
     LIMIT 1`,
    [lineageId],
  )
}

export function insertRawInboxItem(
  client: PoolClient,
  id: string,
  lineageId: string,
  seq: string,
  kind: InboxRow['kind'],
  payload: InboxRow['payload'],
  idempotencyKey: string,
) {
  return client.query(
    `INSERT INTO public.agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
       VALUES($1,$2,$3,$4,$5,$6)`,
    [id, lineageId, seq, kind, payload, idempotencyKey],
  )
}

export function lockLineageBatch(client: PoolClient, lineageId: string) {
  return client.query(
    `SELECT 1 FROM public.capture_batch b JOIN public.agent_session_lineage l ON l.batch_id=b.id
      WHERE l.id=$1 FOR SHARE OF b`,
    [lineageId],
  )
}

/** Records the releases and returns the batches where a message was given for the first time. */
export function insertItemReleases(client: PoolClient, itemIds: readonly string[]) {
  return client.query<{ batch_id: string; stream_id: string }>(
    `WITH released AS (
       INSERT INTO public.agent_session_inbox_release(item_id)
       SELECT i.id FROM public.agent_session_inbox i
        WHERE i.id = ANY($1::uuid[])
          AND ((i.kind='instruction' AND i.payload->>'group_id' IS NOT NULL)
            OR i.expected_attempt_id IS NOT NULL)
       ON CONFLICT (item_id) DO NOTHING
       RETURNING item_id)
     SELECT DISTINCT b.id AS batch_id, b.stream_id
       FROM released r
       JOIN public.agent_session_inbox i ON i.id=r.item_id
       JOIN public.agent_session_lineage l ON l.id=i.session_lineage_id
       JOIN public.capture_batch b ON b.id=l.batch_id
      WHERE i.expected_attempt_id IS NOT NULL`,
    [itemIds],
  )
}

export function selectAnswerDeliveries(client: PoolClient, jobIds: readonly string[]) {
  return client.query<DeliveryRow>(
    `SELECT substr(i.idempotency_key, 8) AS question_id, i.seq::text,
            c.acked_seq::text, k.acked_at
       FROM public.agent_session_inbox i
       LEFT JOIN public.agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
       LEFT JOIN public.agent_session_ack k ON k.session_lineage_id=i.session_lineage_id
            AND k.from_seq < i.seq AND i.seq <= k.to_seq
      WHERE i.session_lineage_id=ANY($1::uuid[]) AND i.kind='answer'
        AND i.idempotency_key LIKE 'answer:%'`,
    [[...jobIds]],
  )
}

/** The overrides a lineage's items already name for these lots. */
export function selectToldOverrides(
  client: PoolClient,
  lineageId: string,
  lotIds: readonly string[],
) {
  return client.query<{ lot_id: string; field: string; pair: string }>(
    `SELECT c.change->>'lot_id' AS lot_id, c.change->>'field' AS field, c.change->>'pair' AS pair
     FROM public.agent_session_inbox i
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(i.payload->'changes')='array' THEN i.payload->'changes' ELSE '[]'::jsonb END
     ) AS c(change)
     WHERE i.session_lineage_id=$1 AND i.kind='revision'
       AND c.change->>'kind'='override' AND c.change->>'lot_id' = ANY($2::text[])`,
    [lineageId, [...lotIds]],
  )
}

/** A lineage's `match` items that name a mode, one row per change. `$1` is the lineage. */
const MATCH_ITEMS = `SELECT i.id, i.seq::text AS seq, c.change
  FROM public.agent_session_inbox i
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(i.payload->'changes')='array' THEN i.payload->'changes' ELSE '[]'::jsonb END
  ) AS c(change)
  WHERE i.session_lineage_id=$1 AND i.kind='revision'
    AND c.change->>'kind'='match' AND c.change ? 'mode'`

export function selectPendingMatchItems(client: PoolClient, lineageId: string, lotId: string) {
  return client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND c.change->>'lot_id'=$2
       AND i.seq > COALESCE((SELECT acked_seq FROM public.agent_session_cursor
                             WHERE session_lineage_id=$1), 0)
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
     ORDER BY i.seq`,
    [lineageId, lotId],
  )
}

export function selectAcknowledgedMatchItems(
  client: PoolClient,
  lineageId: string,
  fromSeq: string,
  toSeq: string,
) {
  return client.query<{ id: string; seq: string; change: Record<string, unknown> }>(
    `${MATCH_ITEMS} AND i.seq > $2 AND i.seq <= $3 ORDER BY i.seq`,
    [lineageId, fromSeq, toSeq],
  )
}
