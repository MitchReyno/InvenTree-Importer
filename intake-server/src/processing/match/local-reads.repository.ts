import type { PoolClient } from 'pg'

/** Every run approved to add the lot's original contribution to the target, whatever became of it. */
export function selectContributionApprovals(
  client: PoolClient,
  lotId: string,
  configActorId: string,
  configTargetContextId: string,
  configTargetId: string,
) {
  return client.query<{
    run_id: string
    operation_key: string
    batch_id: string
    contribution_key: string
    readable: boolean
  }>(
    `SELECT o.run_id, o.operation_key, p.batch_id, o.contribution_key,
       (a.actor_id=$2 AND a.context_id=$3) AS readable
     FROM public.capture_lot l
     JOIN public.executor_operation o
       ON o.contribution_key=l.contribution_key AND o.target_id=$4
     JOIN public.executor_run r ON r.id=o.run_id
     JOIN public.executor_approval a ON a.id=r.approval_id
     JOIN public.manual_preparation p ON p.id=a.preparation_id
     WHERE l.id=$1
     ORDER BY o.run_id`,
    [lotId, configActorId, configTargetContextId, configTargetId],
  )
}

/** `claimed` when a run was approved to add the lot, whatever became of it. */
export function selectCompetingLots(
  client: PoolClient,
  batchId: string,
  configActorId: string,
  configTargetId: string,
  configTargetContextId: string,
  competingLotScan: number,
) {
  return client.query<{
    batch_id: string
    title: string
    lot_id: string
    label: string
    request_bytes: Buffer
    contribution_key: string
    claimed: boolean
  }>(
    `SELECT b.id AS batch_id, b.title, l.id AS lot_id, s.label, q.request_bytes, l.contribution_key,
       EXISTS (SELECT 1 FROM public.executor_operation o
               WHERE o.contribution_key=l.contribution_key AND o.target_id=b.target_id) AS claimed
     FROM public.processing_match m
     JOIN public.processing_match_search q
       ON q.lot_id=m.lot_id AND q.generation=m.search_generation
     JOIN public.capture_lot l ON l.id=m.lot_id
     JOIN public.capture_subject s ON s.id=l.id
     JOIN public.capture_batch b ON b.id=l.batch_id
     WHERE b.id<>$1 AND b.actor_id=$2 AND b.target_id=$3 AND b.target_context_id=$4
       AND NOT b.archived AND l.excluded_reason IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.capture_lot_retirement r WHERE r.lot_id=l.id)
       -- An Examine identity since made stale no longer says what the other lot is.
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale st
                       WHERE st.proposal_id::text=convert_from(m.identity_bytes,'UTF8')::jsonb->>'proposal_id')
     ORDER BY l.id
     LIMIT $5`,
    [batchId, configActorId, configTargetId, configTargetContextId, competingLotScan],
  )
}
