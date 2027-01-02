import type { Pool, PoolClient } from 'pg'

/** A round that may have provenance files to send, with its newest request to send them. */
export interface RecordFileRound {
  run_id: string
  preparation_id: string
  round_number: string
  approved_at: Date
  dispatch_sequence: string
  request_id: string | null
  request_state: 'queued' | 'sending' | 'ended' | null
  request_actor: string | null
  stop_requested: boolean | null
}

/** Joined: the deployment's requests a runner took up and has not ended. */
export function selectSendingRequests(
  client: Pool | PoolClient,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
) {
  return client.query<{ id: string; run_id: string }>(
    `SELECT q.id, q.run_id
     FROM executor_record_file_request q
     JOIN manual_run r ON r.id = q.run_id
     JOIN manual_approval a ON a.id = r.approval_id
     JOIN manual_preparation p ON p.id = a.preparation_id
     JOIN manual_prepare_command c ON c.id = p.prepare_command_id
     WHERE q.state = 'sending' AND c.deployment_id = $1 AND c.target_id = $2 AND c.context_id = $3
     ORDER BY q.sequence`,
    [config.deploymentId, config.profile.targetId, config.profile.contextId],
  )
}

/**
 * Joined: the longest approved of the deployment's rounds whose latest dispatch has ended and
 * either has an open request for its files or none that covers that dispatch. `runId` asks of one
 * round alone.
 */
export function selectNextRecordFileRound(
  client: Pool | PoolClient,
  config: { deploymentId: string; profile: { targetId: string; contextId: string } },
  runId: string | null = null,
) {
  return client.query<RecordFileRound>(
    `SELECT r.id AS run_id, p.id AS preparation_id, a.round_number::text AS round_number,
            a.created_at AS approved_at, d.sequence::text AS dispatch_sequence,
            q.id AS request_id, q.state AS request_state, q.actor_id AS request_actor,
            q.stop_requested
     FROM manual_run r
     JOIN manual_approval a ON a.id = r.approval_id
     JOIN manual_preparation p ON p.id = a.preparation_id
     JOIN manual_prepare_command c ON c.id = p.prepare_command_id
     JOIN manual_preparation_record_basis b ON b.preparation_id = p.id
     JOIN LATERAL (
       SELECT sequence, state FROM manual_dispatch WHERE run_id = r.id ORDER BY sequence DESC LIMIT 1
     ) d ON d.state IN ('finished', 'interrupted')
     LEFT JOIN LATERAL (
       SELECT * FROM executor_record_file_request WHERE run_id = r.id ORDER BY sequence DESC LIMIT 1
     ) q ON true
     WHERE c.deployment_id = $1 AND c.target_id = $2 AND c.context_id = $3
       AND ($4::uuid IS NULL OR r.id = $4)
       AND (q.id IS NULL OR q.state <> 'ended' OR q.dispatch_sequence < d.sequence)
     ORDER BY a.created_at, r.id LIMIT 1`,
    [config.deploymentId, config.profile.targetId, config.profile.contextId, runId],
  )
}
