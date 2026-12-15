import { clock } from '#/time/clock.ts'
import { DRAINED_PROFILE, drainFenceSet } from '#/agents/vm-drain.service.ts'
import { workerRunsProfiles } from './worker-profiles.ts'
import { attemptsNotSealedFor, attemptsSealedFor } from '#/processing/reads.service.ts'
import type { DBOSClient } from '@dbos-inc/dbos-sdk'
import type { Pool } from 'pg'
import { validate, type ProcessingCommandV5Dto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { verifyBytes } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'
import { groupNeedsWake } from './lot-delivery.service.ts'
import { sessionCommandQueue, sessionHandlerVersion } from '#/processing/sessions/session-policy.ts'
import {
  queueSessionResume,
  runSessionTurn,
  settleCancelledIdleSessions,
  type SessionRunnerDeps,
} from './session-runner.service.ts'
import {
  selectModeOwedLineages,
  selectPendingGroups,
  selectPendingLineages,
  selectSessionCommand,
  selectWakeCandidates,
} from './session-reads.repository.ts'

export const SESSION_RESUME_WORKFLOW = 'sessionResume'

/**
 * Runs a session command delivered by the scheduler. The retained command row, not the
 * delivered payload, is the authority: queue, handler, account binding and exact bytes.
 */
export async function executeSessionCommand(
  deps: SessionRunnerDeps,
  workflowId: string,
  payload: unknown,
  signal: AbortSignal,
) {
  validate('ProcessingCommandV5', payload)
  const command = payload as ProcessingCommandV5Dto
  const rows = await selectSessionCommand(deps.pool, command.command_id)
  const row = rows[0]
  const config = deps.config
  if (
    !row ||
    row.workflowId !== workflowId ||
    row.queueName !== sessionCommandQueue ||
    row.handlerVersion !== sessionHandlerVersion ||
    row.actorId !== config.actorId ||
    row.targetId !== config.targetId ||
    row.targetContextId !== config.targetContextId ||
    row.attemptId !== command.attempt_id
  ) {
    fail('session_command_binding_invalid', 422)
  }
  verifyBytes(row.payloadBytes, row.payloadDigest)
  if (JSON.stringify(strictJson(row.payloadBytes.toString('utf8'))) !== JSON.stringify(payload)) {
    fail('session_command_binding_invalid', 422)
  }
  return runSessionTurn(deps, command.attempt_id, signal)
}

const LIVE_WORKFLOW = new Set(['PENDING', 'ENQUEUED'])
const WAKE_BUCKET_MS = 60_000

async function liveWorkflow(scheduler: DBOSClient, workflowID: string) {
  const status = await scheduler.getWorkflow(workflowID)
  return status ? LIVE_WORKFLOW.has(status.status) : undefined
}

/**
 * Makes sure every session that has work to do has a live workflow. Sessions waiting, finished
 * or interrupted with inbox items after their cursor are re-queued; queued sessions with no live
 * workflow (a turn that settled to queued, a crash between commit and enqueue, a workflow that
 * ended without claiming) get a fresh one. A duplicate run is harmless: only one claim of a
 * queued session can move it to running.
 */
export async function wakePendingSessions(
  pool: Pool,
  config: ProcessingConfig,
  scheduler: DBOSClient,
  limit = WAKE_SCAN_LIMIT,
) {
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
  const queued = await wakeCandidates(pool, config, limit)
  let woken = 0
  for (const session of queued) {
    // A first turn not yet delivered or still waiting belongs to its command workflow.
    if (session.turnCount === 0n && (await liveWorkflow(scheduler, session.workflowId)) !== false) {
      continue
    }
    // One wake per minute at most: a queued workflow waits at most 30 seconds for a slot, so a
    // live one is always in this bucket or the previous one.
    const bucket = Math.floor(clock.epochMs() / WAKE_BUCKET_MS)

    const id = (at: number) => `resume:${session.attemptId}:${session.turnCount}:${at}`

    if (
      (await liveWorkflow(scheduler, id(bucket))) ||
      (await liveWorkflow(scheduler, id(bucket - 1)))
    ) {
      continue
    }
    if ((await liveWorkflow(scheduler, id(bucket))) === false) {
      continue
    }
    const workflowID = id(bucket)
    try {
      await scheduler.enqueue(
        {
          workflowID,
          workflowName: SESSION_RESUME_WORKFLOW,
          queueName: sessionCommandQueue,
          appVersion: sessionHandlerVersion,
        },
        session.attemptId,
      )
    } catch (error) {
      if ((await liveWorkflow(scheduler, workflowID)) === undefined) {
        throw error
      }
    }
    woken += 1
  }
  return woken
}

/** How many idle lineages with pending inbox items one sweep reads. */
const PENDING_LINEAGE_SCAN = 20

/** How many queued sessions one sweep reads. */
export const WAKE_SCAN_LIMIT = 50

/**
 * The queued sessions a sweep considers waking, in the order slot claims start them. During the
 * drain it reads them in `claimOrder` among work this worker can claim, so no claim it wakes waits
 * on a session past the limit; otherwise oldest first.
 */
// TODO(#753): without the fence this reads oldest first and counts other profiles' work.
export async function wakeCandidates(
  pool: Pool,
  config: ProcessingConfig,
  limit = WAKE_SCAN_LIMIT,
) {
  const drain = config.profileId === DRAINED_PROFILE && (await drainFenceSet(pool, config.actorId))
  const runs = workerRunsProfiles(config.profileId)
  const drainOnly = drain
    ? 'only' in runs
      ? attemptsSealedFor(runs.only)
      : attemptsNotSealedFor(runs.except)
    : undefined
  return selectWakeCandidates(
    pool,
    config.actorId,
    config.targetId,
    config.targetContextId,
    drainOnly,
    drain,
    limit,
  )
}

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
