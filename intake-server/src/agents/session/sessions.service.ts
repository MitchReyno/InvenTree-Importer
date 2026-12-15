import { clock } from '#/time/clock.ts'
import type { Pool, PoolClient } from 'pg'
import {
  MAX_EARLIER_ATTEMPTS,
  validate,
  type AgentEffortDto,
  type AgentSessionDto,
  type AgentSessionEarlierAttemptDto,
  type AgentSessionFilter,
  type AgentSessionListDto,
  type AgentSessionQueryDto,
  type ProcessingStateDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail, mediaProfileId } from '#/processing/model.ts'
import { decodeJobInput, isSessionInput } from '#/processing/session-input.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import { runsOn, sealedWeb } from '#/agents/tools/history.service.ts'
import { latestSessionFailures } from '#/agents/failures/failures.service.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import { pausedAmong, pausedBatchIds } from '#/agents/pause.service.ts'
import { heldGroupLots, readSessionLots } from './session-lots.service.ts'
import { readContinuations, viewKey } from './continuation.service.ts'
import { batchTitles, subjectDisplay } from '#/capture/reads.service.ts'
import { batchSessionSummaries } from '#/processing/reads.service.ts'
import { selectAttemptBatchStream, selectScopedAttemptBatch } from './session-reads.repository.ts'
import { updateSentEffort, updateSessionProgress } from './sessions.repository.ts'
import {
  selectEarlierAttempts,
  selectSessionCounts,
  selectSessionPage,
  type PageRow,
} from './session-list.repository.ts'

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

async function pageRows(client: PoolClient, scope: ListScope, cursor: SessionCursor | null) {
  const rows = await selectSessionPage(
    client,
    scopeParameters(scope),
    cursor?.queuedAt ?? null,
    cursor?.attemptId ?? null,
    SESSION_PAGE_SIZE + 1,
  )
  return rows.rows
}

/** Chip counts across the scope (archived only under All) and totals that ignore the filter. */
async function countSessions(client: PoolClient, scope: ListScope) {
  const counts = await selectSessionCounts(client, scopeParameters(scope))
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
  const rows = await batchSessionSummaries(client, scopeParameters(scope), BATCH_SUMMARY_LIMIT + 1)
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
  const result = await selectEarlierAttempts(
    client,
    scopeParameters(scope),
    [...earlier.keys()],
    MAX_EARLIER_ATTEMPTS,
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
    const titleRows = await batchTitles(client, binding, batchIds)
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
    const subjectRows = await subjectDisplay(client, binding, subjectBatchIds, subjectIds)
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
    const attempts = await selectAttemptBatchStream(
      client,
      attemptId,
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
    )
    const attempt = attempts[0] ?? fail('attempt_not_found', 404)
    const updated = await updateSentEffort(client, effort, attemptId)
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
    const attempts = await selectScopedAttemptBatch(
      client,
      attemptId,
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
    )
    const attempt = attempts[0] ?? fail('attempt_not_found', 404)
    const capture = await captureInTransaction(client, binding, attempt.batchId)
    const changes = {
      ...progress,
      ...(progress.progress === 'starting' ? { startedAt: clock.wallNow() } : {}),
      ...(progress.progress === 'settled' ? { finishedAt: clock.wallNow() } : {}),
    }
    await updateSessionProgress(client, changes, attemptId)
    await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: attempt.batchId })
  })
}
