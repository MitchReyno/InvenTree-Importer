import type { PoolClient } from 'pg'
import { versionRemovedSql } from '#/media/removals.repository.ts'

/** Ready originals Examine has not observed. Callers constrain the batch and lead delivery. */
export const readyUnobservedOriginals = `FROM public.media_version v
  JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
  JOIN public.media_decode_result r ON r.command_id=c.id AND r.state='ready'
  WHERE v.kind='original' AND NOT ${versionRemovedSql('v')}
    AND NOT EXISTS (SELECT 1 FROM public.capture_evidence_observation o WHERE o.evidence_version_id=v.id)`

/** Before a lead exists there can be no delivery to its inbox or opening manifest. */
export async function awaitingFirstExamine(client: PoolClient, batchId: string) {
  const result = await client.query<{ waiting: boolean }>(
    `SELECT EXISTS (SELECT 1 ${readyUnobservedOriginals} AND v.batch_id=$1) AS waiting`,
    [batchId],
  )
  return result.rows[0].waiting
}
