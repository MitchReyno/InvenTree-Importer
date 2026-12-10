import type { Pool, PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import {
  MAX_EARLIER_ATTEMPTS,
  validate,
  type AgentEffortDto,
  type AgentSessionDto,
  type AgentSessionEarlierAttemptDto,
  type AgentSessionFilter,
  type AgentSessionListDto,
  type AgentSessionQueryDto,
  type ProcessingStageV2Dto,
  type ProcessingStateDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { commands } from '#/db/schema.ts'
import { appendEvent } from '#/db/authority.ts'
import { processingAttempts } from '#/processing/schema.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { captureBatches } from '#/capture/schema.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { fail, mediaProfileId } from '#/processing/model.ts'
import { decodeJobInput, isSessionInput } from '#/processing/session-input.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { latestStatuses } from '#/agents/tools/outbox.ts'
import { runsOn, sealedWeb } from '#/agents/tools/history.ts'
import { latestSessionFailures } from '#/agents/failures.ts'
import { agentSessions } from '#/agents/schema.ts'
import { isSessionProfile } from '#/processing/session-policy.ts'
import { pausedAmong, pausedBatchIds } from '#/agents/pause.ts'
import { heldGroupLots, readSessionLots } from './session-lots.ts'
import { readContinuations, viewKey } from './continuation.ts'

const SESSION_PAGE_SIZE = 50
const BATCH_SUMMARY_LIMIT = 1000
const ENDED_STATES: readonly ProcessingStateDto[] = [
  'ready',
  'failed',
  'cancelled',
  'superseded',
  'interrupted',
]

/** Whether the configured profile runs agent sessions at all. */
export function sessionsSupported(config: Pick<ProcessingConfig, 'profileId'>) {
  return isSessionProfile(config.profileId ?? mediaProfileId)
}

interface SessionCursor {
  queuedAt: string
  attemptId: string
}

const ISO_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function encodeSessionCursor(cursor: SessionCursor) {
  return Buffer.from(JSON.stringify([cursor.queuedAt, cursor.attemptId]), 'utf8').toString(
    'base64url',
  )
}

/** Refuses anything this list did not issue, rather than guessing a position from it. */
export function decodeSessionCursor(value: string): SessionCursor {
  let fields: unknown
  try {
    fields = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    return fail('invalid_session_cursor', 400)
  }
  if (!Array.isArray(fields) || fields.length !== 2) {
    return fail('invalid_session_cursor', 400)
  }
  const [queuedAt, attemptId] = fields as unknown[]
  const validTime =
    typeof queuedAt === 'string' &&
    ISO_MILLISECONDS.test(queuedAt) &&
    // PostgreSQL has no year 0.
    !queuedAt.startsWith('0000-') &&
    !Number.isNaN(Date.parse(queuedAt)) &&
    new Date(queuedAt).toISOString() === queuedAt
  const validAttempt = typeof attemptId === 'string' && UUID.test(attemptId)
  if (!validTime || !validAttempt) {
    return fail('invalid_session_cursor', 400)
  }
  return { queuedAt, attemptId }
}

/** The browser's local day, as two instants; Done today needs both, in order. */
function dayBounds(query: AgentSessionQueryDto) {
  const given = [query.day_start, query.day_end].filter((bound) => bound !== undefined)
  if (given.length === 0) {
    return null
  }
  const start = Date.parse(query.day_start ?? '')
  const end = Date.parse(query.day_end ?? '')
  if (given.length !== 2 || Number.isNaN(start) || Number.isNaN(end) || start >= end) {
    return fail('invalid_session_query', 400)
  }
  return { start: new Date(start), end: new Date(end) }
}

/**
 * One row per job in the caller's account, its newest session attempt first, with each chip's
 * rule as a column. Parameters: $1–$3 the account, $4 the batch or null, $5–$6 the day bounds or
 * null, $7 the filter, $8 the ended states, $9 the held lot jobs. Done today ends by the attempt's latest transition, never `finished_at`.
 */
const CLASSIFIED_SESSIONS = `
  WITH accounted AS (
    SELECT a.id AS attempt_id, a.job_id, a.batch_id, a.number, a.state, a.profile_id, a.input_id,
           s.queued_at, s.session_state
      FROM public.processing_attempt a
      JOIN public.agent_session s ON s.attempt_id=a.id
      JOIN public.command c ON c.id=a.command_id
     WHERE c.actor_id=$1 AND c.target_id=$2 AND c.target_context_id=$3
       AND ($4::uuid IS NULL OR a.batch_id=$4::uuid)
  ),
  -- The earlier native runner's record has no session state, and the session history never reads
  -- it. Beside a job's session it shows only while it holds a slot or the lane, folded.
  scoped AS (
    SELECT * FROM accounted x
     WHERE x.session_state IS NOT NULL
        OR EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=x.attempt_id)
        OR EXISTS (SELECT 1 FROM public.processing_lane lane WHERE lane.attempt_id=x.attempt_id)
        OR NOT EXISTS (
          SELECT 1 FROM public.processing_attempt_lot m
            JOIN accounted y ON y.attempt_id=m.attempt_id
           WHERE m.job_id=x.job_id AND y.session_state IS NOT NULL)
  ),
  -- Each lot job's newest session, as its session page opens it: its current attempt, or while it
  -- waits for a claim, the newest session it took part in.
  served AS (
    SELECT DISTINCT ON (m.job_id) m.job_id, scoped.attempt_id
      FROM scoped
      JOIN public.processing_attempt_lot m ON m.attempt_id=scoped.attempt_id
      JOIN public.processing_job j ON j.id=m.job_id
     ORDER BY m.job_id, (scoped.session_state IS NOT NULL) DESC,
              COALESCE(j.current_attempt_id=scoped.attempt_id, false) DESC,
              m.joined_at DESC, scoped.number DESC, scoped.attempt_id DESC
  ),
  -- One row per newest session, keyed by a lot still working in it (in it, and not held by Match),
  -- then one still in it, so its drawer and page send to a lot the session reads; then by its anchor
  -- job while that is the anchor's newest, else by the first lot whose newest it is. Each job keys
  -- at most one row and opens that session.
  listed AS (
    SELECT DISTINCT ON (served.attempt_id) served.attempt_id, served.job_id
      FROM served
      JOIN scoped ON scoped.attempt_id=served.attempt_id
      JOIN public.processing_attempt_lot m
        ON m.attempt_id=served.attempt_id AND m.job_id=served.job_id
     ORDER BY served.attempt_id, (m.state='active' AND NOT m.job_id=ANY($9::uuid[])) DESC,
              m.state='active' DESC, served.job_id=scoped.job_id DESC,
              m.joined_at, served.job_id
  ),
  newest AS (
    SELECT scoped.attempt_id, listed.job_id, scoped.batch_id,
           scoped.number, scoped.state, scoped.profile_id, scoped.input_id, scoped.queued_at,
           b.archived, latest.state AS last_state, latest.created_at AS last_at
      FROM listed
      JOIN scoped ON scoped.attempt_id=listed.attempt_id
      JOIN public.capture_batch b ON b.id=scoped.batch_id
      LEFT JOIN LATERAL (
        SELECT t.state, t.created_at FROM public.processing_transition t
         WHERE t.attempt_id=scoped.attempt_id ORDER BY t.sequence DESC LIMIT 1
      ) latest ON true
  ),
  classified AS (
    SELECT newest.*,
           state IN ('failed','interrupted','waiting_for_login','waiting_for_user') AS needs_attention,
           state='running' AS working,
           state='waiting_for_user' AS waiting,
           state IN ('queued','waiting_for_capacity') AS queued,
           COALESCE(state = ANY($8::text[]) AND last_state=state
             AND last_at >= $5::timestamptz AND last_at < $6::timestamptz, false) AS done_today
      FROM newest
  ),
  matched AS (
    SELECT classified.*,
           ($7::text='all' OR NOT archived) AND CASE $7::text
             WHEN 'needs_attention' THEN needs_attention
             WHEN 'working' THEN working
             WHEN 'waiting' THEN waiting
             WHEN 'queued' THEN queued
             WHEN 'done_today' THEN done_today
             ELSE true
           END AS matches
      FROM classified
  )`

interface ListScope {
  config: ProcessingConfig
  batchId: string | null
  day: { start: Date; end: Date } | null
  filter: AgentSessionFilter
  /** The lot jobs Match holds in the scope's live groups (`heldGroupLots`). */
  held: readonly string[]
}

function scopeParameters(scope: ListScope) {
  return [
    scope.config.actorId,
    scope.config.targetId,
    scope.config.targetContextId,
    scope.batchId,
    scope.day?.start ?? null,
    scope.day?.end ?? null,
    scope.filter,
    ENDED_STATES,
    scope.held,
  ]
}

interface PageRow {
  attempt_id: string
  /** The job the row opens, whose session page shows this session. */
  job_id: string
  batch_id: string
  number: string
  state: ProcessingStateDto
  profile_id: string
  queued_at: Date
  archived: boolean
  last_state: ProcessingStateDto | null
  last_at: Date | null
  subject_id: string | null
  stage: ProcessingStageV2Dto
  current_attempt_id: string
  started_at: Date | null
  finished_at: Date | null
  native_session_id: string | null
  actual_model: string | null
  progress: AgentSessionDto['progress']
  session_state: SessionStateDto | null
  occupies_lane: boolean
  manifest_bytes: Buffer
  manifest_digest: Buffer
}

async function pageRows(client: PoolClient, scope: ListScope, cursor: SessionCursor | null) {
  const rows = await client.query<PageRow>(
    `${CLASSIFIED_SESSIONS}
     SELECT m.attempt_id, m.job_id, m.batch_id, m.number::text, m.state, m.profile_id, m.queued_at,
            m.archived, m.last_state, m.last_at, j.subject_id, j.stage, j.current_attempt_id,
            s.started_at, s.finished_at, s.native_session_id, s.actual_model, s.progress,
            s.session_state, i.manifest_bytes, i.manifest_digest,
            (EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=m.attempt_id)
              OR EXISTS (SELECT 1 FROM public.processing_lane lane
                          WHERE lane.attempt_id=m.attempt_id)) AS occupies_lane
       FROM matched m
       JOIN public.processing_job j ON j.id=m.job_id
       JOIN public.agent_session s ON s.attempt_id=m.attempt_id
       JOIN public.processing_input i ON i.id=m.input_id
      WHERE m.matches
        AND ($10::timestamptz IS NULL OR (m.queued_at, m.attempt_id) < ($10::timestamptz, $11::uuid))
      ORDER BY m.queued_at DESC, m.attempt_id DESC
      LIMIT $12`,
    [
      ...scopeParameters(scope),
      cursor?.queuedAt ?? null,
      cursor?.attemptId ?? null,
      SESSION_PAGE_SIZE + 1,
    ],
  )
  return rows.rows
}

/** Chip counts across the scope (archived only under All) and totals that ignore the filter. */
async function countSessions(client: PoolClient, scope: ListScope) {
  const counts = await client.query<Record<string, string>>(
    `${CLASSIFIED_SESSIONS}
     SELECT count(*) FILTER (WHERE needs_attention AND NOT archived)::text AS needs_attention,
            count(*) FILTER (WHERE working AND NOT archived)::text AS working,
            count(*) FILTER (WHERE waiting AND NOT archived)::text AS waiting,
            count(*) FILTER (WHERE queued AND NOT archived)::text AS queued,
            count(*) FILTER (WHERE done_today AND NOT archived)::text AS done_today,
            count(*)::text AS all,
            count(*) FILTER (WHERE queued)::text AS queued_total,
            count(*) FILTER (WHERE waiting)::text AS waiting_total,
            (SELECT count(*) FROM accounted
              WHERE EXISTS (SELECT 1 FROM public.agent_slot slot
                             WHERE slot.attempt_id=accounted.attempt_id)
                 OR EXISTS (SELECT 1 FROM public.processing_lane lane
                             WHERE lane.attempt_id=accounted.attempt_id))::text AS slots_in_use
       FROM matched`,
    scopeParameters(scope),
  )
  const row = counts.rows[0]

  const count = (name: string) => Number(row[name])

  return {
    counts: {
      needs_attention: count('needs_attention'),
      working: count('working'),
      waiting: count('waiting'),
      queued: count('queued'),
      ...(scope.day ? { done_today: count('done_today') } : {}),
      all: count('all'),
    },
    totals: {
      slots_in_use: count('slots_in_use'),
      queued: count('queued_total'),
      waiting: count('waiting_total'),
    },
  }
}

/** Every batch in scope, newest activity first; archived ones only under All. */
async function batchSummaries(client: PoolClient, scope: ListScope) {
  const rows = await client.query<{
    batch_id: string
    archived: boolean
    sessions: string
    matching: string
    first_started_at: Date | null
  }>(
    `${CLASSIFIED_SESSIONS}
     SELECT g.batch_id, g.archived, g.sessions::text, g.matching::text,
            (SELECT min(t.created_at) FROM public.processing_transition t
               JOIN accounted started ON started.attempt_id=t.attempt_id
              WHERE started.batch_id=g.batch_id AND t.state='running') AS first_started_at
       FROM (
         SELECT batch_id, archived, count(*) AS sessions,
                count(*) FILTER (WHERE matches) AS matching, max(queued_at) AS newest
           FROM matched
          WHERE $7::text='all' OR NOT archived
          GROUP BY batch_id, archived
       ) g
      ORDER BY g.newest DESC, g.batch_id DESC
      LIMIT $10`,
    [...scopeParameters(scope), BATCH_SUMMARY_LIMIT + 1],
  )
  const batches = rows.rows.slice(0, BATCH_SUMMARY_LIMIT).map((row) => ({
    batch_id: row.batch_id,
    archived: row.archived,
    sessions: Number(row.sessions),
    matching: Number(row.matching),
    first_started_at: row.first_started_at?.toISOString() ?? null,
  }))
  return { batches, truncated: rows.rows.length > BATCH_SUMMARY_LIMIT }
}

/** An ended attempt's latest transition into its current state; none while it is live. */
function endedAt(row: {
  state: ProcessingStateDto
  last_state: ProcessingStateDto | null
  last_at: Date | null
}) {
  const ended = ENDED_STATES.includes(row.state) && row.last_state === row.state && row.last_at
  return ended ? row.last_at!.toISOString() : undefined
}

/**
 * Each row's earlier sessions, newest first and bounded, with how many there are: every session
 * without a row of its own whose anchor lot's newest session is the row's. Each names that anchor
 * lot, whose session page opens the row's session and shows it; one still holding a slot is
 * always carried, beyond the bound.
 */
async function earlierAttempts(client: PoolClient, scope: ListScope, rows: PageRow[]) {
  const earlier = new Map<string, { attempts: AgentSessionEarlierAttemptDto[]; count: number }>()
  for (const row of rows) {
    earlier.set(row.attempt_id, { attempts: [], count: 0 })
  }
  if (!rows.length) {
    return earlier
  }
  const result = await client.query<{
    attempt_id: string
    row_attempt_id: string
    job_id: string
    occupies_slot: boolean
    number: string
    state: ProcessingStateDto
    session_state: SessionStateDto | null
    queued_at: Date
    last_state: ProcessingStateDto | null
    last_at: Date | null
    total: string
  }>(
    `${CLASSIFIED_SESSIONS},
     folded AS (
       SELECT scoped.attempt_id, served.attempt_id AS row_attempt_id, scoped.job_id, scoped.number,
              scoped.state, scoped.queued_at,
              EXISTS (SELECT 1 FROM public.agent_slot slot WHERE slot.attempt_id=scoped.attempt_id)
                OR EXISTS (SELECT 1 FROM public.processing_lane lane
                            WHERE lane.attempt_id=scoped.attempt_id) AS occupies_slot
         FROM scoped
         JOIN served ON served.job_id=scoped.job_id
        WHERE served.attempt_id=ANY($10::uuid[])
          AND NOT EXISTS (SELECT 1 FROM listed WHERE listed.attempt_id=scoped.attempt_id)
     )
     SELECT e.* FROM (
       SELECT f.attempt_id, f.row_attempt_id, f.job_id, f.occupies_slot, f.number::text, f.state,
              s.session_state, f.queued_at,
              latest.state AS last_state, latest.created_at AS last_at,
              row_number() OVER (PARTITION BY f.row_attempt_id
                                 ORDER BY f.queued_at DESC, f.number DESC, f.attempt_id DESC)
                AS position,
              (count(*) OVER (PARTITION BY f.row_attempt_id))::text AS total
         FROM folded f
         JOIN public.agent_session s ON s.attempt_id=f.attempt_id
         LEFT JOIN LATERAL (
           SELECT t.state, t.created_at FROM public.processing_transition t
            WHERE t.attempt_id=f.attempt_id ORDER BY t.sequence DESC LIMIT 1
         ) latest ON true
     ) e
     WHERE e.position <= $11 OR e.occupies_slot
     ORDER BY e.row_attempt_id, e.position`,
    [...scopeParameters(scope), [...earlier.keys()], MAX_EARLIER_ATTEMPTS],
  )
  const failures = await latestSessionFailures(
    client,
    scope.config,
    result.rows.map((row) => ({ attemptId: row.attempt_id, jobId: row.job_id })),
  )
  for (const row of result.rows) {
    const job = earlier.get(row.row_attempt_id)!
    const ended = endedAt(row)
    const failure = failures.get(row.attempt_id)
    job.count = Number(row.total)
    job.attempts.push({
      attempt_id: row.attempt_id,
      job_id: row.job_id,
      number: Number(row.number),
      state: row.state,
      session_state: row.session_state,
      queued_at: row.queued_at.toISOString(),
      occupies_slot: row.occupies_slot,
      ...(ended ? { ended_at: ended } : {}),
      ...(failure ? { failure } : {}),
    })
  }
  return earlier
}

function listScope(config: ProcessingConfig, query: AgentSessionQueryDto): ListScope {
  const day = dayBounds(query)
  const filter = query.filter ?? 'all'
  if (filter === 'done_today' && !day) {
    fail('invalid_session_query', 400)
  }
  return { config, batchId: query.batch_id ?? null, day, filter, held: [] }
}

interface SessionDisplayData {
  titles: Map<string, string>
  subjects: Map<string, { label: string; liveLot: boolean }>
}

/** A subject whose label a row shows: its own, or one of the lots its session serves. */
interface SubjectReference {
  batch_id: string
  subject_id: string | null
}

async function resolveSessionDisplayData(
  client: PoolClient,
  binding: ProcessingConfig,
  batchIds: readonly string[],
  references: readonly SubjectReference[],
): Promise<SessionDisplayData> {
  const titles = new Map<string, string>()
  const subjects = new Map<string, { label: string; liveLot: boolean }>()
  if (batchIds.length > 0) {
    const titleRows = await client.query<{ id: string; title: string }>(
      `SELECT id, title
         FROM public.capture_batch
        WHERE actor_id = $1
          AND target_id = $2
          AND target_context_id = $3
          AND id = ANY($4::uuid[])`,
      [binding.actorId, binding.targetId, binding.targetContextId, batchIds],
    )
    for (const row of titleRows.rows) {
      titles.set(row.id, row.title)
    }
  }
  const subjectBatchIds = [
    ...new Set(references.filter((row) => row.subject_id !== null).map((row) => row.batch_id)),
  ]
  const subjectIds = [
    ...new Set(references.flatMap((row) => (row.subject_id === null ? [] : [row.subject_id]))),
  ]
  if (subjectIds.length > 0) {
    const subjectRows = await client.query<{
      batch_id: string
      id: string
      label: string
      live_lot: boolean
    }>(
      `SELECT s.batch_id,
              s.id,
              s.label,
              (s.kind = 'lot' AND r.lot_id IS NULL) AS live_lot
         FROM public.capture_subject s
         JOIN public.capture_batch b
           ON b.id = s.batch_id
         LEFT JOIN public.capture_lot_retirement r
           ON r.batch_id = s.batch_id
          AND r.lot_id = s.id
        WHERE b.actor_id = $1
          AND b.target_id = $2
          AND b.target_context_id = $3
          AND s.batch_id = ANY($4::uuid[])
          AND s.id = ANY($5::uuid[])`,
      [binding.actorId, binding.targetId, binding.targetContextId, subjectBatchIds, subjectIds],
    )
    for (const row of subjectRows.rows) {
      subjects.set(`${row.batch_id}:${row.id}`, { label: row.label, liveLot: row.live_lot })
    }
  }
  return { titles, subjects }
}

/**
 * The Agents read: one row per session (job) in the caller's account, filtered before paging, with
 * scoped chip and batch counts and slot, queued and waiting totals that ignore the filter. Rows
 * carry their earlier attempts and whether Start fresh would be accepted now.
 */
export async function listAgentSessions(
  pool: Pool,
  binding: ProcessingConfig,
  query: AgentSessionQueryDto = {},
): Promise<AgentSessionListDto> {
  const scope = listScope(binding, query)
  const includeDisplay = query.include_display === 'true'
  const cursor = query.before === undefined ? null : decodeSessionCursor(query.before)
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    scope.held = await heldGroupLots(client, binding, scope.batchId)
    const rows = await pageRows(client, scope, cursor)
    const page = rows.slice(0, SESSION_PAGE_SIZE)
    const attemptIds = page.map((row) => row.attempt_id)
    const { counts, totals } = await countSessions(client, scope)
    const summary = await batchSummaries(client, scope)
    const views = page.map((row) => ({ attemptId: row.attempt_id, jobId: row.job_id }))
    const failures = await latestSessionFailures(client, binding, views)
    const statuses = await latestStatuses(client, attemptIds)
    const earlier = await earlierAttempts(client, scope, page)
    const eligibility = await startFreshEligibility(
      client,
      binding,
      page.map((row) => row.job_id),
    )
    const paused = await pausedBatchIds(client, binding)
    const pausedSet = await pausedAmong(client, [...new Set(page.map((row) => row.batch_id))])
    const continuations = await readContinuations(client, binding, views, eligibility)
    const groupLots = await readSessionLots(client, binding, attemptIds)
    const lotReferences = page.flatMap((row) =>
      (groupLots.get(row.attempt_id) ?? []).map((lot) => ({
        batch_id: row.batch_id,
        subject_id: lot.lot_id,
      })),
    )
    const display = includeDisplay
      ? await resolveSessionDisplayData(
          client,
          binding,
          [
            ...new Set([
              ...summary.batches.map((batch) => batch.batch_id),
              ...page.map((row) => row.batch_id),
            ]),
          ],
          [...page, ...lotReferences],
        )
      : null
    const sessions = page.map((row) =>
      sessionRow(row, {
        failure: failures.get(row.attempt_id),
        continuation: continuations.get(viewKey({ attemptId: row.attempt_id, jobId: row.job_id })),
        status: statuses.get(row.attempt_id) ?? null,
        earlier: earlier.get(row.attempt_id)!,
        eligibility: eligibility.get(row.job_id)!,
        paused: pausedSet.has(row.batch_id),
        lots: groupLots.get(row.attempt_id)?.map((lot) =>
          display
            ? {
                ...lot,
                label: display.subjects.get(`${row.batch_id}:${lot.lot_id}`)?.label ?? null,
              }
            : lot,
        ),
        display: display
          ? {
              batchTitle: display.titles.get(row.batch_id),
              subject: row.subject_id
                ? (display.subjects.get(`${row.batch_id}:${row.subject_id}`) ?? null)
                : null,
            }
          : null,
      }),
    )
    const batches = display
      ? summary.batches.map((batch) => {
          const title = display.titles.get(batch.batch_id)
          return title ? { ...batch, title } : batch
        })
      : summary.batches
    const last = page.at(-1)
    return {
      sessions,
      filter: scope.filter,
      counts,
      totals,
      batches,
      ...(summary.truncated ? { batches_truncated: true as const } : {}),
      paused_batch_ids: paused.ids,
      ...(paused.truncated ? { paused_truncated: true as const } : {}),
      // TODO(#450): a row that moves above this cursor between page reads is skipped.
      next_before:
        rows.length > SESSION_PAGE_SIZE && last
          ? encodeSessionCursor({
              queuedAt: last.queued_at.toISOString(),
              attemptId: last.attempt_id,
            })
          : null,
      sessions_supported: sessionsSupported(binding),
    }
  })
}

