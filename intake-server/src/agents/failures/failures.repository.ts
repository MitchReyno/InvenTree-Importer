import type { SessionFailureDto } from '@invimport/contracts'
import type { Pool, PoolClient } from 'pg'
import type { LatestSessionRow } from '#/agents/model.ts'

export function insertSessionFailure(
  client: PoolClient,
  diagnosticId: string,
  diagnosticAttemptId: string,
  diagnosticTurn: string,
  bytes: string,
) {
  return client.query(
    `INSERT INTO agent_session_failure(id, attempt_id, turn_count, diagnostic)
      VALUES ($1, $2, $3::bigint, $4::jsonb) ON CONFLICT(attempt_id, turn_count) DO NOTHING`,
    [diagnosticId, diagnosticAttemptId, diagnosticTurn, bytes],
  )
}

export function selectLatestFailures(client: PoolClient, attemptIds: string[]) {
  return client.query<{ attempt_id: string; diagnostic: SessionFailureDto }>(
    `
    SELECT failure.attempt_id, failure.diagnostic
    FROM agent_session_failure failure
    JOIN agent_session session ON session.attempt_id = failure.attempt_id AND session.turn_count = failure.turn_count
    WHERE failure.attempt_id = ANY($1::uuid[])`,
    [attemptIds],
  )
}

export function selectScopedFailure(
  client: PoolClient,
  failureId: string,
  attemptId: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return client.query<{ diagnostic: SessionFailureDto; job_id: string }>(
    `
      SELECT failure.diagnostic, attempt.job_id
      FROM agent_session_failure failure
      JOIN processing_attempt attempt ON attempt.id = failure.attempt_id
      JOIN command command ON command.id = attempt.command_id
      WHERE failure.id = $1 AND failure.attempt_id = $2
        AND command.actor_id = $3 AND command.target_id = $4 AND command.target_context_id = $5`,
    [failureId, attemptId, actorId, targetId, targetContextId],
  )
}

export function selectFailureTurn(client: PoolClient, attemptId: string, turnCount: string) {
  return client.query<{ turn_count: string }>(
    `
      SELECT turn_count::text AS turn_count
      FROM agent_session_failure
      WHERE attempt_id = $1 AND turn_count = $2 AND turn_count >= 1`,
    [attemptId, turnCount],
  )
}

export function selectLatestSignInSessions(
  pool: Pool,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return pool.query<LatestSessionRow>(
    `
    WITH scoped AS (
      SELECT session.attempt_id, session.queued_at, session.turn_count,
        input.manifest_bytes, input.manifest_digest,
        convert_from(input.manifest_bytes, 'UTF8')::jsonb #>> '{agent,provider}' AS provider
      FROM agent_session session
      JOIN processing_attempt attempt ON attempt.id = session.attempt_id
      JOIN processing_input input ON input.id = attempt.input_id
      JOIN command command ON command.id = attempt.command_id
      WHERE command.actor_id = $1 AND command.target_id = $2 AND command.target_context_id = $3
    ),
    ranked AS (
      SELECT scoped.*, rank() OVER (PARTITION BY provider ORDER BY queued_at DESC) AS place
      FROM scoped
      WHERE provider IN ('claude', 'codex')
    )
    SELECT ranked.attempt_id, ranked.provider, ranked.manifest_bytes, ranked.manifest_digest,
      failure.id AS failure_id, failure.diagnostic
    FROM ranked
    LEFT JOIN agent_session_failure failure
      ON failure.attempt_id = ranked.attempt_id AND failure.turn_count = ranked.turn_count
    WHERE ranked.place = 1
    ORDER BY ranked.attempt_id DESC`,
    [actorId, targetId, targetContextId],
  )
}
