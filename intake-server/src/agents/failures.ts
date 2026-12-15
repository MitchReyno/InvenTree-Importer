import type { Pool, PoolClient } from 'pg'
import {
  SESSION_FAILURE_CODES,
  UNINFORMATIVE_FAILURE_CODES,
  validate,
  type SessionFailureCauseDto,
  type SessionFailureCode,
  type SessionFailureDto,
  type SessionFailureSummaryDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { recoveryFor } from '#/agents/failure-model.ts'
import { readContinuations, viewKey, type ContinuationView } from '#/agents/session/continuation.ts'
import { groupMembers } from '#/agents/session/group-members.ts'
import { transaction } from '#/db/database.ts'
import { fail } from '#/processing/model.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import type { EventLog } from '#/events/log.ts'

const MAX_DIAGNOSTIC_BYTES = 16 * 1024

/** Savepoint failure cannot poison settlement or release a still-running child. */
export async function retainSessionFailure(
  client: PoolClient,
  diagnostic: SessionFailureDto,
  log: EventLog,
) {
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
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT session_failure')
    await client.query('RELEASE SAVEPOINT session_failure')
    log.write('session_diagnostic_unavailable', {
      correlation_id: diagnostic.correlation_id,
      error,
    })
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
 * Each attempt's failure for its current turn, with its cause, its last status line and the
 * advice for how its session continues now, from the job each view names.
 */
export async function latestSessionFailures(
  client: PoolClient,
  config: ProcessingConfig,
  views: readonly ContinuationView[],
) {
  const summaries = new Map<string, SessionFailureSummaryDto>()
  if (!views.length) {
    return summaries
  }
  const result = await client.query<{ attempt_id: string; diagnostic: SessionFailureDto }>(
    `
    SELECT failure.attempt_id, failure.diagnostic
    FROM agent_session_failure failure
    JOIN agent_session session ON session.attempt_id = failure.attempt_id AND session.turn_count = failure.turn_count
    WHERE failure.attempt_id = ANY($1::uuid[])`,
    [views.map((view) => view.attemptId)],
  )
  const failed = new Set(result.rows.map((row) => row.attempt_id))
  const failedViews = views.filter((view) => failed.has(view.attemptId))
  const continuations = await readContinuations(client, config, failedViews)
  const viewOf = new Map(failedViews.map((view) => [view.attemptId, view]))
  const statuses = await latestStatuses(client, [...failed])
  for (const row of result.rows) {
    validate('SessionFailure', row.diagnostic)
    const { id, category, summary, details_available, timestamp } = row.diagnostic
    const cause = failureCause(row.diagnostic)
    const lastStatus = statuses.get(row.attempt_id)
    const continuation = continuations.get(viewKey(viewOf.get(row.attempt_id)!))
    summaries.set(row.attempt_id, {
      id,
      category,
      summary,
      recovery: recoveryFor(row.diagnostic, continuation),
      details_available,
      failed_at: timestamp,
      ...(cause ? { cause } : {}),
      // The failure summary keeps its original shape, without the line's sequence.
      ...(lastStatus ? { last_status: { text: lastStatus.text, at: lastStatus.at } } : {}),
    })
  }
  return summaries
}

/**
 * Read authority is the retained command's actor and complete target binding. Its advice is the
 * session's continuation as `jobId` sees it, as the history read gives it for that lot: the
 * attempt's own job by default, or a lot of its group; any other job is not found. It reads one
 * snapshot, as the history and the list do.
 */
export async function readSessionFailure(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
  failureId: string,
  jobId?: string,
): Promise<SessionFailureDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await client.query<{ diagnostic: SessionFailureDto; job_id: string }>(
      `
      SELECT failure.diagnostic, attempt.job_id
      FROM agent_session_failure failure
      JOIN processing_attempt attempt ON attempt.id = failure.attempt_id
      JOIN command command ON command.id = attempt.command_id
      WHERE failure.id = $1 AND failure.attempt_id = $2
        AND command.actor_id = $3 AND command.target_id = $4 AND command.target_context_id = $5`,
      [failureId, attemptId, binding.actorId, binding.targetId, binding.targetContextId],
    )
    const row = result.rows[0] ?? fail('session_failure_not_found', 404)
    validate('SessionFailure', row.diagnostic)
    const viewing = jobId ?? row.job_id
    if (viewing !== row.job_id) {
      const lots = (await groupMembers(client, [attemptId])).get(attemptId) ?? []
      if (!lots.some((lot) => lot.jobId === viewing)) {
        fail('session_failure_not_found', 404)
      }
    }
    // Any turn's failure, as the details of an earlier one are read too, gets today's advice.
    const view = { attemptId, jobId: viewing }
    const continuations = await readContinuations(client, binding, [view])
    return {
      ...row.diagnostic,
      recovery: recoveryFor(row.diagnostic, continuations.get(viewKey(view))),
    }
  })
}
