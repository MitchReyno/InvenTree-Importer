import type { SessionStateDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import type { RecordRow, Statements } from '#/agents/model.ts'
import type { RawOutputProvider } from './raw-output.ts'

/**
 * SQL for the oldest `captured_at` still retained as of `clock`, given the period in hours as
 * `hours`; the sweep and the reads both use it, so they agree on one elapsed-time cutoff.
 */
export function retainedSince(clock: string, hours: string) {
  return `${clock} - make_interval(hours => ${hours})`
}

/**
 * The conditions a row must meet to be selected at all, from `$1` (the attempt) on: captured
 * within the retention period, as elapsed time, and not in the future, with every selected column
 * within the writer's own size limits, so a row the writer would never store is never sent to the
 * API. A row left out reads as unavailable. The turn read adds the same bound for `capture`.
 */
const STORED_ROW = `
  attempt_id = $1
  AND captured_at >= ${retainedSince('now()', '$2')}
  AND captured_at <= now()
  AND octet_length(provider) <= $3
  AND octet_length(settled_state) <= $3
  AND octet_length(meta) <= $4`

export function selectRawOutputList(
  client: PoolClient,
  attemptId: string,
  storedRowParameters: number[],
  firstTurn: string,
  lastTurn: string,
) {
  return client.query<RecordRow>(
    `
      SELECT turn_count::text AS turn, provider, settled_state, captured_at, meta
      FROM agent_session_raw_output
      WHERE ${STORED_ROW}
        AND turn_count BETWEEN $5 AND $6`,
    [attemptId, ...storedRowParameters, firstTurn, lastTurn],
  )
}

export function selectRawOutputTurn(
  client: PoolClient,
  attemptId: string,
  storedRowParameters: number[],
  captureMaxBytes: number,
  turn: string,
) {
  return client.query<RecordRow & { capture: string }>(
    `
      SELECT turn_count::text AS turn, provider, settled_state, captured_at, meta, capture
      FROM agent_session_raw_output
      WHERE ${STORED_ROW}
        AND octet_length(capture) <= $5
        AND turn_count = $6`,
    [attemptId, ...storedRowParameters, captureMaxBytes, turn],
  )
}

// TODO(#685): concurrent stores from several workers can each pass the cap check.
export function insertRawOutput(
  client: Statements,
  key: string[],
  provider: RawOutputProvider,
  settledState: SessionStateDto,
  meta: string,
  capture: string,
  rowCap: number,
) {
  return client.query(
    `INSERT INTO agent_session_raw_output
           (attempt_id, turn_count, provider, settled_state, meta, capture)
         SELECT $1, $2, $3, $4, $5, $6
          WHERE EXISTS (SELECT 1 FROM agent_session WHERE attempt_id = $1 AND turn_count >= $2)
            AND (SELECT count(*) FROM agent_session_raw_output) < $7
         ON CONFLICT DO NOTHING
         RETURNING turn_count`,
    [...key, provider, settledState, meta, capture, rowCap],
  )
}

export function selectRawOutputRefusal(client: Statements, key: string[]) {
  return client.query<{ duplicate: boolean; reached: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM agent_session_raw_output
                         WHERE attempt_id = $1 AND turn_count = $2) AS duplicate,
                EXISTS (SELECT 1 FROM agent_session
                         WHERE attempt_id = $1 AND turn_count >= $2) AS reached`,
    key,
  )
}

export function deleteExpiredRawOutput(
  client: Statements,
  rawOutputRetentionHours: number,
  batchSize: number,
) {
  return client.query(
    `DELETE FROM agent_session_raw_output
            WHERE (attempt_id, turn_count) IN (
              SELECT attempt_id, turn_count FROM agent_session_raw_output
               WHERE captured_at < ${retainedSince('now()', '$1')}
               ORDER BY captured_at
               LIMIT $2)`,
    [rawOutputRetentionHours, batchSize],
  )
}
