import type { Pool, PoolClient } from 'pg'
import type { InstructionDeliveryDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, inStreamOrder } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { fail } from '#/processing/model.ts'
import { selectIsStageLineage } from './instructions.repository.ts'
import { appendSessionInbox } from './tools/inbox.service.ts'
import { activeMediaGroups } from '#/media/context.service.ts'
import {
  currentInstructions as latestInstructions,
  instructedBatchIds,
  lockLiveBatchesShared,
  lockScopedBatchShared,
} from '#/capture/reads.service.ts'
import {
  insertGroupWithdrawals,
  insertRetiredWithdrawals,
  selectDeliveredInstructionIds,
  selectInstructionDestinations,
  selectMissingInstructions,
  selectPendingInstructionIds,
} from './instructions.repository.ts'

/** Sessions the wake sweep resumes when an unread inbox item arrives. */
const WOKEN = new Set(['waiting_input', 'finished', 'interrupted'])

/**
 * Sends the batch's current instructions to each of its sessions' inboxes, once per saved version.
 * A running session reads them as it works, a queued one when it starts, and a waiting or finished
 * one is woken by the wake sweep to apply them. It runs after the instruction is saved, so a
 * failed delivery never undoes the instruction.
 */
export async function deliverInstructions(
  pool: Pool,
  config: Binding,
  batchId: string,
): Promise<InstructionDeliveryDto> {
  return transaction(pool, async (client) => {
    const batch = (await lockScopedBatchShared(client, config, batchId))[0]
    if (!batch) {
      fail('not_found', 404)
    }
    if (batch.archived) {
      fail('batch_archived', 409)
    }
    const instructions = await currentInstructions(client, batchId)
    const { rows: destinations } = await selectInstructionDestinations(client, batchId)
    const sessions = new Map<string, string>()
    for (const destination of destinations) {
      sessions.set(destination.attempt_id, destination.session_state)
      const lineage = destination.lineage_id
      const saved = await instructionsFor(client, batchId, lineage, instructions)
      const given = await selectDeliveredInstructionIds(
        client,
        lineage,
        saved.map((instruction) => instruction.id),
      )
      const delivered = new Set(given.rows.map((row) => row.id))
      await appendInstructions(
        client,
        config,
        batchId,
        lineage,
        saved.filter((item) => !delivered.has(item.id)),
      )
    }
    if (sessions.size && instructions.length) {
      await appendEvent(client, batch.streamId, 'session_inbox_changed', { batch_id: batchId })
    }
    return {
      sessions: sessions.size,
      woken: [...sessions.values()].filter((state) => WOKEN.has(state)).length,
    }
  })
}

type Binding = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId'>

/** The latest version of each instruction: the whole batch's and each evidence group's. */
/** The batch's latest saved instructions: the whole batch's and each evidence group's. */
export async function currentInstructions(client: PoolClient, batchId: string) {
  return latestInstructions(client, batchId)
}

async function appendInstructions(
  client: PoolClient,
  binding: Binding,
  batchId: string,
  lineageId: string,
  instructions: Awaited<ReturnType<typeof currentInstructions>>,
  attemptId?: string,
) {
  for (const instruction of instructions) {
    await appendSessionInbox(
      client,
      {
        binding,
        batchId,
        lineageId,
        // Relayed as a system notice, so the runner can give it to a session it starts.
        actorId: null,
        idempotencyKey: attemptId
          ? `instruction:${instruction.id}:${attemptId}`
          : `instruction:${instruction.id}`,
        kind: 'instruction',
        payload: {
          instruction_id: instruction.id,
          text: instruction.text,
          group_id: instruction.groupId,
        },
      },
      { publish: false },
    )
  }
}

/**
 * Gives a session the saved instructions in the transaction that creates its job or attempt, so it
 * reads them from its inbox at the start. A restarted or replaced attempt starts a new conversation
 * past the lineage's read cursor, so it gets its own copies, keyed by the attempt.
 */
