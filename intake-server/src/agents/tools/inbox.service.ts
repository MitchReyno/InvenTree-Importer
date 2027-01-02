import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type ProcessingStateDto,
  type RevisionChangeDto,
  type SessionInboxItemDto,
  type SessionInboxReceiptDto,
  type SessionRevisionV2Dto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { fail, type StaleReason } from '#/processing/model.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { applyAcknowledgedModes } from '#/processing/match/modes.service.ts'
import { lockBatchShared } from '#/capture/reads.service.ts'
import {
  currentMemberships,
  jobMembership,
  jobForUpdate,
  lineageBatchId,
  groupLineageForUpdate,
} from '#/processing/reads.service.ts'
import {
  insertAck,
  insertInboxItem,
  insertItemReleases,
  insertRawInboxItem,
  lockCursor,
  lockLineageBatch,
  selectDeliverableItems,
  selectInboxItem,
  selectItemByKey,
  selectItemsKeyed,
  selectToldStale,
  selectLastSeq,
  selectLineageBatch,
  selectLineageLive,
  selectCursor,
  selectPendingCount,
  selectToldOverrides,
  upsertCursor,
} from './inbox.repository.ts'
import { selectRemovedObservations } from './evidence-reads.repository.ts'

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
  /**
   * Only an exact committed receipt is given, and nothing is written: for `outdated`, a browser
   * whose write contract this server doesn't support, which is told to reload otherwise; for
   * `receipt`, a page asking whether its message arrived, which is told if it didn't.
   */
  replay?: 'outdated' | 'receipt'
  /**
   * The session a chat message is for, which must read the lot's lineage now (`readsLot`). It is
   * stored on the item, so no other session is given it unless Start fresh moves it there.
   */
  attemptId?: string
  /** The record an Ask was written about; part of its receipt identity. */
  source?: AskSource
}

/** The record an Ask in Records was written about, as the page read it. */
export interface AskSource {
  recordKey: string
  captureRevision: string
  /** The lots and Parts of that record at that revision, or null when either has changed. */
  subjects: (client: PoolClient) => Promise<ReadonlySet<string> | null>
}

/**
 * Accepts an item at once, whatever the session is doing. A repeated key with the same item
 * returns the original receipt; the same key with a different item is a conflict.
 */
export async function appendSessionInbox(
  client: PoolClient,
  submission: InboxSubmission,
  /** False when the caller publishes its own batch event last. */
  { publish = true }: { publish?: boolean } = {},
): Promise<SessionInboxReceiptDto> {
  // A lineage is a job's own or a lot group's (`agent_session_lineage`).
  const owner = await lineageBatchId(client, submission.lineageId)
  // Capture first: share-lock the batch so a concurrent archive is ordered before or after.
  if (owner.rows[0]) {
    await lockBatchShared(client, owner.rows[0].batch_id)
  }
  const jobs = await selectLineageBatch(client, submission.lineageId)
  // Appends to one lineage are serialized: on its job's row, as before, or a group's lineage row.
  await jobForUpdate(client, submission.lineageId)
  await groupLineageForUpdate(client, submission.lineageId)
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
  const hasSession = await selectLineageLive(client, submission.lineageId)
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
    if (submission.replay === 'outdated') {
      fail('update_required', 409)
    }
    fail('session_not_found', 404)
  }
  const existing = await selectItemByKey(client, submission.lineageId, submission.idempotencyKey)
  if (existing[0]) {
    const same =
      existing[0].kind === submission.kind &&
      canonicalRecord(existing[0].payload) === canonicalRecord(submission.payload) &&
      existing[0].actorId === submission.actorId
    const sameSession = existing[0].expectedAttemptId === (submission.attemptId ?? null)
    const sameSource =
      existing[0].sourceRecordKey === (submission.source?.recordKey ?? null) &&
      (existing[0].sourceCaptureRevision?.toString() ?? null) ===
        (submission.source?.captureRevision ?? null)
    if (!same || !sameSession || !sameSource) {
      // An outdated tab gets only an exact receipt; anything else tells it to reload.
      fail(submission.replay === 'outdated' ? 'update_required' : 'idempotency_conflict', 409)
    }
    return { item_id: existing[0].id, seq: existing[0].seq.toString() }
  }
  if (submission.replay === 'receipt') {
    fail('message_not_committed', 409)
  }
  if (submission.replay === 'outdated') {
    fail('update_required', 409)
  }
  const refusal = await inboxRefusal(
    client,
    submission.lineageId,
    submission.attemptId,
    job.archived,
  )
  if (refusal) {
    fail(refusal, 409)
  }
  if (submission.source && !(await sourceLeads(client, submission))) {
    fail('ask_source_changed', 409)
  }
  const last = await selectLastSeq(client, submission.lineageId)
  const seq = (last[0]?.seq ?? 0n) + 1n
  const id = randomUUID()
  validate('SessionInboxItem', {
    id,
    seq: seq.toString(),
    created_at: clock.wallNow().toISOString(),
    kind: submission.kind,
    payload: submission.payload,
  })
  if (submission.actorId === null) {
    // A system notice names only the columns system roles may write; Drizzle would list
    // actor_id and created_at too, and granting those would let them forge operator chat.
    await insertRawInboxItem(
      client,
      id,
      submission.lineageId,
      seq.toString(),
      submission.kind,
      submission.payload,
      submission.idempotencyKey,
    )
  } else {
    await insertInboxItem(client, {
      id,
      sessionLineageId: submission.lineageId,
      seq,
      kind: submission.kind,
      payload: submission.payload,
      idempotencyKey: submission.idempotencyKey,
      actorId: submission.actorId,
      expectedAttemptId: submission.attemptId ?? null,
      sourceRecordKey: submission.source?.recordKey ?? null,
      sourceCaptureRevision: submission.source ? BigInt(submission.source.captureRevision) : null,
    })
  }
  if (publish) {
    await appendEvent(client, job.streamId, 'session_inbox_changed', { batch_id: job.batchId })
  }
  return { item_id: id, seq: seq.toString() }
}

