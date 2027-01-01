import type { Pool, PoolClient } from 'pg'
import type { AgentPauseAllDto, AgentPauseDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, inStreamOrder } from '#/db/authority.ts'
import { fail } from '#/processing/model.ts'
import { lockLiveBatchesForUpdate, lockScopedBatchForUpdate } from '#/capture/reads.service.ts'
import {
  deleteBatchPauses,
  insertBatchPauses,
  selectPausedAmong,
  selectPausedBatches,
  selectPausedBatchIds,
} from './pauses.repository.ts'
import type { Scope } from './model.ts'

/** At most this many batches change in one Pause all or Resume all. */
export const MAX_PAUSE_BATCHES = 1000

/**
 * Pauses or resumes batches already locked exclusively. The lock orders this against a session
 * claiming its slot, which holds the batch row shared, so no session starts after a pause commits.
 */
async function apply(
  client: PoolClient,
  config: Scope,
  batches: { id: string; streamId: string }[],
  paused: boolean,
) {
  if (!batches.length) {
    return
  }
  const ids = batches.map((batch) => batch.id)
  if (paused) {
    await insertBatchPauses(client, ids, config.actorId)
  } else {
    await deleteBatchPauses(client, ids)
  }
  for (const batch of inStreamOrder(batches)) {
    await appendEvent(client, batch.streamId, 'processing_changed', { batch_id: batch.id })
  }
}

/** Pauses or resumes one batch's agent sessions; doing it twice is the same as once. */
export async function setBatchPause(
  pool: Pool,
  config: Scope,
  batchId: string,
  paused: boolean,
): Promise<AgentPauseDto> {
  return transaction(pool, async (client) => {
    const rows = await lockScopedBatchForUpdate(client, config, batchId)
    if (!rows.length) {
      fail('not_found', 404)
    }
    await apply(client, config, rows, paused)
    return { batch_id: batchId, paused }
  })
}

/** Pauses or resumes every live batch of the account at once. */
export async function setAllPause(
  pool: Pool,
  config: Scope,
  paused: boolean,
  limit = MAX_PAUSE_BATCHES,
): Promise<AgentPauseAllDto> {
  return transaction(pool, async (client) => {
    const rows = await lockLiveBatchesForUpdate(client, config, limit + 1)
    // Pausing only some of them would report a pause that missed running batches.
    if (rows.length > limit) {
      fail('pause_scope_too_large', 409)
    }
    await apply(client, config, rows, paused)
    return { paused, batch_ids: rows.map((row) => row.id) }
  })
}

/**
 * The account's paused live batches, up to the limit, and whether more are paused; an archived
 * batch runs nothing either way.
 */
export async function pausedBatchIds(client: PoolClient, config: Scope) {
  const rows = await selectPausedBatchIds(client, config, MAX_PAUSE_BATCHES + 1)
  return {
    ids: rows.slice(0, MAX_PAUSE_BATCHES).map((row) => row.id),
    truncated: rows.length > MAX_PAUSE_BATCHES,
  }
}

/** Which of these batches are paused, read for each so no list limit can hide one. */
export async function pausedAmong(client: PoolClient, batchIds: readonly string[]) {
  if (!batchIds.length) {
    return new Set<string>()
  }
  const rows = await selectPausedAmong(client, batchIds)
  return new Set(rows.map((row) => row.id))
}

/**
 * The account's paused live batches with their titles, the open batch first, up to `limit`, and
 * whether more are paused. A paused batch is listed whether or not it has any jobs.
 */
export async function pausedBatches(
  client: PoolClient,
  config: Scope,
  limit: number,
  openBatchId?: string,
) {
  const rows = await selectPausedBatches(client, config, openBatchId ?? null, limit + 1)
  return { batches: rows.slice(0, limit), truncated: rows.length > limit }
}
