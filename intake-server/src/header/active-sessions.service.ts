import type { PoolClient } from 'pg'
import type { HeaderWorkDto } from '@invimport/contracts'
import { fail } from '#/processing/model.ts'
import { decodeJobInput, isSessionInput } from '#/processing/session-input.ts'
import { latestStatuses } from '#/agents/tools/outbox.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { selectActiveSessions } from './active-sessions.repository.ts'

/** One more than the header lists, so it can say there are more. */
const ACTIVE_SESSION_SCAN = 51

/** Filter active/physically occupied attempts before the history-independent limit. */
export async function activeHeaderSessions(
  client: PoolClient,
  binding: ProcessingConfig,
  batchId?: string,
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
  for (const row of rows.slice(0, 50)) {
    const input = decodeJobInput(row.bytes, row.digest)
    if (input.schema_version !== 'bench-intake-input/4' && !isSessionInput(input)) {
      fail('agent_session_binding_invalid', 503)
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
      occupies_lane: row.laneAttempt === row.attempt.id || row.slotAttempt === row.attempt.id,
      session_state: row.session.sessionState,
      latest_status: statuses.get(row.attempt.id) ?? null,
      current: row.currentAttempt === row.attempt.id,
    })
  }
  return { sessions, truncated: rows.length > 50 }
}
