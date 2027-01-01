import type { PoolClient } from 'pg'
import { asc, desc, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { mediaEvidenceRemovals } from '#/media/schema.ts'

/**
 * SQL that is true while the evidence item owning the `media_version` row aliased `alias` is
 * removed: its latest removal row says so. The alias is a fixed identifier, never input.
 */
export function versionRemovedSql(alias: string) {
  return `COALESCE((SELECT r.removed FROM public.media_evidence_removal r
    WHERE r.batch_id=${alias}.batch_id AND r.evidence_id=${alias}.evidence_id
    ORDER BY r.revision DESC LIMIT 1), false)`
}

/** Each item's latest removal row. */
export function selectCurrentRemovals(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaEvidenceRemovals.evidenceId], {
        evidenceId: mediaEvidenceRemovals.evidenceId,
        removed: mediaEvidenceRemovals.removed,
        revision: mediaEvidenceRemovals.revision,
        createdAt: mediaEvidenceRemovals.createdAt,
      })
      .from(mediaEvidenceRemovals)
      .where(eq(mediaEvidenceRemovals.batchId, batchId))
      .orderBy(asc(mediaEvidenceRemovals.evidenceId), desc(mediaEvidenceRemovals.revision)),
  )
}

/** Versions of the batch whose evidence item is removed now, read in one statement. */
export function selectRemovedVersions(client: PoolClient, batchId: string, versionIds: string[]) {
  return client.query<{ id: string }>(
    `SELECT v.id FROM public.media_version v
     WHERE v.batch_id = $1 AND v.id = ANY($2::uuid[]) AND ${versionRemovedSql('v')}`,
    [batchId, versionIds],
  )
}

export function insertRemoval(
  client: PoolClient,
  removal: typeof mediaEvidenceRemovals.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaEvidenceRemovals).values(removal))
}
