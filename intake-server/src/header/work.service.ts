import { clock } from '#/time/clock.ts'
import type { Pool } from 'pg'
import { MAX_HEADER_PAUSED_BATCHES, validate, type HeaderWorkDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import type { FieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { processingActivity } from '#/processing/read.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { requireHeaderContext } from './binding.service.ts'
import { activeHeaderSessions } from './active-sessions.service.ts'
import { processingHeaderWork } from './processing.service.ts'
import { importHeaderWork } from './imports.service.ts'
import { pausedBatches } from '#/agents/pause.service.ts'

export type HeaderReadConfig = ProcessingConfig & ManualConfig

export async function headerWork(
  pool: Pool,
  config: HeaderReadConfig,
  batchId?: string,
  fieldQuestions?: FieldQuestionMemory,
  unreadable: UnreadableBatches = unreadableBatches(),
): Promise<HeaderWorkDto> {
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await requireHeaderContext(client, config)
    await prepareMediaTransaction(client)
    const activity = await processingActivity(client, config, unreadable)
    const sessions = await activeHeaderSessions(client, config, batchId, unreadable)
    const paused = await pausedBatches(client, config, MAX_HEADER_PAUSED_BATCHES, batchId)
    const processing = await processingHeaderWork(
      client,
      config,
      activity,
      batchId,
      paused.batches.map((entry) => entry.batch_id),
      fieldQuestions,
      unreadable,
    )
    const imports = await importHeaderWork(client, config, batchId, unreadable)
    const work = [...processing.work, ...imports.work]
    work.sort(
      (left, right) =>
        Number(right.batch_id === batchId) - Number(left.batch_id === batchId) ||
        left.batch_id.localeCompare(right.batch_id) ||
        left.kind.localeCompare(right.kind) ||
        left.id.localeCompare(right.id),
    )
    const result: HeaderWorkDto = {
      actor_id: config.actorId,
      target_id: config.targetId,
      target_context_id: config.targetContextId,
      observed_at: clock.wallNow().toISOString(),
      work: work.slice(0, 100),
      active_sessions: sessions.sessions,
      batch_steps: processing.batchSteps,
      paused_batches: paused.batches,
      paused_truncated: paused.truncated,
      ...(processing.waitingTruncated ? { waiting_truncated: true as const } : {}),
      work_truncated:
        activity.truncated || processing.unread || imports.truncated || work.length > 100,
      sessions_truncated: sessions.truncated,
    }
    validate('HeaderWork', result)
    return result
  })
}