/**
 * Whether a revision keyed so is already on the lineage, whole or in parts: a long one is stored
 * under its parts' keys alone (`notifyRevision`).
 */
export async function revisionSent(client: PoolClient, lineageId: string, idempotencyKey: string) {
  for (const key of [idempotencyKey, `${idempotencyKey}:part1`]) {
    if ((await selectItemByKey(client, lineageId, key)).length) {
      return true
    }
  }
  return false
}

/**
 * What items keyed `<prefix>:<id>` about these lots' identities called stale, with the reason told,
 * to the batch's lead or to the lots' Research.
 */
export async function toldStale(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
  prefixes: readonly string[],
) {
  const keys = prefixes.map((prefix) => `${prefix}:%`)
  const { rows } = await selectToldStale(client, batchId, lotIds, keys)
  return new Map(rows.map(({ id, reason }) => [id, reason as StaleReason]))
}

/** The lineage's revision items whose key starts so, in order, with the proposals each names. */
export async function itemsKeyed(
  client: PoolClient,
  lineageId: string,
  prefixes: readonly string[],
) {
  return (await selectItemsKeyed(client, lineageId, prefixes)).rows
}

/** Whether the lineage has a session to tell, or a lot job one will claim. */
export async function lineageLive(client: PoolClient, lineageId: string) {
  return Boolean((await selectLineageLive(client, lineageId)).rowCount)
}

/** The overrides already told on a lineage for these lots, as `<lot>:<field>:<pair>`. */
export async function toldOverrides(
  client: PoolClient,
  lineageId: string,
  lotIds: readonly string[],
) {
  const rows = await selectToldOverrides(client, lineageId, lotIds)
  return new Set(rows.rows.map((row) => `${row.lot_id}:${row.field}:${row.pair}`))
}

export function submitSessionInbox(pool: Pool, submission: InboxSubmission) {
  return transaction(pool, (client) => appendSessionInbox(client, submission))
}

export async function lockInboxBatch(client: PoolClient, lineageId: string) {
  await lockLineageBatch(client, lineageId)
}

/**
 * Records items as given to their session: a group's instruction, so an ungroup can't withdraw it,
 * and a message naming its session, so Start fresh can't give it to a second one. Returns whether
 * a message was given for the first time, which an open history shows: the caller tells the batch's
 * readers once, after its last release, since the stream row is locked last.
 */
export async function releaseInboxItems(client: PoolClient, itemIds: readonly string[]) {
  if (!itemIds.length) {
    return false
  }
  const { rows } = await insertItemReleases(client, itemIds)
  return rows[0]!.message
}

/**
 * An item's payload as it is given now. A revision naming what an observation shows (its
 * reading, inline or left to the brief, crop, count or same-item mark) when the operator has since
 * removed its evidence names that evidence's removal instead, as the brief leaves it out; the stored item, and the history, keep what was recorded.
 */
