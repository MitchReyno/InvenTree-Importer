import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, gt, sql } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type RevisionChangeDto,
  type SessionInboxItemDto,
  type SessionInboxReceiptDto,
  type SessionRevisionV2Dto,
} from '@invimport/contracts'
import { versionRemovedSql } from '#/media/removal.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { captureBatches } from '#/capture/schema.ts'
import { fail } from '#/processing/model.ts'
import { matchHolds } from '#/processing/match/held.ts'
import { processingAttemptLots, processingJobs } from '#/processing/schema.ts'
import { agentSessionAcks, agentSessionCursors, agentSessionInbox } from '#/agents/schema.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { applyAcknowledgedModes } from '#/processing/match/modes.ts'
import { ownItemInSession, sessionSpans } from './session-spans.ts'

export const INBOX_READ_LIMIT = 20

type InboxEntry = Pick<SessionInboxItemDto, 'kind' | 'payload'>

export interface InboxSubmission {
  /** The caller's account scope; the session's batch must belong to it. */
  binding: CaptureBinding
  /** When given, the session must belong to this batch. */
  batchId?: string
  lineageId: string
  /** Null for notices the system generates, such as new evidence. */
  actorId: string | null
  idempotencyKey: string
  kind: InboxEntry['kind']
  payload: InboxEntry['payload']
  /** True for a browser whose write contract this server doesn't support: replay only. */
  receiptOnly?: boolean
  /** The session the item is for, which must read the lot's lineage now (`readsLot`). */
  attemptId?: string
}

/**
 * Accepts an item at once, whatever the session is doing. A repeated key with the same item
 * returns the original receipt; the same key with a different item is a conflict.
 */
export async function appendSessionInbox(
  client: PoolClient,
  submission: InboxSubmission,
  /** False when the caller publishes its own batch event last. */
  options: { publish?: boolean } = {},
): Promise<SessionInboxReceiptDto> {
  return (await appendSessionInboxItem(client, submission, options)).receipt
}

/**
 * `appendSessionInbox`, also saying whether this call inserted the item or replayed one already
 * there, decided under the lineage's append lock. Internal: the wire receipt is the same either way.
 */
