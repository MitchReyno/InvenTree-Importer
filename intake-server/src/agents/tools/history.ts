import type { Pool, PoolClient } from 'pg'
import {
  SESSION_HISTORY_PAGE_SIZE,
  validate,
  type ProcessingStateDto,
  type SessionHistoryAttemptDto,
  type SessionHistoryBriefDto,
  type SessionHistoryDto,
  type SessionInboxItemDto,
  type SessionOutboxItemDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { fail } from '#/processing/model.ts'
import { HAS_SESSION_HISTORY } from '#/processing/session-history-job.ts'
import { decodeJobInput, isSessionInput } from '#/processing/session-input.ts'
import { webAccess } from '#/processing/session-policy.ts'
import { latestSessionFailures } from '#/agents/failures.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { resolveHistoryEntries, type HistoryRow, type HistoryJob } from './history-entries.ts'
import { attemptBrief, historyBriefRefs, type AttemptBrief } from './history-briefs.ts'
import { readSessionLots } from '#/agents/session/session-lots.ts'
import { readContinuations, viewKey } from '#/agents/session/continuation.ts'
import { ownItemInSession, sessionSpans } from './session-spans.ts'

/** Inbox rows sort as if their attempt were this, below every real attempt ID. */
export const INBOX_ORDER_ATTEMPT = '00000000-0000-0000-0000-000000000000'
export const INBOX_STREAM = 0
export const OUTBOX_STREAM = 1
const ENDED_STATES: readonly ProcessingStateDto[] = [
  'ready',
  'failed',
  'cancelled',
  'superseded',
  'interrupted',
]
const FAILED_STATES: readonly ProcessingStateDto[] = ['failed', 'interrupted']

/** A row's place in the history's one total order: time, then stream, attempt and sequence. */
interface HistoryPosition {
  at: string
  stream: typeof INBOX_STREAM | typeof OUTBOX_STREAM
  attemptId: string
  seq: string
}

export function encodeHistoryCursor(position: HistoryPosition) {
  const fields = [position.at, position.stream, position.attemptId, position.seq]
  return Buffer.from(JSON.stringify(fields), 'utf8').toString('base64url')
}

const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SEQUENCE = /^[1-9][0-9]{0,18}$/

/** Refuses anything this read did not issue, rather than guessing a position from it. */
export function decodeHistoryCursor(value: string): HistoryPosition {
  let fields: unknown
  try {
    fields = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    return fail('invalid_history_cursor', 400)
  }
  if (!Array.isArray(fields) || fields.length !== 4) {
    return fail('invalid_history_cursor', 400)
  }
  const [at, stream, attemptId, seq] = fields as unknown[]
  // Round-tripping refuses dates JavaScript would normalise, such as 30 February; PostgreSQL
  // has no year 0.
  const validTime =
    typeof at === 'string' &&
    ISO_MILLISECONDS.test(at) &&
    !at.startsWith('0000-') &&
    !Number.isNaN(Date.parse(at)) &&
    new Date(at).toISOString() === at
  const validStream = stream === INBOX_STREAM || stream === OUTBOX_STREAM
  const validAttempt = typeof attemptId === 'string' && UUID.test(attemptId)
  const validSeq =
    typeof seq === 'string' && SEQUENCE.test(seq) && BigInt(seq) <= 9223372036854775807n
  if (!validTime || !validStream || !validAttempt || !validSeq) {
    return fail('invalid_history_cursor', 400)
  }
  return { at, stream, attemptId, seq }
}

/**
 * The job, if it is in this batch of the caller's account and holds a session attempt of that
 * account. Its current attempt may not be a session after a switch to another profile.
 */
async function scopedSessionJob(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
): Promise<HistoryJob> {
  const rows = await client.query<{
    id: string
    batch_id: string
    stage: HistoryJob['stage']
    subject_id: string | null
    current_attempt_id: string
  }>(
    // The job's current attempt while it is a session; otherwise, as for a lot job waiting
    // unclaimed or one whose current attempt the earlier native runner holds, its latest session.
    `SELECT j.id, j.batch_id, j.stage, j.subject_id,
       COALESCE((SELECT cur.attempt_id FROM public.agent_session cur
                  WHERE cur.attempt_id=j.current_attempt_id AND cur.session_state IS NOT NULL), (
         SELECT m.attempt_id FROM public.processing_attempt_lot m JOIN public.processing_attempt a ON a.id=m.attempt_id
         JOIN public.agent_session s ON s.attempt_id=a.id WHERE m.job_id=j.id AND s.session_state IS NOT NULL
          ORDER BY m.joined_at DESC,a.number DESC,m.attempt_id DESC LIMIT 1)) AS current_attempt_id
       FROM public.processing_job j
       JOIN public.capture_batch b ON b.id=j.batch_id
      WHERE j.id=$1 AND j.batch_id=$2
        AND b.actor_id=$3 AND b.target_id=$4 AND b.target_context_id=$5
        AND ${HAS_SESSION_HISTORY}`,
    [jobId, batchId, config.actorId, config.targetId, config.targetContextId],
  )
  const job = rows.rows[0] ?? fail('session_not_found', 404)
  return {
    id: job.id,
    batchId: job.batch_id,
    stage: job.stage,
    subjectId: job.subject_id,
    currentAttemptId: job.current_attempt_id,
  }
}

/** Where an attempt's profile runs it: the paired agent VM, the host, or the fixture. */
export function runsOn(profileId: string): SessionHistoryAttemptDto['runs_on'] {
  if (profileId === 'synthetic-session/1') {
    return 'fixture'
  }
  return profileId.startsWith('shared-vm-agent/') ? 'agent_vm' : 'host'
}

/**
 * Every attempt's header, newest first, and the brief of each `/7` attempt. An attempt's span runs
 * from its queue time; its end is its latest transition, by retained order, while that is into its
 * current terminal state, since a turn's `finished_at` is not an attempt's end and idle
 * cancellation or supersession writes none. Every read returns every header, so no older page
 * loses its headers; a lineage grows only by a restart, retry or Start fresh.
 */
async function historyAttempts(client: PoolClient, config: ProcessingConfig, job: HistoryJob) {
  const rows = await client.query<{
    id: string
    number: string
    state: ProcessingStateDto
    profile_id: string
    session_state: SessionStateDto | null
    queued_at: Date
    actual_model: string | null
    sent_effort: string | null
    input_id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
    last_state: ProcessingStateDto | null
    last_state_at: Date | null
    settled_state: ProcessingStateDto | null
    last_activity_at: Date | null
  }>(
    `SELECT a.id, a.number::text,
            a.state, a.profile_id, s.session_state, s.queued_at,
            s.actual_model, s.sent_effort, i.id AS input_id, i.manifest_bytes, i.manifest_digest,
            latest.state AS last_state, latest.created_at AS last_state_at,
            (SELECT t.state FROM public.processing_transition t
              WHERE t.attempt_id=a.id AND t.state<>'superseded'
              ORDER BY t.sequence DESC LIMIT 1) AS settled_state,
            GREATEST(s.finished_at,
              (SELECT max(o.created_at) FROM public.agent_session_outbox o
                WHERE o.session_id=a.id)) AS last_activity_at
       -- Every attempt that held the job: its own, or a lot group's, with the lot's own input.
       FROM public.processing_attempt_lot m
       JOIN public.processing_attempt a ON a.id=m.attempt_id
       JOIN public.agent_session s ON s.attempt_id=a.id
       JOIN public.processing_input i ON i.id=m.input_id
       LEFT JOIN LATERAL (
         SELECT t.state, t.created_at FROM public.processing_transition t
          WHERE t.attempt_id=a.id ORDER BY t.sequence DESC LIMIT 1
       ) latest ON true
      WHERE m.job_id=$1 AND s.session_state IS NOT NULL
      ORDER BY m.joined_at DESC, a.number DESC, a.id DESC`,
    [job.id],
  )
  const views = rows.rows.map((row) => ({ attemptId: row.id, jobId: job.id }))
  const failures = await latestSessionFailures(client, config, views)
  const continuations = await readContinuations(client, config, views)
  // Start fresh supersedes a failed or interrupted attempt, so its state before that counts.
  const groupLots = await readSessionLots(
    client,
    config,
    rows.rows.map((row) => row.id),
  )
  // TODO(#463): a pinned read takes its brief and divider from the URL's lot, not the session.
  const briefs: AttemptBrief[] = []
  const headers = rows.rows.map((row, index): SessionHistoryAttemptDto => {
    const manifest = decodeJobInput(row.manifest_bytes, row.manifest_digest)
    if (!isSessionInput(manifest)) {
      return fail('agent_session_binding_invalid', 503)
    }
    if (manifest.schema_version === 'bench-intake-input/7') {
      briefs.push({
        attemptId: row.id,
        inputId: row.input_id,
        queuedAt: row.queued_at.toISOString(),
        brief: manifest.brief,
      })
    }
    const number = Number(row.number)
    const previous = rows.rows[index + 1]
    const failure = failures.get(row.id)
    const continuation = continuations.get(viewKey({ attemptId: row.id, jobId: job.id }))
    const lots = groupLots.get(row.id)
    return {
      id: row.id,
      number,
      state: row.state,
      session_state: row.session_state,
      queued_at: row.queued_at.toISOString(),
      ...attemptEnd(row),
      started_because: startedBecause(previous === undefined, previous?.settled_state ?? undefined),
      profile_id: row.profile_id,
      runs_on: runsOn(row.profile_id),
      selection: manifest.agent,
      actual_model: row.actual_model,
      ...(row.sent_effort === null ? {} : { sent_effort: row.sent_effort }),
      web: sealedWeb(row.profile_id, manifest),
      ...(failure ? { failure } : {}),
      ...(continuation ? { continuation } : {}),
      ...(lots ? { lots } : {}),
    }
  })
  return { headers, briefs }
}

/** The web setting sealed in an attempt's input; null when its profile has no web access. */
export function sealedWeb(
  profileId: string,
  manifest: { web?: SessionHistoryAttemptDto['web'] },
): SessionHistoryAttemptDto['web'] {
  return webAccess(profileId) === 'available' ? (manifest.web ?? null) : null
}

function attemptEnd(row: {
  state: ProcessingStateDto
  last_state: ProcessingStateDto | null
  last_state_at: Date | null
  last_activity_at: Date | null
}): Pick<SessionHistoryAttemptDto, 'ended'> {
  if (!ENDED_STATES.includes(row.state)) {
    return {}
  }
  if (row.last_state === row.state && row.last_state_at) {
    return { ended: { at: row.last_state_at.toISOString(), source: 'transition' } }
  }
  if (row.last_activity_at) {
    return { ended: { at: row.last_activity_at.toISOString(), source: 'last_activity' } }
  }
  return {}
}

/** Attempts record no reason for starting; only the first and a retry after a failure show. */
function startedBecause(
  first: boolean,
  previous: ProcessingStateDto | undefined,
): SessionHistoryAttemptDto['started_because'] {
  if (first) {
    return 'first'
  }
  return previous && FAILED_STATES.includes(previous) ? 'after_failure' : null
}

async function inboxCursor(client: PoolClient, jobId: string) {
  const rows = await client.query<{ acked_seq: string }>(
    'SELECT acked_seq::text FROM public.agent_session_cursor WHERE session_lineage_id=$1',
    [jobId],
  )
  return BigInt(rows.rows[0]?.acked_seq ?? '0')
}

/** Each lineage's acknowledged inbox position. */
async function inboxCursors(client: PoolClient, lineageIds: readonly string[]) {
  if (!lineageIds.length) {
    return []
  }
  const rows = await client.query<{ session_lineage_id: string; acked_seq: string }>(
    `SELECT session_lineage_id, acked_seq::text FROM public.agent_session_cursor
      WHERE session_lineage_id = ANY($1::uuid[])`,
    [lineageIds],
  )
  const acked = new Map(rows.rows.map((row) => [row.session_lineage_id, BigInt(row.acked_seq)]))
  return lineageIds.map((id) => [id, acked.get(id) ?? 0n] as const)
}

/** A stored inbox or outbox row as the history queries select it. */
export interface StoredHistoryRow {
  stream: number
  attempt_id: string | null
  attempt_number: string | null
  seq: string
  kind: string
  payload: unknown
  created_at: Date
  item_id: string | null
  actor_id: string | null
  idempotency_key: string | null
  /** The inbox row's lineage, when the query spans more than the job's own. */
  lineage_id?: string | null
}

/** Validates a stored row against its stream's contract. */
export function storedHistoryRow(row: StoredHistoryRow, jobId: string): HistoryRow {
  const createdAt = row.created_at.toISOString()
  if (row.stream === OUTBOX_STREAM) {
    const item = {
      session_id: row.attempt_id!,
      seq: row.seq,
      kind: row.kind,
      payload: row.payload,
      created_at: createdAt,
    }
    validate('SessionOutboxItem', item)
    return {
      stream: 'outbox',
      jobId,
      item: item as SessionOutboxItemDto,
      attemptNumber: Number(row.attempt_number),
    }
  }
  const item = {
    id: row.item_id!,
    seq: row.seq,
    kind: row.kind,
    payload: row.payload,
    created_at: createdAt,
  }
  validate('SessionInboxItem', item)
  return {
    stream: 'inbox',
    // Another lot's item is read against its own lineage's cursor.
    jobId: row.lineage_id ?? jobId,
    item: item as SessionInboxItemDto,
    actorId: row.actor_id,
    idempotencyKey: row.idempotency_key!,
  }
}

/**
 * One page of stored rows, newest first, from both streams in the history's total order: of every
 * session that held the job, or only of `attemptId`'s.
 */
async function historyRows(
  client: PoolClient,
  jobId: string,
  before?: HistoryPosition,
  attemptId?: string,
) {
  const rows = await client.query<StoredHistoryRow>(
    `WITH spans AS (${sessionSpans(
      // Every lot that shared a session with the job.
      `SELECT p.job_id FROM public.processing_attempt_lot p
         WHERE p.attempt_id IN (SELECT s.attempt_id FROM public.processing_attempt_lot s WHERE s.job_id=$1)`,
    )})
     SELECT h.stream, h.attempt_id, h.attempt_number, h.seq::text, h.kind, h.payload,
            h.created_at, h.item_id, h.actor_id, h.idempotency_key, h.lineage_id
       FROM (
         SELECT ${OUTBOX_STREAM} AS stream, o.session_id AS attempt_id,
                o.session_id AS order_attempt, NULL::uuid AS lineage_id, a.number::text AS attempt_number, o.seq, o.kind,
                o.payload, o.created_at, NULL::uuid AS item_id, NULL::uuid AS actor_id,
                NULL::text AS idempotency_key
           FROM public.agent_session_outbox o
           JOIN public.processing_attempt a ON a.id=o.session_id
          -- A release is the record behind a photo view's citation, not a step of its own.
          WHERE o.kind<>'photo_release'
            -- One session's whole outbox, every lot's proposals included; otherwise the job's view
            -- of every session that held it, a lot group's included, with only its own proposals.
            AND (o.session_id=$7::uuid
              OR ($7::uuid IS NULL
                AND EXISTS (SELECT 1 FROM public.processing_attempt_lot m
                             WHERE m.attempt_id=o.session_id AND m.job_id=$1)
                AND (o.kind<>'proposal'
                  OR public.processing_proposal_job((o.payload->>'proposal_id')::uuid)=$1)))
         UNION ALL
         SELECT ${INBOX_STREAM}, NULL, i.session_lineage_id, i.session_lineage_id, NULL, i.seq,
                i.kind, i.payload, i.created_at, i.id, i.actor_id, i.idempotency_key
           FROM public.agent_session_inbox i
          -- One session's: each of its lots' own items that belong to it. Otherwise the job's own
          -- items, and another lot's while both lots were in one of its sessions.
          WHERE (CASE WHEN $7::uuid IS NOT NULL THEN EXISTS (
                   SELECT 1 FROM public.processing_attempt_lot p
                    WHERE p.attempt_id=$7::uuid AND p.job_id=i.session_lineage_id
                      AND ${ownItemInSession('spans', 'p.job_id', '$7::uuid', 'i.created_at')})
                 ELSE i.session_lineage_id=$1 OR i.id IN (
                   SELECT peer_item.id
                     FROM spans mine
                     JOIN spans peer ON peer.attempt_id=mine.attempt_id AND peer.job_id<>mine.job_id
                     JOIN public.agent_session_inbox peer_item ON peer_item.session_lineage_id=peer.job_id
                    WHERE mine.job_id=$1
                      AND peer_item.created_at >= GREATEST(mine.joined_at, peer.joined_at)
                      AND peer_item.created_at < LEAST(mine.until, peer.until))
                 END)
            -- A withdrawn item not given to any attempt was never part of the conversation.
            AND (NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
              OR EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id))
       ) h
      WHERE $2::timestamptz IS NULL
         OR (h.created_at, h.stream, h.order_attempt, h.seq)
            < ($2::timestamptz, $3::integer, $4::uuid, $5::bigint)
      ORDER BY h.created_at DESC, h.stream DESC, h.order_attempt DESC, h.seq DESC
      LIMIT $6`,
    [
      jobId,
      before?.at ?? null,
      before?.stream ?? null,
      before?.attemptId ?? null,
      before?.seq ?? null,
      SESSION_HISTORY_PAGE_SIZE + 1,
      attemptId ?? null,
    ],
  )
  return rows.rows.map((row) => storedHistoryRow(row, jobId))
}

function positionOf(row: HistoryRow): HistoryPosition {
  if (row.stream === 'outbox') {
    return {
      at: row.item.created_at,
      stream: OUTBOX_STREAM,
      attemptId: row.item.session_id,
      seq: row.item.seq,
    }
  }
  return {
    at: row.item.created_at,
    stream: INBOX_STREAM,
    // Lineages number their items separately, so the lineage breaks ties between them.
    attemptId: row.jobId,
    seq: row.item.seq,
  }
}

/**
 * A `before` cursor as a position. One issued before inbox rows were ordered by lineage holds the
 * nil UUID; the rows it paged were the job's own, so it continues from the job's own lineage.
 */
function readCursor(before: string | undefined, jobId: string) {
  if (before === undefined) {
    return undefined
  }
  const position = decodeHistoryCursor(before)
  const legacy = position.stream === INBOX_STREAM && position.attemptId === INBOX_ORDER_ATTEMPT

  return legacy ? { ...position, attemptId: jobId } : position
}

/**
 * A job's session history: the newest page without `before`, the next older page with it. The
 * page, its cursor and the session metadata come from one repeatable-read snapshot, scoped to
 * the batch and the caller's account.
 */
export async function readSessionHistory(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
  options: { before?: string; attemptId?: string } = {},
): Promise<SessionHistoryDto> {
  const before = readCursor(options.before, jobId)
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const job = await scopedSessionJob(client, config, batchId, jobId)
    const { snapshot } = await captureInTransaction(client, config, batchId)
    const { headers: attempts, briefs: allBriefs } = await historyAttempts(client, config, job)
    const shown = options.attemptId ?? job.currentAttemptId
    if (options.attemptId && !attempts.some((attempt) => attempt.id === options.attemptId)) {
      fail('session_not_found', 404)
    }
    const attemptBriefs = options.attemptId
      ? allBriefs.filter((brief) => brief.attemptId === options.attemptId)
      : allBriefs
    const eligibility = await startFreshEligibility(client, config, [job.id], {
      captures: new Map([[batchId, snapshot]]),
    })
    const ackedSeq = await inboxCursor(client, jobId)
    const rows = await historyRows(client, jobId, before, options.attemptId)
    const page = rows.slice(0, SESSION_HISTORY_PAGE_SIZE)
    const peers = new Set(page.filter((row) => row.stream === 'inbox').map((row) => row.jobId))
    peers.delete(jobId)
    const context = {
      batchId: job.batchId,
      jobs: new Map([[job.id, job]]),
      ...(options.attemptId ? { members: await sessionMembers(client, options.attemptId) } : {}),
      capture: snapshot,
      ackedSeq: new Map([[job.id, ackedSeq], ...(await inboxCursors(client, [...peers]))]),
    }
    const entries = await resolveHistoryEntries(client, context, page)
    const oldest = page.at(-1)
    const olderRemain = rows.length > SESSION_HISTORY_PAGE_SIZE
    const briefs = historyBriefRefs(attemptBriefs, {
      before: before?.at,
      oldest: olderRemain ? oldest?.item.created_at : undefined,
    })
    const history: SessionHistoryDto = {
      session: {
        job_id: job.id,
        batch_id: job.batchId,
        stage: job.stage,
        subject_id: job.subjectId,
        current_attempt_id: shown,
        attempts,
        inbox_acked_seq: ackedSeq.toString(),
        start_fresh: eligibility.get(job.id)!,
      },
      entries,
      ...(briefs.length > 0 ? { briefs } : {}),
      ...(olderRemain && oldest ? { before: encodeHistoryCursor(positionOf(oldest)) } : {}),
    }
    validate('SessionHistory', history)
    return history
  })
}

