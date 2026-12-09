import type { Pool, PoolClient } from 'pg'
import {
  SESSION_FAILURE_CODES,
  UNINFORMATIVE_FAILURE_CODES,
  validate,
  type SessionFailureCauseDto,
  type SessionFailureCode,
  type SessionFailureDto,
  type SessionFailureSummaryDto,
  type SessionStateDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { recoveryFor, type FailureSessionFacts } from '#/agents/failure-model.ts'
import { fail } from '#/processing/model.ts'
import { latestStatuses } from '#/agents/tools/outbox.ts'

const MAX_DIAGNOSTIC_BYTES = 16 * 1024

/** Savepoint failure cannot poison settlement or release a still-running child. */
export async function retainSessionFailure(client: PoolClient, diagnostic: SessionFailureDto) {
  await client.query('SAVEPOINT session_failure')
  try {
    validate('SessionFailure', diagnostic)
    const bytes = JSON.stringify(diagnostic)
    if (Buffer.byteLength(bytes) > MAX_DIAGNOSTIC_BYTES) {
      throw new Error('session_diagnostic_capacity')
    }
    await client.query(
      `INSERT INTO agent_session_failure(id, attempt_id, turn_count, diagnostic)
      VALUES ($1, $2, $3::bigint, $4::jsonb) ON CONFLICT(attempt_id, turn_count) DO NOTHING`,
      [diagnostic.id, diagnostic.attempt_id, diagnostic.turn, bytes],
    )
    await client.query('RELEASE SAVEPOINT session_failure')
    return true
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT session_failure')
    await client.query('RELEASE SAVEPOINT session_failure')
    process.stderr.write(
      JSON.stringify({
        event: 'session_diagnostic_unavailable',
        correlation_id: diagnostic.correlation_id,
      }) + '\n',
    )
    return false
  }
}

const LISTED_CODES = new Set<string>(SESSION_FAILURE_CODES)

/** A code that names more than "the turn failed"; a code older than the list never does. */
function informativeCode(code: string): code is SessionFailureCode {
  return LISTED_CODES.has(code) && !UNINFORMATIVE_FAILURE_CODES.has(code as SessionFailureCode)
}

/**
 * The recorded cause from the allowlists only: the innermost informative code and the provider's
 * error. Absent when neither says more than that the turn failed, as before causes were kept.
 */
export function failureCause(diagnostic: SessionFailureDto): SessionFailureCauseDto | undefined {
  const codes = [diagnostic.code, ...diagnostic.causes.map((cause) => cause.code)]
  const specific = codes.filter(informativeCode).at(-1)
  const providerError = diagnostic.provider_error
  if (!specific && !providerError) {
    return undefined
  }
  return {
    code: specific ?? 'agent_turn_failed',
    provider: diagnostic.provider,
    ...(providerError ? { provider_error: providerError } : {}),
  }
}

/**
 * What decides how a failure's session continues: the session's state, whether its attempt is
 * still a job's current one (Start fresh, a retry or a restart moves the job on, and the wake
 * sweep and `queueSessionResume` wake only the newest), and whether its batch is paused or
 * archived (`wakePendingSessions` skips both). Needs `session`, `attempt` and `batch` in scope.
 */
const SESSION_FACTS = `session.session_state,
  EXISTS (SELECT 1 FROM processing_job job WHERE job.current_attempt_id = attempt.id) AS current,
  EXISTS (SELECT 1 FROM agent_batch_pause pause WHERE pause.batch_id = attempt.batch_id) AS paused,
  batch.archived`

type SessionFactsRow = {
  diagnostic: SessionFailureDto
  session_state: SessionStateDto | null
  current: boolean
  paused: boolean
  archived: boolean
}

function sessionFacts(row: SessionFactsRow): FailureSessionFacts {
  if (row.session_state === null) {
    return null
  }
  return {
    state: row.session_state,
    current: row.current,
    paused: row.paused,
    archived: row.archived,
  }
}

/**
 * Each attempt's failure for its current turn, with its cause, its last status line and the
 * advice for the session's state now.
 */
export async function latestSessionFailures(client: Pool | PoolClient, attemptIds: string[]) {
  if (!attemptIds.length) {
    return new Map<string, SessionFailureSummaryDto>()
  }
  const result = await client.query<SessionFactsRow & { attempt_id: string }>(
    `
    SELECT failure.attempt_id, failure.diagnostic, ${SESSION_FACTS}
    FROM agent_session_failure failure
    JOIN agent_session session ON session.attempt_id = failure.attempt_id AND session.turn_count = failure.turn_count
    JOIN processing_attempt attempt ON attempt.id = failure.attempt_id
    JOIN capture_batch batch ON batch.id = attempt.batch_id
    WHERE failure.attempt_id = ANY($1::uuid[])`,
    [attemptIds],
  )
  const statuses = await latestStatuses(
    client,
    result.rows.map((row) => row.attempt_id),
  )
  const summaries = new Map<string, SessionFailureSummaryDto>()
  for (const row of result.rows) {
    validate('SessionFailure', row.diagnostic)
    const { id, category, summary, details_available, timestamp } = row.diagnostic
    const cause = failureCause(row.diagnostic)
    const lastStatus = statuses.get(row.attempt_id)
    summaries.set(row.attempt_id, {
      id,
      category,
      summary,
      recovery: recoveryFor(row.diagnostic, sessionFacts(row)),
      details_available,
      failed_at: timestamp,
      ...(cause ? { cause } : {}),
      // The failure summary keeps its original shape, without the line's sequence.
      ...(lastStatus ? { last_status: { text: lastStatus.text, at: lastStatus.at } } : {}),
    })
  }
  return summaries
}

/** Read authority is the retained command's actor and complete target binding. */
export async function readSessionFailure(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
  failureId: string,
): Promise<SessionFailureDto> {
  const result = await pool.query<SessionFactsRow>(
    `
    SELECT failure.diagnostic, ${SESSION_FACTS}
    FROM agent_session_failure failure
    JOIN processing_attempt attempt ON attempt.id = failure.attempt_id
    JOIN capture_batch batch ON batch.id = attempt.batch_id
    JOIN command command ON command.id = attempt.command_id
    -- Any turn's failure, as the details of an earlier one are read too, gets today's advice.
    LEFT JOIN agent_session session ON session.attempt_id = failure.attempt_id
    WHERE failure.id = $1 AND failure.attempt_id = $2
      AND command.actor_id = $3 AND command.target_id = $4 AND command.target_context_id = $5`,
    [failureId, attemptId, binding.actorId, binding.targetId, binding.targetContextId],
  )
  const row = result.rows[0] ?? fail('session_failure_not_found', 404)
  validate('SessionFailure', row.diagnostic)
  // The stored advice was written for the moment of failure; the details give today's.
  return { ...row.diagnostic, recovery: recoveryFor(row.diagnostic, sessionFacts(row)) }
}
