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
 * The newest of an output and its copies kept whole, at any remove, that holds under the lot's
 * outcome and identity now.
 */
export function selectHeldCopy(client: PoolClient, proposalId: string) {
  return client.query<{ id: string; kept_from: string | null }>(
    `WITH RECURSIVE copies AS (
       SELECT $1::uuid AS id, NULL::uuid AS kept_from
       UNION ALL
       SELECT k.proposal_id, k.kept_from FROM copies c
       JOIN public.processing_proposal_kept k ON k.kept_from=c.id AND k.patch_bytes='[]'::bytea)
     SELECT c.id, c.kept_from FROM copies c
     JOIN public.processing_proposal p ON p.id=c.id
     JOIN public.processing_attempt a ON a.id=p.attempt_id
     JOIN public.processing_message msg ON msg.id=p.message_id
     JOIN public.processing_proposal_match pm ON pm.proposal_id=c.id
     JOIN public.processing_match m ON m.lot_id=pm.lot_id
       AND m.outcome_revision=pm.outcome_revision AND m.identity_revision=pm.identity_revision
     WHERE NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=c.id)
     ORDER BY a.number DESC, msg.sequence DESC, c.id DESC LIMIT 1`,
    [proposalId],
  )
}
