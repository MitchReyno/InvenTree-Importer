import { clock } from '#/time/clock.ts'
import type { Pool, PoolClient } from 'pg'
import { MAX_HEADER_PAUSED_BATCHES, validate, type HeaderWorkDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import type { FieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { processingActivity } from '#/processing/read.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { requireHeaderContext } from './binding.service.ts'
import { activeHeaderSessions } from './active-sessions.service.ts'
import { processingHeaderWork } from './processing.service.ts'
import { importHeaderWork } from './imports.service.ts'
import { pausedBatches } from '#/agents/pause.service.ts'
import { batchInputVersion } from '#/processing/stage-policy.service.ts'

export type HeaderReadConfig = ProcessingConfig & ManualConfig

/** Of the batches the header lists, those whose input version is `/7`, so they go through Match. */
async function matchBatches(client: PoolClient, config: HeaderReadConfig, ids: readonly string[]) {
  const listed = [...new Set(ids)].sort()
  const match: string[] = []
  for (const id of listed) {
    if ((await batchInputVersion(client, config, id)) === 'bench-intake-input/7') {
      match.push(id)
    }
  }
  return match
}

export async function headerWork(
  pool: Pool,
  config: HeaderReadConfig,
  batchId?: string,
  fieldQuestions?: FieldQuestionMemory,
): Promise<HeaderWorkDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await requireHeaderContext(client, config)
    await prepareMediaTransaction(client)
    const activity = await processingActivity(client, config)
    const sessions = await activeHeaderSessions(client, config, batchId)
    const paused = await pausedBatches(client, config, MAX_HEADER_PAUSED_BATCHES, batchId)
    const processing = await processingHeaderWork(
      client,
      config,
      activity,
      batchId,
      paused.batches.map((entry) => entry.batch_id),
      fieldQuestions,
    )
    const imports = await importHeaderWork(client, config, batchId)
    const work = [...processing.work, ...imports.work]
    work.sort(
      (left, right) =>
        Number(right.batch_id === batchId) - Number(left.batch_id === batchId) ||
        left.batch_id.localeCompare(right.batch_id) ||
        left.kind.localeCompare(right.kind) ||
        left.id.localeCompare(right.id),
    )
    // The response's own bounded lists: their batches stay within `match_batches`' limit.
    const listed = work.slice(0, 100)
    const result: HeaderWorkDto = {
      actor_id: config.actorId,
      target_id: config.targetId,
      target_context_id: config.targetContextId,
      observed_at: clock.wallNow().toISOString(),
      work: listed,
      active_sessions: sessions.sessions,
      batch_steps: processing.batchSteps,
      paused_batches: paused.batches,
      paused_truncated: paused.truncated,
      match_batches: await matchBatches(client, config, [
        ...listed.map((item) => item.batch_id),
        ...sessions.sessions.map((session) => session.batch_id),
        ...paused.batches.map((entry) => entry.batch_id),
        ...processing.batchSteps.map((entry) => entry.batch_id),
      ]),
      ...(processing.waitingTruncated ? { waiting_truncated: true as const } : {}),
      work_truncated: activity.truncated || imports.truncated || work.length > 100,
      sessions_truncated: sessions.truncated,
    }
    validate('HeaderWork', result)
    return result
  })
}