export async function appendSessionInboxItem(
  client: PoolClient,
  submission: InboxSubmission,
  { publish = true }: { publish?: boolean } = {},
): Promise<{ receipt: SessionInboxReceiptDto; inserted: boolean }> {
  const db = queryDatabase(client)
  // A lineage is a job's own or a lot group's (`agent_session_lineage`).
  const owner = await client.query<{ batch_id: string }>(
    'SELECT batch_id FROM public.agent_session_lineage WHERE id=$1',
    [submission.lineageId],
  )
  // Capture first: share-lock the batch so a concurrent archive is ordered before or after.
  if (owner.rows[0]) {
    await executeDatabaseQuery(
      db
        .select({ id: captureBatches.id })
        .from(captureBatches)
        .where(eq(captureBatches.id, owner.rows[0].batch_id))
        .for('share'),
    )
  }
  const jobs = await client.query<{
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
    [submission.lineageId],
  )
  // Appends to one lineage are serialized: on its job's row, as before, or a group's lineage row.
  await client.query(`SELECT 1 FROM public.processing_job WHERE id=$1 FOR UPDATE`, [
    submission.lineageId,
  ])
  await client.query(
    `SELECT 1 FROM public.agent_session_lineage l WHERE l.id=$1 AND l.kind='group' FOR UPDATE`,
    [submission.lineageId],
  )
  const row = jobs.rows[0]
  const job = row
    ? {
        batchId: row.batch_id,
        streamId: row.stream_id,
        actorId: row.actor_id,
        targetId: row.target_id,
        targetContextId: row.target_context_id,
        archived: row.archived,
      }
    : undefined
  // A lot job's items wait on its own lineage for whichever session holds it: its own, its group's,
  // or, while it is unclaimed, the group that claims it next.
  const hasSession = await client.query(
    `SELECT 1 FROM public.agent_session s WHERE s.session_lineage_id=$1
     UNION ALL
     SELECT 1 FROM public.processing_job j WHERE j.id=$1
       AND (j.state='unclaimed' OR EXISTS (
         SELECT 1 FROM public.processing_attempt_lot m
         JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
         WHERE m.job_id=j.id))
     LIMIT 1`,
    [submission.lineageId],
  )
  const outOfScope =
    !job ||
    job.actorId !== submission.binding.actorId ||
    job.targetId !== submission.binding.targetId ||
    job.targetContextId !== submission.binding.targetContextId
  if (
    outOfScope ||
    !hasSession.rowCount ||
    (submission.batchId && job.batchId !== submission.batchId)
  ) {
    // An outdated tab learns only to reload, not whether the session exists.
    if (submission.receiptOnly) {
      fail('update_required', 409)
    }
    fail('session_not_found', 404)
  }
  const existing = await executeDatabaseQuery(
    db
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, submission.lineageId),
          eq(agentSessionInbox.idempotencyKey, submission.idempotencyKey),
        ),
      ),
  )
  if (existing[0]) {
    const same =
      existing[0].kind === submission.kind &&
      canonicalRecord(existing[0].payload) === canonicalRecord(submission.payload) &&
      existing[0].actorId === submission.actorId
    // A send that names its session replays only to that session's item.
    const sameSession =
      !submission.attemptId ||
      (await inSession(client, submission.lineageId, submission.attemptId, existing[0].createdAt))
    if (!same || !sameSession) {
      // An outdated tab gets only an exact receipt; anything else tells it to reload.
      fail(submission.receiptOnly ? 'update_required' : 'idempotency_conflict', 409)
    }
    return {
      receipt: { item_id: existing[0].id, seq: existing[0].seq.toString() },
      inserted: false,
    }
  }
  if (submission.receiptOnly) {
    fail('update_required', 409)
  }
  // TODO(#459): the named session is checked here but not stored, so delivery follows the lot.
  const refusal = await inboxRefusal(
    client,
    submission.lineageId,
    submission.attemptId,
    job.archived,
  )
  if (refusal) {
    fail(refusal, 409)
  }
  const last = await executeDatabaseQuery(
    db
      .select({ seq: agentSessionInbox.seq })
      .from(agentSessionInbox)
      .where(eq(agentSessionInbox.sessionLineageId, submission.lineageId))
      .orderBy(desc(agentSessionInbox.seq))
      .limit(1),
  )
  const seq = (last[0]?.seq ?? 0n) + 1n
  const id = randomUUID()
  validate('SessionInboxItem', {
    id,
    seq: seq.toString(),
    created_at: new Date().toISOString(),
    kind: submission.kind,
    payload: submission.payload,
  })
  if (submission.actorId === null) {
    // A system notice names only the columns system roles may write; Drizzle would list
    // actor_id and created_at too, and granting those would let them forge operator chat.
    await client.query(
      `INSERT INTO public.agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [
        id,
        submission.lineageId,
        seq.toString(),
        submission.kind,
        submission.payload,
        submission.idempotencyKey,
      ],
    )
  } else {
    await executeDatabaseQuery(
      db.insert(agentSessionInbox).values({
        id,
        sessionLineageId: submission.lineageId,
        seq,
        kind: submission.kind,
        payload: submission.payload,
        idempotencyKey: submission.idempotencyKey,
        actorId: submission.actorId,
      }),
    )
  }
  if (publish) {
    await appendEvent(client, job.streamId, 'session_inbox_changed', { batch_id: job.batchId })
  }
  return { receipt: { item_id: id, seq: seq.toString() }, inserted: true }
}

export function submitSessionInbox(pool: Pool, submission: InboxSubmission) {
  return transaction(pool, (client) => appendSessionInbox(client, submission))
}

export async function ackedSeq(client: PoolClient, lineageId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ ackedSeq: agentSessionCursors.ackedSeq })
      .from(agentSessionCursors)
      .where(eq(agentSessionCursors.sessionLineageId, lineageId)),
  )
  return rows[0]?.ackedSeq ?? 0n
}

/**
 * Holds for an inbox item that may still be given to its session: one not withdrawn (a retired
 * group's instruction a stage session hadn't read). Every reader of pending items applies it.
 */
export function deliverableInboxItem() {
  return sql`NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id = ${agentSessionInbox.id})`
}

/**
 * Takes the batch's share lock, as an ungroup that withdraws items holds it, so an item is either
 * withdrawn before it is given or given before any withdrawal.
 */
export async function lockInboxBatch(client: PoolClient, lineageId: string) {
  await client.query(
    `SELECT 1 FROM public.capture_batch b JOIN public.agent_session_lineage l ON l.batch_id=b.id
      WHERE l.id=$1 FOR SHARE OF b`,
    [lineageId],
  )
}

/** Records group instruction items as given to their session, so an ungroup can't withdraw them. */
export async function releaseInboxItems(client: PoolClient, itemIds: readonly string[]) {
  if (!itemIds.length) {
    return
  }
  await client.query(
    `INSERT INTO public.agent_session_inbox_release(item_id)
     SELECT i.id FROM public.agent_session_inbox i
      WHERE i.id = ANY($1::uuid[]) AND i.kind='instruction' AND i.payload->>'group_id' IS NOT NULL
     ON CONFLICT (item_id) DO NOTHING`,
    [itemIds],
  )
}

/**
 * An item's payload as it is given now. A `/7` revision naming what an observation shows (its
 * reading, inline or left to the brief, crop, count or same-item mark) when the operator has since
 * removed its evidence names that evidence's removal instead, as the brief leaves it out; the stored item, and the history, keep what was recorded.
 */
export async function deliverablePayload(client: PoolClient, kind: string, payload: unknown) {
  const revision = payload as Partial<SessionRevisionV2Dto>
  if (kind !== 'revision' || revision.schema_version !== 'bench-intake-revision/2') {
    return payload
  }

  // Every change that says what an observation shows: its reading, its crop, its count or the
  // observation it shows the same item as.
  const shownBy = new Set(['reading', 'reading_in_brief', 'region', 'count'])

  const observationsOf = (change: RevisionChangeDto): string[] => {
    if (change.kind === 'same_item') {
      return [change.observation_id, change.same_as_from, change.same_as_to].filter(
        (id): id is string => id !== null,
      )
    }
    return shownBy.has(change.kind) && 'observation_id' in change ? [change.observation_id] : []
  }

  const read = revision.changes!.flatMap(observationsOf)
  if (!read.length) {
    return payload
  }
  const removed = await client.query<{ id: string; evidence_id: string }>(
    `SELECT o.id, v.evidence_id FROM public.capture_evidence_observation o
     JOIN public.media_version v ON v.id=o.evidence_version_id
     WHERE o.id = ANY($1::uuid[]) AND ${versionRemovedSql('v')}`,
    [read],
  )
  if (!removed.rowCount) {
    return payload
  }
  const evidenceOf = new Map(removed.rows.map((row) => [row.id, row.evidence_id]))
  const told = new Set<string>()
  const changes = revision.changes!.flatMap((change): RevisionChangeDto[] => {
    const gone = observationsOf(change).flatMap((id) => {
      const evidenceId = evidenceOf.get(id)
      return evidenceId === undefined ? [] : [evidenceId]
    })
    if (!gone.length) {
      return [change]
    }
    return [...new Set(gone)]
      .filter((evidenceId) => !told.has(evidenceId))
      .map((evidenceId) => {
        told.add(evidenceId)
        return { kind: 'evidence' as const, evidence_id: evidenceId, removed: true as const }
      })
  })
  return { ...revision, changes }
}

/** Items after the acknowledged cursor; they stay pending until a later cursor passes them. */
export async function pendingSessionInbox(client: PoolClient, lineageId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ pending: count() })
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, lineageId),
          gt(agentSessionInbox.seq, await ackedSeq(client, lineageId)),
          deliverableInboxItem(),
        ),
      ),
  )
  return Number(rows[0]?.pending ?? 0)
}

/**
 * What an acknowledgement changed: nothing, the cursor alone, or also an attempt's applied
 * `match` modes, which are Processing state.
 */
export type InboxAcknowledgement = 'unchanged' | 'cursor' | 'modes'

/**
 * Moves the cursor forward to `upTo`, never past the newest item and never backwards, and logs the
 * interval it acknowledged so each item keeps the time it was read. Returns what it changed.
 */
export async function acknowledgeSessionInbox(
  client: PoolClient,
  lineageId: string,
  upTo: bigint,
): Promise<InboxAcknowledgement> {
  const db = queryDatabase(client)
  const newest = await executeDatabaseQuery(
    db
      .select({ seq: agentSessionInbox.seq })
      .from(agentSessionInbox)
      .where(eq(agentSessionInbox.sessionLineageId, lineageId))
      .orderBy(desc(agentSessionInbox.seq))
      .limit(1),
  )
  const newestSeq = newest[0]?.seq ?? 0n
  const acknowledge = upTo < newestSeq ? upTo : newestSeq
  // Locked, so two advances cannot log overlapping intervals.
  const previousRows = await executeDatabaseQuery(
    db
      .select({ ackedSeq: agentSessionCursors.ackedSeq })
      .from(agentSessionCursors)
      .where(eq(agentSessionCursors.sessionLineageId, lineageId))
      .for('update'),
  )
  const previous = previousRows[0]?.ackedSeq ?? 0n
  if (acknowledge <= previous) {
    return 'unchanged'
  }
  const ackedAt = new Date()
  await executeDatabaseQuery(
    db
      .insert(agentSessionCursors)
      .values({ sessionLineageId: lineageId, ackedSeq: acknowledge, ackedAt })
      .onConflictDoUpdate({
        target: agentSessionCursors.sessionLineageId,
        set: { ackedSeq: acknowledge, ackedAt },
      }),
  )
  await executeDatabaseQuery(
    db.insert(agentSessionAcks).values({
      sessionLineageId: lineageId,
      fromSeq: previous,
      toSeq: acknowledge,
      ackedAt,
    }),
  )
  // A `match` item's mode applies in the commit that acknowledges it.
  const modes = await applyAcknowledgedModes(client, lineageId, previous, acknowledge)
  return modes ? 'modes' : 'cursor'
}

/**
 * Acknowledges up to `afterSeq`, then returns the next unacknowledged items with their stable
 * IDs, so a lost response redelivers, and what the acknowledgement changed, so open readers can
 * be told.
 * The caller holds the batch's share lock (`lockInboxBatch`), as the items returned are given.
 */
export async function readSessionInbox(client: PoolClient, lineageId: string, afterSeq: bigint) {
  const db = queryDatabase(client)
  const acknowledged = await acknowledgeSessionInbox(client, lineageId, afterSeq)
  const acked = await ackedSeq(client, lineageId)
  const rows = await executeDatabaseQuery(
    db
      .select()
      .from(agentSessionInbox)
      .where(
        and(
          eq(agentSessionInbox.sessionLineageId, lineageId),
          gt(agentSessionInbox.seq, acked),
          deliverableInboxItem(),
        ),
      )
      .orderBy(asc(agentSessionInbox.seq))
      .limit(INBOX_READ_LIMIT),
  )
  await releaseInboxItems(
    client,
    rows.map((row) => row.id),
  )
  const items: SessionInboxItemDto[] = []
  for (const row of rows) {
    items.push({
      id: row.id,
      seq: row.seq.toString(),
      kind: row.kind,
      payload: await deliverablePayload(client, row.kind, row.payload),
      created_at: row.createdAt.toISOString(),
    } as SessionInboxItemDto)
  }
  return { items, acknowledged }
}

export async function sessionInboxItem(client: PoolClient, lineageId: string, itemId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: agentSessionInbox.id,
        kind: agentSessionInbox.kind,
        payload: agentSessionInbox.payload,
      })
      .from(agentSessionInbox)
      .where(
        and(eq(agentSessionInbox.sessionLineageId, lineageId), eq(agentSessionInbox.id, itemId)),
      ),
  )
  return rows[0]
}

/**
 * Why the inbox refuses a new item on a lot job's lineage, naming `attemptId` when a page sends to
 * one session, or null when it takes it. The session must read the lot (`readsLot`); an archived
 * batch takes no new input, so nothing wakes a session for it. Session reads call this too.
 */
export async function inboxRefusal(
  client: PoolClient,
  jobId: string,
  attemptId: string | undefined,
  archived: boolean,
): Promise<'session_not_reading' | 'batch_archived' | null> {
  if (attemptId && !(await readsLot(client, jobId, attemptId))) {
    return 'session_not_reading'
  }
  if (archived) {
    return 'batch_archived'
  }
  return null
}

/**
 * Whether a session reads a lot job's lineage now: the attempt is the job's current one and, for a
 * lot group, the job's membership in it is active and Match doesn't hold the lot, whose lineage
 * the group skips until Match clears it.
 */
async function readsLot(client: PoolClient, jobId: string, attemptId: string) {
  const db = queryDatabase(client)
  const rows = await executeDatabaseQuery(
    db
      .select({
        grouped: sql<boolean>`EXISTS (SELECT 1 FROM public.processing_lot_group g
                                       WHERE g.attempt_id = ${attemptId}::uuid)`,
        membership: processingAttemptLots.state,
        held: sql<boolean>`${matchHolds(db)}`,
      })
      .from(processingJobs)
      .leftJoin(
        processingAttemptLots,
        and(
          eq(processingAttemptLots.attemptId, processingJobs.currentAttemptId),
          eq(processingAttemptLots.jobId, processingJobs.id),
        ),
      )
      .where(and(eq(processingJobs.id, jobId), eq(processingJobs.currentAttemptId, attemptId))),
  )
  const row = rows[0]

  return row !== undefined && (!row.grouped || (row.membership === 'active' && !row.held))
}

/** Whether the lot's own item, created at `createdAt`, belongs to session `attemptId`. */
async function inSession(client: PoolClient, jobId: string, attemptId: string, createdAt: Date) {
  const rows = await client.query<{ held: boolean }>(
    `WITH spans AS (${sessionSpans('$1::uuid')})
     SELECT ${ownItemInSession('spans', '$1::uuid', '$2::uuid', '$3::timestamptz')} AS held`,
    [jobId, attemptId, createdAt],
  )
  return rows.rows[0].held
}