export async function instructNewSession(
  client: PoolClient,
  binding: Binding,
  batchId: string,
  lineageId: string,
  restartedAttemptId?: string,
) {
  const saved = await instructionsFor(
    client,
    batchId,
    lineageId,
    await currentInstructions(client, batchId),
  )
  // A replacement inherits its job's inbox. Replay previously read instructions for the new
  // conversation, but let an unread copy be delivered in its original position.
  const pending = restartedAttemptId
    ? await selectPendingInstructionIds(client, lineageId)
    : undefined
  const unread = new Set(pending?.rows.map((row) => row.id))
  await appendInstructions(
    client,
    binding,
    batchId,
    lineageId,
    saved.filter((instruction) => !unread.has(instruction.id)),
    restartedAttemptId,
  )
}

/**
 * The instructions a session is given: every current one for an earlier input, and for a `/7`
 * input only the batch's and its live groups', as its brief lists them.
 */
async function instructionsFor(
  client: PoolClient,
  batchId: string,
  lineageId: string,
  instructions: Awaited<ReturnType<typeof currentInstructions>>,
) {
  const stage = await selectIsStageLineage(client, lineageId)
  if (stage.rows[0]?.stage !== true) {
    return instructions
  }
  const live = new Set((await activeMediaGroups(client, batchId)).map((group) => group.id))
  return instructions.filter(
    (instruction) => instruction.groupId === null || live.has(instruction.groupId),
  )
}

/**
 * Withdraws a lineage's unacknowledged instruction items of groups already retired, whenever it
 * queues a `/7` attempt: the new conversation inherits the lineage's inbox, so an item an earlier
 * attempt was given (or an earlier input kept) would reach it otherwise. A given item stays in
 * the history.
 */
export async function withdrawRetiredInstructions(client: PoolClient, lineageId: string) {
  await insertRetiredWithdrawals(client, lineageId)
}

/**
 * Withdraws an ungrouped group's instruction items not yet given to `/7` sessions of the batch, in
 * the ungroup's transaction. Read items stay as they were; earlier inputs keep theirs.
 */
export async function withdrawGroupInstructions(
  client: PoolClient,
  batchId: string,
  groupId: string,
) {
  // A deployment without Processing (media only) has no sessions to withdraw from.
  const access = await client.query<{ processing: boolean }>(
    `SELECT has_table_privilege('public.agent_session_inbox_withdrawal','INSERT')
       AND has_table_privilege('public.agent_session_inbox','SELECT') AS processing`,
  )
  if (access.rows[0]?.processing !== true) {
    return
  }
  await insertGroupWithdrawals(client, batchId, groupId)
}

/** How many missing instruction items one supervisor pass relays at most. */
const MAX_RELAYS_PER_PASS = 200

/**
 * Relays each live session's missing latest instructions, so an instruction saved while delivery
 * failed, such as Capture's autosave going out while the database was briefly unavailable,
 * still reaches the agents. The supervisor runs it every pass, before the wake sweep.
 */
export async function deliverMissingInstructions(pool: Pool, config: Binding) {
  return transaction(pool, async (client) => {
    // Lock the batches first, in id order like Pause all, so the latest instruction read below
    // cannot be overtaken by a save, and the two never wait on each other.
    const candidates = await instructedBatchIds(client, config)
    if (!candidates.rows.length) {
      return 0
    }
    const locked = await lockLiveBatchesShared(
      client,
      candidates.rows.map((row) => row.id),
    )
    const missing = await selectMissingInstructions(
      client,
      locked.rows.map((row) => row.id),
      MAX_RELAYS_PER_PASS,
    )
    const streams = new Map<string, string>()
    for (const row of missing.rows) {
      await appendInstructions(client, config, row.batch_id, row.lineage_id, [
        { id: row.id, groupId: row.group_id, text: row.text },
      ])
      streams.set(row.batch_id, row.stream_id)
    }
    const publications = [...streams].map(([batchId, streamId]) => ({ batchId, streamId }))
    for (const { batchId, streamId } of inStreamOrder(publications)) {
      await appendEvent(client, streamId, 'session_inbox_changed', { batch_id: batchId })
    }
    return missing.rows.length
  })
}