function sessionRow(
  row: PageRow,
  facts: {
    failure: AgentSessionDto['failure']
    continuation: AgentSessionDto['continuation']
    status: AgentSessionDto['latest_status']
    earlier: { attempts: AgentSessionEarlierAttemptDto[]; count: number }
    eligibility: AgentSessionDto['start_fresh']
    paused: boolean
    lots: AgentSessionDto['lots']
    display: {
      batchTitle: string | undefined
      subject: { label: string; liveLot: boolean } | null
    } | null
  },
): AgentSessionDto {
  const manifest = decodeJobInput(row.manifest_bytes, row.manifest_digest)
  if (manifest.schema_version !== 'bench-intake-input/4' && !isSessionInput(manifest)) {
    fail('agent_session_binding_invalid', 503)
  }
  return {
    attempt_id: row.attempt_id,
    ...(facts.failure ? { failure: facts.failure } : {}),
    batch_id: row.batch_id,
    job_id: row.job_id,
    subject_id: row.subject_id,
    stage: row.stage,
    state: row.state,
    latest_on_job: row.current_attempt_id === row.attempt_id,
    attempt_number: Number(row.number),
    selection: manifest.agent,
    settings_revision: manifest.settings_revision,
    queued_at: row.queued_at.toISOString(),
    started_at: row.started_at?.toISOString() ?? null,
    finished_at: row.finished_at?.toISOString() ?? null,
    state_since: (row.last_at ?? row.queued_at).toISOString(),
    native_session_id: row.native_session_id,
    actual_model: row.actual_model,
    progress: row.progress,
    occupies_lane: row.occupies_lane,
    session_state: row.session_state,
    ...(facts.continuation ? { continuation: facts.continuation } : {}),
    latest_status: facts.status,
    ...(facts.paused ? { paused: true as const } : {}),
    archived: row.archived,
    runs_on: runsOn(row.profile_id),
    web: isSessionInput(manifest) ? sealedWeb(row.profile_id, manifest) : null,
    start_fresh: facts.eligibility,
    earlier_attempts: facts.earlier.attempts,
    earlier_attempt_count: facts.earlier.count,
    ...(facts.lots ? { lots: facts.lots } : {}),
    ...(facts.display
      ? {
          ...(facts.display.batchTitle ? { batch_title: facts.display.batchTitle } : {}),
          subject_label: facts.display.subject?.label ?? null,
          subject_live_lot: facts.display.subject?.liveLot ?? false,
        }
      : {}),
  }
}

