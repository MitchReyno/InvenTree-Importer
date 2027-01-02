import type { Pool, PoolClient } from 'pg'
import {
  SESSION_HISTORY_PAGE_SIZE,
  validate,
  type ProcessingStateDto,
  type SessionHistoryAttemptDto,
  type SessionHistoryBriefDto,
  type SessionHistoryDto,
  type SessionInboxItemDto,
  type ProcessingInputV7Dto,
  type SessionOutboxItemDto,
} from '@invimport/contracts'
import { readTransaction } from '#/db/read-transaction.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { webAccess } from '#/processing/sessions/session-policy.ts'
import { latestSessionFailures } from '#/agents/failures/failures.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { resolveHistoryEntries, type HistoryRow } from './history-entries.service.ts'
import type { HistoryJob } from '#/agents/model.ts'
import {
  attemptBrief,
  historyBriefRefs,
  type AttemptBrief,
  type LotBrief,
} from './history-briefs.service.ts'
import { readSessionLots } from '#/agents/session/session-lots.service.ts'
import { continuationOf, readContinuations } from '#/agents/session/continuation.service.ts'
import { memberJobs } from '#/processing/reads.service.ts'
import {
  selectHistoryAttempts,
  selectHistoryRows,
  selectScopedSessionJob,
  selectSessionBrief,
  selectSessionOpenings,
} from './history.repository.ts'
import { selectAckedSeqs, selectAckedSeqText } from './inbox.repository.ts'
import { INBOX_STREAM, OUTBOX_STREAM, type StoredHistoryRow } from '#/agents/model.ts'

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
  const rows = await selectScopedSessionJob(
    client,
    jobId,
    batchId,
    config.actorId,
    config.targetId,
    config.targetContextId,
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
 * Every attempt's header, newest first, and the brief of each attempt. An attempt's span runs
 * from its queue time; its end is its latest transition, by retained order, while that is into its
 * current terminal state, since a turn's `finished_at` is not an attempt's end and idle
 * cancellation or supersession writes none. Every read returns every header, so no older page
 * loses its headers; a lineage grows only by a restart, retry or Start fresh.
 */
async function historyAttempts(client: PoolClient, config: ProcessingConfig, job: HistoryJob) {
  const rows = await selectHistoryAttempts(client, job.id)
  const views = rows.rows.map((row) => ({ attemptId: row.id, jobId: job.id }))
  const failures = await latestSessionFailures(client, config, views)
  const continuations = await readContinuations(client, config, views)
  // Start fresh supersedes a failed or interrupted attempt, so its state before that counts.
  const groupLots = await readSessionLots(
    client,
    config,
    rows.rows.map((row) => row.id),
  )
  const briefs: AttemptBrief[] = []
  const headers = rows.rows.map((row, index): SessionHistoryAttemptDto => {
    const manifest = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
    briefs.push({
      attemptId: row.id,
      inputId: row.input_id,
      queuedAt: row.queued_at.toISOString(),
      brief: manifest.brief,
    })
    const number = Number(row.number)
    const previous = rows.rows[index + 1]
    const failure = failures.get(row.id)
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
      continuation: continuationOf(continuations, { attemptId: row.id, jobId: job.id }),
      ...(lots ? { lots } : {}),
    }
  })
  return { headers, briefs }
}

