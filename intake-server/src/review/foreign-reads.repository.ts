import type { PoolClient } from 'pg'

// Carry-overs: other owners' single-owner reads, which wait here for those owners' PRs.

/** The lot's current proposals under its outcome and identity, newest attempt first. */
export function selectLotProposals(
  client: PoolClient,
  lotId: string,
  facts: { outcome_revision: string; identity_revision: string },
) {
  return client.query<{ value_bytes: Buffer; value_digest: Buffer }>(
    `SELECT p.value_bytes, p.value_digest FROM public.processing_proposal p
     JOIN public.processing_proposal_match pm ON pm.proposal_id = p.id
     JOIN public.processing_message m ON m.id = p.message_id
     LEFT JOIN public.processing_attempt a ON a.id = p.attempt_id
     WHERE pm.lot_id = $1 AND pm.outcome_revision = $2 AND pm.identity_revision = $3
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id = p.id)
     ORDER BY a.number DESC NULLS LAST, m.sequence DESC, p.id DESC`,
    [lotId, facts.outcome_revision, facts.identity_revision],
  )
}