/**
 * Records the effort a turn passed to the CLI, and tells open session views. Every turn of an
 * attempt sends the effort its input sealed, so a later turn writes the same value.
 */
export async function recordSentEffort(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
  effort: AgentEffortDto,
) {
  validate('AgentEffort', effort)
  await transaction(pool, async (client) => {
    // The stream comes from the batch row, never a rebuilt snapshot: an effort write mustn't
    // depend on Capture's size limits.
    const attempts = await executeDatabaseQuery(
      queryDatabase(client)
        .select({ batchId: processingAttempts.batchId, streamId: captureBatches.streamId })
        .from(processingAttempts)
        .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
        .innerJoin(captureBatches, eq(captureBatches.id, processingAttempts.batchId))
        .where(
          and(
            eq(processingAttempts.id, attemptId),
            eq(commands.actorId, binding.actorId),
            eq(commands.targetId, binding.targetId),
            eq(commands.targetContextId, binding.targetContextId),
            // The batch is held to the same scope, as a Capture read would hold it.
            eq(captureBatches.actorId, binding.actorId),
            eq(captureBatches.targetId, binding.targetId),
            eq(captureBatches.targetContextId, binding.targetContextId),
          ),
        ),
    )
    const attempt = attempts[0] ?? fail('attempt_not_found', 404)
    const updated = await executeDatabaseQuery(
      queryDatabase(client)
        .update(agentSessions)
        .set({ sentEffort: effort })
        .where(eq(agentSessions.attemptId, attemptId))
        .returning({ attemptId: agentSessions.attemptId }),
    )
    if (!updated.length) {
      fail('attempt_not_found', 404)
    }
    // Only the session row changed; the session history shows it.
    await appendEvent(client, attempt.streamId, 'session_changed', { batch_id: attempt.batchId })
  })
}