/**
 * The brief a `/7` attempt of the job started from, scoped as the history is. An attempt of
 * another job, or one whose input had no brief, is not found.
 */
export async function readSessionBrief(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
  attemptId: string,
): Promise<SessionHistoryBriefDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const job = await scopedSessionJob(client, config, batchId, jobId)
    const rows = await client.query<{
      input_id: string
      queued_at: Date
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT i.id AS input_id, s.queued_at, i.manifest_bytes, i.manifest_digest
         FROM public.processing_attempt_lot m
         JOIN public.agent_session s ON s.attempt_id=m.attempt_id
         JOIN public.processing_input i ON i.id=m.input_id
        WHERE m.attempt_id=$1 AND m.job_id=$2`,
      [attemptId, job.id],
    )
    const row = rows.rows[0] ?? fail('session_brief_not_found', 404)
    const manifest = decodeJobInput(row.manifest_bytes, row.manifest_digest)
    if (manifest.schema_version !== 'bench-intake-input/7') {
      return fail('session_brief_not_found', 404)
    }
    const brief = await attemptBrief(client, job.batchId, {
      attemptId,
      inputId: row.input_id,
      queuedAt: row.queued_at.toISOString(),
      brief: manifest.brief,
    })
    validate('SessionHistoryBrief', brief)
    return brief
  })
}

/** Every lot a session held, with its subject, so a read of the whole session resolves each one's proposals. */
async function sessionMembers(client: PoolClient, attemptId: string) {
  const rows = await client.query<{ id: string; subject_id: string | null }>(
    `SELECT j.id, j.subject_id FROM public.processing_attempt_lot m
       JOIN public.processing_job j ON j.id=m.job_id
      WHERE m.attempt_id=$1`,
    [attemptId],
  )
  return new Map(rows.rows.map((row) => [row.id, { subjectId: row.subject_id }]))
}
