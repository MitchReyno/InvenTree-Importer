import type { Pool } from 'pg'
import { validate, type ProcessingCommandV5Dto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { verifyBytes } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'
import { groupNeedsWake } from './lot-delivery.service.ts'
import { sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import { queueSessionResume, settleCancelledIdleSessions } from './session-runner.service.ts'
import {
  selectModeOwedLineages,
  selectPendingGroups,
  selectPendingLineages,
  selectSessionCommand,
} from './session-reads.repository.ts'

/**
 * Checks the retained command behind a session's first turn: its handler version, account binding,
 * exact bytes and attempt. A refusal leaves the session queued.
 */
export async function requireSessionCommand(
  pool: Pool,
  config: ProcessingConfig,
  attemptId: string,
) {
  const rows = await selectSessionCommand(pool, attemptId)
  const row = rows[0]
  if (
    !row ||
    row.handlerVersion !== sessionHandlerVersion ||
    row.actorId !== config.actorId ||
    row.targetId !== config.targetId ||
    row.targetContextId !== config.targetContextId
  ) {
    fail('session_command_binding_invalid', 422)
  }
  verifyBytes(row.payloadBytes, row.payloadDigest)
  const command = strictJson(row.payloadBytes.toString('utf8'))
  validate('ProcessingCommandV5', command)
  if ((command as ProcessingCommandV5Dto).attempt_id !== attemptId) {
    fail('session_command_binding_invalid', 422)
  }
}

/**
 * Queues every idle session that has work to do: one waiting, finished or interrupted with inbox
 * items after its cursor, or owed a turn in a mode it acknowledged. Settles idle sessions whose
 * attempt was cancelled. Queued sessions start from their own rows (`sessionStarts`).
 */
export async function wakePendingSessions(pool: Pool, config: ProcessingConfig) {
  const waiting = await selectPendingLineages(pool, config, PENDING_LINEAGE_SCAN)
  // Idle sessions owed a turn in a mode they acknowledged, whatever their inbox holds.
  const owed = await selectModeOwedLineages(
    pool,
    config.actorId,
    config.targetId,
    config.targetContextId,
  )
  const lineages = new Set([
    ...waiting.flatMap(({ lineageId }) => (lineageId ? [lineageId] : [])),
    ...owed.rows.map((row) => row.lineage_id),
    ...(await pendingGroups(pool, config)),
  ])
  await settleCancelledIdleSessions(pool, config)
  for (const lineageId of [...lineages].sort()) {
    await transaction(pool, (client) => queueSessionResume(client, lineageId))
  }
}

/** How many idle lineages with pending inbox items one sweep reads. */
const PENDING_LINEAGE_SCAN = 20

/**
 * Idle lot-group sessions with something to do: an item on the group's lineage or on a lot it can
 * work on now. A held lot's items don't count, unless its `match` item ends the wait.
 */
async function pendingGroups(pool: Pool, config: ProcessingConfig) {
  const idle = await selectPendingGroups(
    pool,
    config.actorId,
    config.targetId,
    config.targetContextId,
  )
  const lineages: string[] = []
  for (const row of idle.rows) {
    const pending = await transaction(pool, async (client) => {
      const group = await lotGroupOf(client, row.attempt_id)
      return group && (await groupNeedsWake(client, group)) ? group.lineageId : undefined
    })
    if (pending) {
      lineages.push(pending)
      if (lineages.length >= 20) {
        break
      }
    }
  }
  return lineages
}
