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
 * The outputs a lot job's sessions published for the lot, from the parameters numbered. `published`
 * rises with each: sessions run in the order the lot joined them. An attempt's number, given on its
 * group's anchor job, can't order them, nor can a sequence, which starts again in each.
 */
export const lotOutputsSql = (job: string, lot: string) =>
  `SELECT p.id, convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' AS kind,
     COALESCE(st.reason,'source_superseded') AS reason,
     pm.outcome_revision=m.outcome_revision AND pm.identity_revision=m.identity_revision
       AND st.proposal_id IS NULL AS holds,
     row_number() OVER (ORDER BY member.joined_at NULLS FIRST, a.number, a.id, msg.sequence, p.id)
       AS published
   FROM public.processing_proposal_match pm
   JOIN public.processing_match m ON m.lot_id=pm.lot_id
   JOIN public.processing_proposal p ON p.id=pm.proposal_id
   JOIN public.processing_attempt a ON a.id=p.attempt_id
   JOIN public.processing_message msg ON msg.id=p.message_id
   LEFT JOIN public.processing_attempt_lot member ON member.attempt_id=a.id AND member.job_id=${job}::uuid
   LEFT JOIN public.processing_proposal_stale st ON st.proposal_id=p.id
   WHERE pm.lot_id=${lot} AND public.processing_proposal_job(p.id)=${job}::uuid`

/**
 * The newest output of this one's kind that holds under the lot's outcome and identity now, when
 * it is this one or a copy of it kept whole, at any remove. A newer one of other content means the
 * session has moved on from this one, so keeping this one again is a change.
 */
export function selectHeldCopy(
  client: PoolClient,
  { proposalId, jobId, lotId }: { proposalId: string; jobId: string; lotId: string },
) {
  return client.query<{ id: string; kept_from: string | null }>(
    `WITH RECURSIVE copies AS (
       SELECT $1::uuid AS id, NULL::uuid AS kept_from
       UNION ALL
       SELECT k.proposal_id, k.kept_from FROM copies c
       JOIN public.processing_proposal_kept k ON k.kept_from=c.id AND k.patch_bytes='[]'::bytea),
     outputs AS (${lotOutputsSql('$2', '$3')}),
     newest AS (
       SELECT o.id FROM outputs o JOIN outputs kept ON kept.id=$1 AND kept.kind=o.kind
       WHERE o.holds ORDER BY o.published DESC LIMIT 1)
     SELECT c.id, c.kept_from FROM copies c JOIN newest ON newest.id=c.id`,
    [proposalId, jobId, lotId],
  )
}
