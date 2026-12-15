import type { PoolClient } from 'pg'

import type { MatchStage } from '#/processing/match-outcome.ts'

export function lockStageJob(
  client: PoolClient,
  batchId: string,
  lotId: string,
  stage: MatchStage,
) {
  return client.query<{
    grouped: boolean
    job_id: string
    attempt_id: string | null
    job_state: string
    attempt_state: string
    manifest_bytes: Buffer | null
    manifest_digest: Buffer | null
    turn_count: string | null
  }>(
    // A lot that left its group has no live work there: an attempt holds it only while its
    // membership is active, so a lot that left is queued afresh rather than sent a mode.
    `SELECT j.id AS job_id, w.job_state, w.attempt_id, w.group_lineage_id IS NOT NULL AS grouped,
       CASE WHEN w.membership_state='active' THEN w.attempt_state ELSE 'superseded' END AS attempt_state,
       i.manifest_bytes, i.manifest_digest,
       s.turn_count::text AS turn_count
     FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     LEFT JOIN public.processing_input i ON i.id=w.input_id
     LEFT JOIN public.agent_session s ON s.attempt_id=w.attempt_id
     WHERE j.batch_id=$1 AND j.subject_id=$2 AND j.stage=$3
     FOR UPDATE OF j`,
    [batchId, lotId, stage],
  )
}

export function selectOutcomeSessions(
  client: PoolClient,
  batchId: string,
  lotId: string,
  skipped: readonly string[],
  outcomeRevision: string,
) {
  return client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     JOIN public.processing_input i ON i.id=w.input_id
     WHERE j.batch_id=$1 AND j.subject_id=$2 AND j.stage IN ('research','images')
       AND (w.group_lineage_id IS NULL OR w.membership_state='active')
       AND NOT (j.stage = ANY($3::text[]))
       AND (convert_from(i.manifest_bytes,'UTF8')::jsonb #>> '{match,outcome,revision}')
           IS DISTINCT FROM $4
       AND NOT EXISTS (
         SELECT 1 FROM public.agent_session_inbox x
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(x.payload->'changes')='array' THEN x.payload->'changes' ELSE '[]'::jsonb END
         ) AS c(change)
         WHERE x.session_lineage_id=j.id AND x.kind='revision'
           AND c.change->>'kind'='match' AND c.change ? 'mode'
           AND c.change->>'lot_id'=$2::text AND c.change->>'to'=$4)
     ORDER BY j.id`,
    [batchId, lotId, [...skipped], outcomeRevision],
  )
}

export function selectResearchOwnedLots(client: PoolClient, batchId: string) {
  return client.query<{ lot_id: string }>(
    `SELECT DISTINCT j.subject_id AS lot_id FROM public.processing_job j
     WHERE j.batch_id=$1 AND j.stage='research' AND j.subject_id IS NOT NULL
       AND (EXISTS (SELECT 1 FROM public.processing_attempt_lot m WHERE m.job_id=j.id)
         OR EXISTS (SELECT 1 FROM public.processing_attempt a
                    WHERE a.job_id=j.id AND a.state NOT IN ('queued','waiting_for_capacity')))
     UNION
     SELECT DISTINCT o.lot_id FROM public.processing_match_outcome o
     JOIN public.processing_match m ON m.lot_id=o.lot_id
     WHERE m.batch_id=$1 AND convert_from(o.outcome_bytes,'UTF8')::jsonb #>> '{basis,kind}' = 'identify'`,
    [batchId],
  )
}