/** The web setting sealed in an attempt's input; null when its profile has no web access. */
export function sealedWeb(
  profileId: string,
  manifest: Pick<ProcessingInputV7Dto, 'web'>,
): SessionHistoryAttemptDto['web'] {
  return webAccess(profileId) === 'available' ? manifest.web : null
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

/**
 * How a session of several lots opened: each lot's brief, in its header's lot order, and why it
 * started where that holds for every lot, so the session reads the same through any of them.
 */
async function sessionOpening(
  client: PoolClient,
  attemptId: string,
  lots: NonNullable<SessionHistoryAttemptDto['lots']>,
) {
  const { rows } = await selectSessionOpenings(client, attemptId)
  const byJob = new Map(rows.map((row) => [row.job_id, row]))
  const reasons = new Set<SessionHistoryAttemptDto['started_because']>()
  const briefs: LotBrief[] = []
  for (const lot of lots) {
    const row = byJob.get(lot.job_id)!
    reasons.add(startedBecause(row.previous_id === null, row.previous_state ?? undefined))
    const manifest = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
    briefs.push({ jobId: lot.job_id, lotId: lot.lot_id, brief: manifest.brief })
  }
  const [reason] = reasons
  return { briefs, startedBecause: reasons.size === 1 ? reason : null }
}

async function inboxCursor(client: PoolClient, jobId: string) {
  const rows = await selectAckedSeqText(client, jobId)
  return BigInt(rows.rows[0]?.acked_seq ?? '0')
}

/** Each lineage's acknowledged inbox position. */
async function inboxCursors(client: PoolClient, lineageIds: readonly string[]) {
  if (!lineageIds.length) {
    return []
  }
  const rows = await selectAckedSeqs(client, lineageIds)
  const acked = new Map(rows.rows.map((row) => [row.session_lineage_id, BigInt(row.acked_seq)]))
  return lineageIds.map((id) => [id, acked.get(id) ?? 0n] as const)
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
  const rows = await selectHistoryRows(
    client,
    jobId,
    before?.at ?? null,
    before?.stream ?? null,
    before?.attemptId ?? null,
    before?.seq ?? null,
    SESSION_HISTORY_PAGE_SIZE + 1,
    attemptId ?? null,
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
 * Where a page ends, whether or not older rows remain, so a reader can look again below it for one
 * that commits late. An empty page ends where it was asked from. The page is counted in stored
 * rows, since one proposal can show as several entries.
 */
export function pageEnd(
  page: readonly HistoryRow[],
  askedFrom: string | undefined,
): Pick<SessionHistoryDto, 'bottom_cursor' | 'page_full'> {
  const oldest = page.at(-1)
  const bottom = oldest ? encodeHistoryCursor(positionOf(oldest)) : askedFrom

  return {
    ...(bottom === undefined ? {} : { bottom_cursor: bottom }),
    page_full: page.length === SESSION_HISTORY_PAGE_SIZE,
  }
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
  const before = options.before === undefined ? undefined : decodeHistoryCursor(options.before)
  return readTransaction(pool, async (client) => {
    // Set before the first read: setting it later forgets what was read.
    await prepareMediaTransaction(client)
    const job = await scopedSessionJob(client, config, batchId, jobId)
    const { snapshot } = await captureInTransaction(client, config, batchId)
    const read = await historyAttempts(client, config, job)
    const shown = options.attemptId ?? job.currentAttemptId
    if (options.attemptId && !read.headers.some((attempt) => attempt.id === options.attemptId)) {
      fail('session_not_found', 404)
    }
    const { headers: attempts, briefs: attemptBriefs } = options.attemptId
      ? await wholeSession(client, read, options.attemptId)
      : read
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
      viewer: options.attemptId ?? null,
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
      ...pageEnd(page, options.before),
      // Read in the same snapshot as the rows, so a client can tell which hints it covers.
      stream_cursor: snapshot.cursor,
    }
    validate('SessionHistory', history)
    return history
  })
}

/**
 * The brief an attempt of the job started from, scoped as the history is. An attempt of another
 * job is not found.
 */
export async function readSessionBrief(
  pool: Pool,
  config: ProcessingConfig,
  batchId: string,
  jobId: string,
  attemptId: string,
): Promise<SessionHistoryBriefDto> {
  return readTransaction(pool, async (client) => {
    const job = await scopedSessionJob(client, config, batchId, jobId)
    const rows = await selectSessionBrief(client, attemptId, job.id)
    const row = rows.rows[0] ?? fail('session_brief_not_found', 404)
    const manifest = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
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

/** The read's attempts and briefs with one session's told as the whole session's, not one lot's. */
async function wholeSession(
  client: PoolClient,
  read: Awaited<ReturnType<typeof historyAttempts>>,
  attemptId: string,
): Promise<typeof read> {
  const briefs = read.briefs.filter((brief) => brief.attemptId === attemptId)
  const lots = read.headers.find((attempt) => attempt.id === attemptId)?.lots
  if (!lots || lots.length < 2) {
    return { headers: read.headers, briefs }
  }
  const opening = await sessionOpening(client, attemptId, lots)
  return {
    headers: read.headers.map((attempt) =>
      attempt.id === attemptId ? { ...attempt, started_because: opening.startedBecause } : attempt,
    ),
    // The stage is every lot's, as the group's is.
    briefs: briefs.map((brief) => ({ ...brief, lots: opening.briefs })),
  }
}

/** Every lot a session held, with its subject, so a read of the whole session resolves each one's proposals. */
async function sessionMembers(client: PoolClient, attemptId: string) {
  const rows = await memberJobs(client, attemptId)
  return new Map(rows.rows.map((row) => [row.id, { subjectId: row.subject_id }]))
}
