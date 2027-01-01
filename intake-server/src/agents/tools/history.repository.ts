import type { CategoryCheckDto, ProcessingStateDto, SessionStateDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import {
  INBOX_ORDER_ATTEMPT,
  INBOX_STREAM,
  OUTBOX_STREAM,
  type HistoryJob,
  type StoredHistoryRow,
} from '#/agents/model.ts'
import {
  HAS_SESSION_HISTORY,
  SESSION_PEER_LOTS,
} from '#/processing/sessions/session-attempts.repository.ts'
import { ownItemInSession, sessionSpans } from './session-spans.repository.ts'

export function selectActionRows(
  client: PoolClient,
  jobIds: readonly string[],
  actionOutboxKinds: string[],
  actionInboxKinds: string[],
  limit: number,
) {
  return client.query<StoredHistoryRow & { job_id: string }>(
    `SELECT h.job_id, h.stream, h.attempt_id, h.attempt_number, h.seq::text, h.kind, h.payload,
            h.created_at, h.item_id, h.actor_id, h.idempotency_key
       FROM (
         SELECT a.job_id, ${OUTBOX_STREAM} AS stream, o.session_id AS attempt_id,
                o.session_id AS order_attempt, a.number::text AS attempt_number, o.seq, o.kind,
                o.payload, o.created_at, NULL::uuid AS item_id, NULL::uuid AS actor_id,
                NULL::text AS idempotency_key
           FROM public.agent_session_outbox o
           JOIN public.agent_session s ON s.attempt_id=o.session_id
           JOIN public.processing_attempt a ON a.id=o.session_id
          WHERE a.job_id = ANY($1::uuid[]) AND s.session_lineage_id=a.job_id
            AND o.kind = ANY($2::text[])
         UNION ALL
         SELECT i.session_lineage_id, ${INBOX_STREAM}, NULL, '${INBOX_ORDER_ATTEMPT}'::uuid, NULL,
                i.seq, i.kind, i.payload, i.created_at, i.id, i.actor_id, i.idempotency_key
           FROM public.agent_session_inbox i
          WHERE i.session_lineage_id = ANY($1::uuid[]) AND i.kind = ANY($3::text[])
       ) h
      ORDER BY h.created_at DESC, h.stream DESC, h.job_id DESC, h.order_attempt DESC, h.seq DESC
      LIMIT $4`,
    [[...jobIds], actionOutboxKinds, actionInboxKinds, limit],
  )
}

export function selectDeliveredVersions(
  client: PoolClient,
  principalLineageId: string | null,
  principalBatchId: string,
) {
  return client.query<{
    evidence_id: string
    version_id: string
    digest: string
    media_type: string
  }>(
    `SELECT v.evidence_id,v.id AS version_id,encode(v.blob_digest,'hex') AS digest,v.media_type
     FROM public.agent_session_inbox i
     JOIN public.media_version v ON v.id=(i.payload->>'version_id')::uuid AND v.batch_id=$2
     WHERE i.session_lineage_id=$1 AND i.kind='evidence'
     ORDER BY i.seq`,
    [principalLineageId, principalBatchId],
  )
}

export function selectAttemptProposals(
  client: PoolClient,
  keys: MapIterator<string>,
  attemptIds: Set<string>,
) {
  return client.query<{
    id: string
    message_id: string
    attempt_id: string
    job_id: string
    command_id: string
    input_id: string
    seq: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
    value_bytes: Buffer
    value_digest: Buffer
    category_check: CategoryCheckDto | null
    tag_checks: CategoryCheckDto[] | null
    envelope_bytes: Buffer
    envelope_digest: Buffer
    disposition: string
    kept_from: string | null
    kept_under: string | null
    patch_bytes: Buffer | null
  }>(
    `SELECT p.id, p.message_id, p.attempt_id, member.job_id, a.command_id, i.id AS input_id, o.seq::text,
            i.manifest_bytes, i.manifest_digest, p.value_bytes, p.value_digest, p.category_check, p.tag_checks,
            m.envelope_bytes, m.envelope_digest, m.disposition,
            k.kept_from, pm.identity_revision::text AS kept_under, k.patch_bytes
       FROM public.processing_proposal p
       LEFT JOIN public.processing_proposal_kept k ON k.proposal_id=p.id
       LEFT JOIN public.processing_proposal_match pm ON pm.proposal_id=k.proposal_id
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN public.processing_attempt_lot member ON member.attempt_id=a.id AND member.job_id=public.processing_proposal_job(p.id)
       JOIN public.processing_input i ON i.id=member.input_id
       JOIN public.processing_message m ON m.id=p.message_id
       JOIN public.agent_session_outbox o
         ON o.session_id=p.attempt_id AND o.kind='proposal' AND o.payload->>'proposal_id'=p.id::text
      WHERE member.job_id = ANY($1::uuid[]) AND p.attempt_id = ANY($2::uuid[])
      ORDER BY o.session_id, o.seq`,
    [[...keys], [...attemptIds]],
  )
}

export function selectScopedSessionJob(
  client: PoolClient,
  jobId: string,
  batchId: string,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  return client.query<{
    id: string
    batch_id: string
    stage: HistoryJob['stage']
    subject_id: string | null
    current_attempt_id: string
  }>(
    // The job's current attempt while it is a session; otherwise, as for a lot job waiting
    // unclaimed or one whose current attempt the earlier native runner holds, its latest session.
    `SELECT j.id, j.batch_id, j.stage, j.subject_id,
       COALESCE((SELECT cur.attempt_id FROM public.agent_session cur
                  WHERE cur.attempt_id=j.current_attempt_id AND cur.session_state IS NOT NULL), (
         SELECT m.attempt_id FROM public.processing_attempt_lot m JOIN public.processing_attempt a ON a.id=m.attempt_id
         JOIN public.agent_session s ON s.attempt_id=a.id WHERE m.job_id=j.id AND s.session_state IS NOT NULL
          ORDER BY m.joined_at DESC,a.number DESC,m.attempt_id DESC LIMIT 1)) AS current_attempt_id
       FROM public.processing_job j
       JOIN public.capture_batch b ON b.id=j.batch_id
      WHERE j.id=$1 AND j.batch_id=$2
        AND b.actor_id=$3 AND b.target_id=$4 AND b.target_context_id=$5
        AND ${HAS_SESSION_HISTORY}`,
    [jobId, batchId, actorId, targetId, targetContextId],
  )
}

export function selectHistoryAttempts(client: PoolClient, jobId: string) {
  return client.query<{
    id: string
    number: string
    state: ProcessingStateDto
    profile_id: string
    session_state: SessionStateDto | null
    queued_at: Date
    actual_model: string | null
    sent_effort: string | null
    input_id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
    last_state: ProcessingStateDto | null
    last_state_at: Date | null
    settled_state: ProcessingStateDto | null
    last_activity_at: Date | null
  }>(
    `SELECT a.id, a.number::text,
            a.state, a.profile_id, s.session_state, s.queued_at,
            s.actual_model, s.sent_effort, i.id AS input_id, i.manifest_bytes, i.manifest_digest,
            latest.state AS last_state, latest.created_at AS last_state_at,
            (SELECT t.state FROM public.processing_transition t
              WHERE t.attempt_id=a.id AND t.state<>'superseded'
              ORDER BY t.sequence DESC LIMIT 1) AS settled_state,
            GREATEST(s.finished_at,
              (SELECT max(o.created_at) FROM public.agent_session_outbox o
                WHERE o.session_id=a.id)) AS last_activity_at
       -- Every attempt that held the job: its own, or a lot group's, with the lot's own input.
       FROM public.processing_attempt_lot m
       JOIN public.processing_attempt a ON a.id=m.attempt_id
       JOIN public.agent_session s ON s.attempt_id=a.id
       JOIN public.processing_input i ON i.id=m.input_id
       LEFT JOIN LATERAL (
         SELECT t.state, t.created_at FROM public.processing_transition t
          WHERE t.attempt_id=a.id ORDER BY t.sequence DESC LIMIT 1
       ) latest ON true
      WHERE m.job_id=$1 AND s.session_state IS NOT NULL
      ORDER BY m.joined_at DESC, a.number DESC, a.id DESC`,
    [jobId],
  )
}

export function selectHistoryRows(
  client: PoolClient,
  jobId: string,
  beforeAt: string | null,
  beforeStream: 0 | 1 | null,
  beforeAttemptId: string | null,
  beforeSeq: string | null,
  sessionHistoryPageSize: number,
  attemptId: string | null,
) {
  return client.query<StoredHistoryRow>(
    `WITH spans AS (${sessionSpans(
      // Every lot that shared a session with the job.
      SESSION_PEER_LOTS,
    )})
     SELECT h.stream, h.attempt_id, h.attempt_number, h.seq::text, h.kind, h.payload,
            h.created_at, h.item_id, h.actor_id, h.idempotency_key, h.lineage_id
       FROM (
         SELECT ${OUTBOX_STREAM} AS stream, o.session_id AS attempt_id,
                o.session_id AS order_attempt, NULL::uuid AS lineage_id, a.number::text AS attempt_number, o.seq, o.kind,
                o.payload, o.created_at, NULL::uuid AS item_id, NULL::uuid AS actor_id,
                NULL::text AS idempotency_key
           FROM public.agent_session_outbox o
           JOIN public.processing_attempt a ON a.id=o.session_id
          -- A release is the record behind a photo view's citation, not a step of its own.
          WHERE o.kind<>'photo_release'
            -- One session's whole outbox, every lot's proposals included. Otherwise the job's view
            -- of every session that held it, a lot group's included, with only its own proposals.
            AND (o.session_id=$7::uuid
              OR ($7::uuid IS NULL
                AND EXISTS (SELECT 1 FROM public.processing_attempt_lot m
                             WHERE m.attempt_id=o.session_id AND m.job_id=$1)
                AND (o.kind<>'proposal'
                  OR public.processing_proposal_job((o.payload->>'proposal_id')::uuid)=$1)))
         UNION ALL
         SELECT ${INBOX_STREAM}, NULL, i.session_lineage_id, i.session_lineage_id, NULL, i.seq,
                i.kind, i.payload, i.created_at, i.id, i.actor_id, i.idempotency_key
           FROM public.agent_session_inbox i
          -- One session's: the messages sent to it or moved to it, and each of its lots' own items
          -- naming no session that belong to it. Otherwise the job's own items, and another lot's
          -- while both lots were in one of its sessions.
          WHERE (CASE WHEN $7::uuid IS NOT NULL AND i.expected_attempt_id IS NOT NULL THEN
                   i.expected_attempt_id=$7::uuid OR EXISTS (
                     SELECT 1 FROM public.agent_session_inbox_handover v
                      WHERE v.item_id=i.id AND v.to_attempt_id=$7::uuid)
                 WHEN $7::uuid IS NOT NULL THEN EXISTS (
                   SELECT 1 FROM public.processing_attempt_lot p
                    WHERE p.attempt_id=$7::uuid AND p.job_id=i.session_lineage_id
                      AND ${ownItemInSession('spans', 'p.job_id', '$7::uuid', 'i.created_at')})
                 ELSE i.session_lineage_id=$1 OR i.id IN (
                   SELECT peer_item.id
                     FROM spans mine
                     JOIN spans peer ON peer.attempt_id=mine.attempt_id AND peer.job_id<>mine.job_id
                     JOIN public.agent_session_inbox peer_item ON peer_item.session_lineage_id=peer.job_id
                    WHERE mine.job_id=$1
                      AND peer_item.created_at >= GREATEST(mine.joined_at, peer.joined_at)
                      AND peer_item.created_at < LEAST(mine.until, peer.until))
                 END)
            -- A withdrawn item not given to any attempt was never part of the conversation.
            AND (NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
              OR EXISTS (SELECT 1 FROM public.agent_session_inbox_release r WHERE r.item_id=i.id))
       ) h
      WHERE $2::timestamptz IS NULL
         OR (h.created_at, h.stream, h.order_attempt, h.seq)
            < ($2::timestamptz, $3::integer, $4::uuid, $5::bigint)
      ORDER BY h.created_at DESC, h.stream DESC, h.order_attempt DESC, h.seq DESC
      LIMIT $6`,
    [jobId, beforeAt, beforeStream, beforeAttemptId, beforeSeq, sessionHistoryPageSize, attemptId],
  )
}

export function selectSessionBrief(client: PoolClient, attemptId: string, jobId: string) {
  return client.query<{
    input_id: string
    queued_at: Date
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT i.id AS input_id, s.queued_at, i.manifest_bytes, i.manifest_digest
         FROM public.processing_attempt_lot m
         JOIN public.agent_session s ON s.attempt_id=m.attempt_id
         JOIN public.processing_input i ON i.id=m.input_id
        WHERE m.attempt_id=$1 AND m.job_id=$2`,
    [attemptId, jobId],
  )
}

/**
 * Every lot of one session with the input it opened from, and how the session that held the lot
 * before ended: `previous_id` is null when this is the lot's first.
 */
export function selectSessionOpenings(client: PoolClient, attemptId: string) {
  return client.query<{
    job_id: string
    lot_id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
    previous_id: string | null
    previous_state: ProcessingStateDto | null
  }>(
    `SELECT m.job_id, j.subject_id AS lot_id, i.manifest_bytes, i.manifest_digest,
            prior.attempt_id AS previous_id,
            (SELECT t.state FROM public.processing_transition t
              WHERE t.attempt_id=prior.attempt_id AND t.state<>'superseded'
              ORDER BY t.sequence DESC LIMIT 1) AS previous_state
       FROM public.processing_attempt_lot m
       JOIN public.processing_attempt a ON a.id=m.attempt_id
       JOIN public.processing_job j ON j.id=m.job_id
       JOIN public.processing_input i ON i.id=m.input_id
       -- The order of the lot's own history (selectHistoryAttempts).
       LEFT JOIN LATERAL (
         SELECT p.attempt_id FROM public.processing_attempt_lot p
           JOIN public.processing_attempt pa ON pa.id=p.attempt_id
           JOIN public.agent_session ps ON ps.attempt_id=p.attempt_id
          WHERE p.job_id=m.job_id AND ps.session_state IS NOT NULL
            AND (p.joined_at, pa.number, pa.id) < (m.joined_at, a.number, a.id)
          ORDER BY p.joined_at DESC, pa.number DESC, pa.id DESC LIMIT 1
       ) prior ON true
      WHERE m.attempt_id=$1`,
    [attemptId],
  )
}

/** Serialises the recorded brief views of one attempt. */
export function lockBriefView(client: PoolClient, attemptId: string) {
  return client.query(
    "SELECT pg_advisory_xact_lock(hashtext('processing_brief_view'), hashtext($1))",
    [attemptId],
  )
}
