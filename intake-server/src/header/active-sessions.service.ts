import type { PoolClient } from 'pg'
import { validate, type HeaderWorkDto } from '@invimport/contracts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { selectActiveSessions } from './active-sessions.repository.ts'

/** One more than the header lists, so it can say there are more. */
const ACTIVE_SESSION_SCAN = 51

/** Filter active/physically occupied attempts before the history-independent limit. */
export async function activeHeaderSessions(
  client: PoolClient,
  binding: ProcessingConfig,
  batchId?: string,
  unreadable: UnreadableBatches = unreadableBatches(),
) {
  const rows = await selectActiveSessions(
    client,
    binding.actorId,
    binding.targetId,
    binding.targetContextId,
    batchId ?? null,
    ACTIVE_SESSION_SCAN,
  )
  const statuses = await latestStatuses(
    client,
    rows.slice(0, 50).map((row) => row.attempt.id),
  )
  const sessions: HeaderWorkDto['active_sessions'] = []
  let truncated = rows.length > 50
  for (const row of rows.slice(0, 50)) {
    const status = statuses.get(row.attempt.id) ?? null
    const input = await unreadable.readable(
      row.attempt.batchId,
      `session ${row.attempt.id}`,
      () => {
        if (status) {
          validate('SessionLatestStatus', status)
        }
        return decodeSessionInput(row.bytes, row.digest)
      },
    )
    if (!input) {
      truncated = true
      continue
    }
    sessions.push({
      attempt_id: row.attempt.id,
      batch_id: row.attempt.batchId,
      job_id: row.attempt.jobId,
      stage: row.stage,
      state: row.attempt.state,
      selection: input.agent,
      actual_model: row.session.actualModel,
      progress: row.session.progress,
      occupies_lane: row.slotAttempt !== null,
      session_state: row.session.sessionState,
      latest_status: status,
      current: row.currentAttempt === row.attempt.id,
    })
  }
  return { sessions, truncated }
}