export interface SessionProgress {
  progress: 'starting' | 'responding' | 'settled'
  nativeSessionId?: string
  actualModel?: string
}

export async function recordSessionProgress(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
  progress: SessionProgress,
) {
  // Metadata is server-owned, bounded and deliberately excludes provider messages, reasoning and errors.
  for (const value of [progress.nativeSessionId, progress.actualModel]) {
    if (value !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)) {
      fail('agent_session_metadata_invalid', 422)
    }
  }
  await transaction(pool, async (client) => {
    const attempts = await executeDatabaseQuery(
      queryDatabase(client)
        .select({ batchId: processingAttempts.batchId })
        .from(processingAttempts)
        .innerJoin(commands, eq(commands.id, processingAttempts.commandId))
        .where(
          and(
            eq(processingAttempts.id, attemptId),
            eq(commands.actorId, binding.actorId),
            eq(commands.targetId, binding.targetId),
            eq(commands.targetContextId, binding.targetContextId),
          ),
        ),
    )
    const attempt = attempts[0] ?? fail('attempt_not_found', 404)
    const capture = await captureInTransaction(client, binding, attempt.batchId)
    const changes = {
      ...progress,
      ...(progress.progress === 'starting' ? { startedAt: new Date() } : {}),
      ...(progress.progress === 'settled' ? { finishedAt: new Date() } : {}),
    }
    await executeDatabaseQuery(
      queryDatabase(client)
        .update(agentSessions)
        .set(changes)
        .where(eq(agentSessions.attemptId, attemptId)),
    )
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: attempt.batchId })
  })
}
