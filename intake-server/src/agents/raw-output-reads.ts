import type { Pool, PoolClient } from 'pg'

import {
  assertRawOutputCapture,
  conforms,
  RAW_OUTPUT_LIST_MAX_TURNS,
  type RawOutputTurnDto,
  type RawOutputTurnListDto,
  type RawOutputTurnSummaryDto,
} from '@invimport/contracts'

import { transaction } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { fail } from '#/processing/model.ts'

import {
  CAPTURE_MAX_BYTES,
  META_MAX_BYTES,
  RAW_OUTPUT_RETENTION_HOURS,
  retainedSince,
  STORED_LABEL_MAX_BYTES,
  storedKind,
} from './raw-output-storage.ts'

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
const STORED_ROW_PARAMETERS = [RAW_OUTPUT_RETENTION_HOURS, STORED_LABEL_MAX_BYTES, META_MAX_BYTES]

/** A stored row's columns other than its text, as the list and the turn read select them. */
interface RecordRow {
  turn: string
  provider: string
  settled_state: string
  /** A `Date`, or a number for PostgreSQL's `infinity`, which the column accepts. */
  captured_at: unknown
  meta: string
}

/**
 * The attempt's turn count, when the caller may read it: the retained command's actor and complete
 * target binding, as `readSessionFailure` checks them. Anything else is not found.
 */
async function scopedTurnCount(client: PoolClient, binding: ProcessingConfig, attemptId: string) {
  const result = await client.query<{ turn_count: string }>(
    `
    SELECT session.turn_count
    FROM agent_session session
    JOIN processing_attempt attempt ON attempt.id = session.attempt_id
    JOIN command command ON command.id = attempt.command_id
    WHERE session.attempt_id = $1
      AND command.actor_id = $2 AND command.target_id = $3 AND command.target_context_id = $4`,
    [attemptId, binding.actorId, binding.targetId, binding.targetContextId],
  )
  const row = result.rows[0] ?? fail('raw_output_not_found', 404)
  return BigInt(row.turn_count)
}

/** The turn its stored columns describe, or unavailable when they don't make a valid record. */
function turnSummary(turn: string, row: RecordRow | undefined): RawOutputTurnSummaryDto {
  const unavailable = { turn, available: false as const }
  // The writer's own provider and state check, so a row it would refuse never reads as available.
  if (!row || !storedKind(row.provider, row.settled_state)) {
    return unavailable
  }
  const capturedAt = row.captured_at
  const validTime = capturedAt instanceof Date && !Number.isNaN(capturedAt.getTime())
  if (!validTime) {
    return unavailable
  }
  let meta: unknown
  try {
    meta = JSON.parse(row.meta)
  } catch {
    return unavailable
  }
  const summary = {
    turn,
    available: true,
    provider: row.provider,
    settled_state: row.settled_state,
    captured_at: capturedAt.toISOString(),
    meta,
  }
  return conforms('RawOutputTurnSummary', summary)
    ? (summary as RawOutputTurnSummaryDto)
    : unavailable
}

/**
 * The attempt's newest turns, each available or not, without their text. The list never selects
 * `capture`, so a malformed text column can't fail it. A record past the retention period reads
 * as unavailable before the sweep deletes it.
 */
export async function readRawOutputList(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
): Promise<RawOutputTurnListDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const turnCount = await scopedTurnCount(client, binding, attemptId)
    const oldestListed = turnCount - BigInt(RAW_OUTPUT_LIST_MAX_TURNS) + 1n
    const firstTurn = oldestListed > 1n ? oldestListed : 1n

    const records = await client.query<RecordRow>(
      `
      SELECT turn_count::text AS turn, provider, settled_state, captured_at, meta
      FROM agent_session_raw_output
      WHERE ${STORED_ROW}
        AND turn_count BETWEEN $5 AND $6`,
      [attemptId, ...STORED_ROW_PARAMETERS, firstTurn.toString(), turnCount.toString()],
    )
    const recordByTurn = new Map(records.rows.map((row) => [row.turn, row]))

    const turns: RawOutputTurnSummaryDto[] = []
    for (let turn = turnCount; turn >= firstTurn; turn -= 1n) {
      const key = turn.toString()
      turns.push(turnSummary(key, recordByTurn.get(key)))
    }

    // Only a diagnostic for the current turn names the failure the dialog opens on.
    const failure = await client.query<{ turn_count: string }>(
      `
      SELECT turn_count::text AS turn_count
      FROM agent_session_failure
      WHERE attempt_id = $1 AND turn_count = $2 AND turn_count >= 1`,
      [attemptId, turnCount.toString()],
    )
    const failureTurn = failure.rows[0]?.turn_count

    return {
      turn_count: turnCount.toString(),
      turns,
      ...(failureTurn ? { failure_turn: failureTurn } : {}),
    }
  })
}

/**
 * One known turn's redacted text. A turn with no record kept in the retention period, or a record
 * that doesn't read as valid, is unavailable; a turn outside `1..turn_count` is not found.
 */
export async function readRawOutputTurn(
  pool: Pool,
  binding: ProcessingConfig,
  attemptId: string,
  turn: bigint,
): Promise<RawOutputTurnDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const turnCount = await scopedTurnCount(client, binding, attemptId)
    const knownTurn = turn >= 1n && turn <= turnCount
    if (!knownTurn) {
      fail('raw_output_not_found', 404)
    }

    const result = await client.query<RecordRow & { capture: string }>(
      `
      SELECT turn_count::text AS turn, provider, settled_state, captured_at, meta, capture
      FROM agent_session_raw_output
      WHERE ${STORED_ROW}
        AND octet_length(capture) <= $5
        AND turn_count = $6`,
      [attemptId, ...STORED_ROW_PARAMETERS, CAPTURE_MAX_BYTES, turn.toString()],
    )
    const row = result.rows[0]
    const unavailable = { turn: turn.toString(), available: false as const }
    const summary = turnSummary(turn.toString(), row)
    if (!row || !summary.available) {
      return unavailable
    }

    let text: unknown
    try {
      text = JSON.parse(row.capture)
    } catch {
      return unavailable
    }
    // Exactly the two streams the writer stores, as text: nothing else is passed on.
    const storedShape =
      typeof text === 'object' &&
      text !== null &&
      !Array.isArray(text) &&
      Object.keys(text).sort().join() === 'stderr,stdout'
    if (!storedShape) {
      return unavailable
    }
    const { stdout, stderr } = text as { stdout: unknown; stderr: unknown }
    const candidate = { ...summary, stdout, stderr }
    if (!conforms('RawOutputTurn', candidate)) {
      return unavailable
    }
    const read = candidate as Extract<RawOutputTurnDto, { available: true }>
    // The writer's own rules, byte limits and no text when withheld, checked on what was stored.
    const { stdout: stdoutTotals, stderr: stderrTotals, ...flags } = read.meta
    try {
      assertRawOutputCapture({
        stdout: { text: read.stdout, ...stdoutTotals },
        stderr: { text: read.stderr, ...stderrTotals },
        ...flags,
      })
    } catch {
      return unavailable
    }
    return read
  })
}
