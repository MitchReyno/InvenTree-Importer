import type { PoolClient } from 'pg'

export function selectProposalForFill(
  client: PoolClient,
  proposalId: string,
  batchId: string,
  lotId: string,
) {
  return client.query<{ value: { schema_version?: string; parameters?: unknown } }>(
    `SELECT convert_from(p.value_bytes,'UTF8')::jsonb AS value
     FROM public.processing_proposal p
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_job j ON j.id=a.job_id
     JOIN public.processing_proposal_match pm ON pm.proposal_id=p.id
     JOIN public.processing_match m ON m.lot_id=pm.lot_id
     WHERE p.id=$1 AND j.batch_id=$2 AND pm.lot_id=$3
       AND m.outcome_revision=pm.outcome_revision
       AND m.identity_revision=pm.identity_revision
       AND public.processing_match_binding(pm.lot_id) IS NOT DISTINCT FROM pm.binding`,
    [proposalId, batchId, lotId],
  )
}
