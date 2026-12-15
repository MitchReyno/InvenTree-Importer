import type { PoolClient } from 'pg'
import { replacedNoteSql } from '#/processing/inputs.repository.ts'
import { versionRemovedSql } from '#/media/removal/removals.repository.ts'

export function selectRemovedSources(
  client: PoolClient,
  batchId: string,
  versions: string[],
  observations: string[],
  notes: string[],
) {
  return client.query(
    `SELECT 1 FROM public.media_version v
     WHERE v.batch_id=$1 AND ${versionRemovedSql('v')}
       AND (v.id::text = ANY($2::text[])
         OR EXISTS (SELECT 1 FROM public.capture_evidence_observation o
                    WHERE o.evidence_version_id=v.id AND o.id::text = ANY($3::text[]))
         OR EXISTS (SELECT 1 FROM public.media_evidence_note n
                    WHERE n.evidence_id=v.evidence_id AND n.batch_id=v.batch_id
                      AND n.id::text = ANY($4::text[])))
     LIMIT 1`,
    [batchId, versions, observations, notes],
  )
}

export function selectLotEvidenceIds(client: PoolClient, batchId: string, lotId: string) {
  return client.query<{ evidence_id: string }>(
    `SELECT l.evidence_id FROM (
         SELECT DISTINCT ON (evidence_id) evidence_id, linked
           FROM public.media_subject_link
          WHERE batch_id=$1 AND subject_id=$2
          ORDER BY evidence_id, revision DESC
       ) l
      WHERE l.linked
     UNION
     SELECT v.evidence_id
       FROM public.capture_lot_evidence_observation lo
       JOIN public.capture_evidence_observation o ON o.id=lo.evidence_observation_id
       JOIN public.media_version v ON v.id=o.evidence_version_id
      WHERE lo.batch_id=$1 AND lo.lot_id=$2 AND lo.status='active' AND o.status='active'`,
    [batchId, lotId],
  )
}

export function selectRemovedObservations(client: PoolClient, read: string[]) {
  return client.query<{ id: string; evidence_id: string }>(
    `SELECT o.id, v.evidence_id FROM public.capture_evidence_observation o
     JOIN public.media_version v ON v.id=o.evidence_version_id
     WHERE o.id = ANY($1::uuid[]) AND ${versionRemovedSql('v')}`,
    [read],
  )
}

export function selectReplacedNote(client: PoolClient, noteIds: string[]) {
  return client.query(
    `SELECT 1 FROM unnest($1::uuid[]) AS cited(id) WHERE ${replacedNoteSql('cited.id')} LIMIT 1`,
    [noteIds],
  )
}