export async function deliverablePayload(client: PoolClient, kind: string, payload: unknown) {
  if (kind !== 'revision') {
    return payload
  }
  const revision = payload as SessionRevisionV2Dto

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
  const removed = await selectRemovedObservations(client, read)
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

export async function ackedSeq(client: PoolClient, lineageId: string) {
  const rows = await selectCursor(client, lineageId)
  return rows[0]?.ackedSeq ?? 0n
}

/** Session `reader`'s items after the acknowledged cursor; they stay pending until a later cursor passes them. */
export async function pendingSessionInbox(client: PoolClient, lineageId: string, reader: string) {
  const acked = await ackedSeq(client, lineageId)
  const rows = await selectPendingCount(client, lineageId, reader, acked)
  return Number(rows[0]?.pending ?? 0)
}

/** Those of its pending items that may wake the session now (`wakingInboxItem`). */
export async function wakingSessionInbox(client: PoolClient, lineageId: string, reader: string) {
  const acked = await ackedSeq(client, lineageId)
  const rows = await selectPendingCount(client, lineageId, reader, acked)
  return rows[0]?.waking ?? 0
}

/** Its pending value notices, which wake the session once they settle. */
export async function settlingSessionInbox(client: PoolClient, lineageId: string, reader: string) {
  const acked = await ackedSeq(client, lineageId)
  const rows = await selectPendingCount(client, lineageId, reader, acked)
  return rows[0]?.settling ?? 0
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
  /** The session acknowledging. */
  reader: string,
  upTo: bigint,
): Promise<InboxAcknowledgement> {
  const newest = await selectLastSeq(client, lineageId)
  const newestSeq = newest[0]?.seq ?? 0n
  const acknowledge = upTo < newestSeq ? upTo : newestSeq
  // Locked, so two advances cannot log overlapping intervals.
  const previousRows = await lockCursor(client, lineageId)
  const previous = previousRows[0]?.ackedSeq ?? 0n
  if (acknowledge <= previous) {
    return 'unchanged'
  }
  const ackedAt = clock.wallNow()
  await upsertCursor(
    client,
    { sessionLineageId: lineageId, ackedSeq: acknowledge, ackedAt },
    acknowledge,
    ackedAt,
  )
  await insertAck(client, {
    sessionLineageId: lineageId,
    fromSeq: previous,
    toSeq: acknowledge,
    ackedAt,
    attemptId: reader,
  })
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
export async function readSessionInbox(
  client: PoolClient,
  lineageId: string,
  reader: string,
  afterSeq: bigint,
) {
  const acknowledged = await acknowledgeSessionInbox(client, lineageId, reader, afterSeq)
  const acked = await ackedSeq(client, lineageId)
  const rows = await selectDeliverableItems(client, lineageId, reader, acked, INBOX_READ_LIMIT)
  const delivered = await releaseInboxItems(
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
  return { items, acknowledged, delivered }
}

export async function sessionInboxItem(
  client: PoolClient,
  lineageId: string,
  reader: string,
  itemId: string,
) {
  const rows = await selectInboxItem(client, lineageId, reader, itemId)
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
 * Whether a session reads a lot job's lineage now: the attempt is the job's current one, neither it
 * nor its session has been ended, and, for a lot group, the job's membership in it is active and
 * Match doesn't hold the lot, whose lineage the group skips until Match clears it. Ending an attempt
 * leaves it the job's current one, and its session says `running` until the turn settles.
 */
async function readsLot(client: PoolClient, jobId: string, attemptId: string) {
  const [row] = await jobMembership(client, attemptId, jobId)

  return row !== undefined && takesMessages(row)
}

/** The jobs whose current attempt takes a message now, by the check an insert makes (`inboxRefusal`). */
export async function jobsTakingMessages(
  client: PoolClient,
  jobIds: readonly string[],
  archived: boolean,
): Promise<ReadonlySet<string>> {
  if (archived || !jobIds.length) {
    return new Set()
  }
  const rows = await currentMemberships(client, jobIds)

  return new Set(rows.filter(takesMessages).map((row) => row.jobId))
}

function takesMessages(row: Awaited<ReturnType<typeof jobMembership>>[number]) {
  if (ENDED_ATTEMPTS.has(row.attemptState) || row.sessionState === 'cancelling') {
    return false
  }

  return !row.grouped || (row.membership === 'active' && !row.held)
}

const ENDED_ATTEMPTS: ReadonlySet<ProcessingStateDto> = new Set(['cancelled', 'superseded'])

/** Whether the record an Ask was written about still leads to what the named session works on. */
async function sourceLeads(
  client: PoolClient,
  { source, attemptId, lineageId }: InboxSubmission,
): Promise<boolean> {
  const [job] = await jobMembership(client, attemptId!, lineageId)
  const subjects = await source!.subjects(client)

  return Boolean(job?.subjectId && subjects?.has(job.subjectId))
}
