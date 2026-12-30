import type { PoolClient } from 'pg'

export interface KeptOutputRow {
  proposalId: string
  keptFrom: string
  lotId: string
  patchBytes: Buffer
  patchDigest: Buffer
}

export function insertKeptOutput(client: PoolClient, row: KeptOutputRow) {
  return client.query(
    `INSERT INTO public.processing_proposal_kept(proposal_id,kept_from,lot_id,patch_bytes,patch_digest)
     VALUES($1,$2,$3,$4,$5)`,
    [row.proposalId, row.keptFrom, row.lotId, row.patchBytes, row.patchDigest],
  )
}

/**
 * The newest output of this one's kind and job that holds under the lot's outcome and identity now,
 * when it is this one or a copy of it kept whole, at any remove. A newer one of other content means
 * the session has moved on from this one, so keeping this one again is a change.
 */
export function selectHeldCopy(client: PoolClient, proposalId: string) {
  return client.query<{ id: string; kept_from: string | null }>(
    `WITH RECURSIVE copies AS (
       SELECT $1::uuid AS id, NULL::uuid AS kept_from
       UNION ALL
       SELECT k.proposal_id, k.kept_from FROM copies c
       JOIN public.processing_proposal_kept k ON k.kept_from=c.id AND k.patch_bytes='[]'::bytea),
     newest AS (
       SELECT p.id FROM public.processing_proposal of
       JOIN public.processing_proposal_match opm ON opm.proposal_id=of.id
       JOIN public.processing_match m ON m.lot_id=opm.lot_id
       JOIN public.processing_proposal_match pm ON pm.lot_id=m.lot_id
         AND pm.outcome_revision=m.outcome_revision AND pm.identity_revision=m.identity_revision
       JOIN public.processing_proposal p ON p.id=pm.proposal_id
         AND public.processing_proposal_job(p.id)=public.processing_proposal_job(of.id)
         AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version'
           =convert_from(of.value_bytes,'UTF8')::jsonb->>'schema_version'
       JOIN public.processing_attempt a ON a.id=p.attempt_id
       JOIN public.processing_message msg ON msg.id=p.message_id
       WHERE of.id=$1
         AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
       ORDER BY a.number DESC, msg.sequence DESC, p.id DESC LIMIT 1)
     SELECT c.id, c.kept_from FROM copies c JOIN newest ON newest.id=c.id`,
    [proposalId],
  )
}
