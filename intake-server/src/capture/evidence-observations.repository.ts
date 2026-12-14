import type { PoolClient } from 'pg'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { EvidenceReadingsDto, EvidenceRegionDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { mediaPreviews, mediaVersions } from '#/media/schema.ts'
import { versionRemovedSql } from '#/media/removal.ts'
import { captureEvidenceObservations, captureLotEvidenceObservations } from './schema.ts'

type EvidenceObservationChange = Partial<typeof captureEvidenceObservations.$inferInsert>

/** True while the observation's evidence item is removed; it then leaves the snapshot. */
const onRemovedEvidence = sql.raw(
  `EXISTS (SELECT 1 FROM public.media_version v
    WHERE v.id=capture_evidence_observation.evidence_version_id AND ${versionRemovedSql('v')})`,
)

/** The batch's observations on evidence that is not removed, oldest first. */
export function selectVisibleEvidenceObservations(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(captureEvidenceObservations)
      .where(and(eq(captureEvidenceObservations.batchId, batchId), sql`NOT ${onRemovedEvidence}`))
      .orderBy(asc(captureEvidenceObservations.createdAt), asc(captureEvidenceObservations.id)),
  )
}

/** Every observation of the batch, suggestions included. */
export function countEvidenceObservations(client: PoolClient, batchId: string) {
  return client.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM public.capture_evidence_observation WHERE batch_id=$1',
    [batchId],
  )
}

/** The batch's evidence version, if it exists. */
export function selectEvidenceVersion(client: PoolClient, batchId: string, versionId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({ id: mediaVersions.id })
      .from(mediaVersions)
      .where(and(eq(mediaVersions.batchId, batchId), eq(mediaVersions.id, versionId))),
  )
}

/** The page sizes of an evidence version's previews, by page. */
export function selectEvidencePreviews(client: PoolClient, batchId: string, versionId: string) {
  const db = queryDatabase(client)
  return executeDatabaseQuery(
    db
      .select({
        page: mediaPreviews.page,
        width: mediaPreviews.width,
        height: mediaPreviews.height,
      })
      .from(mediaPreviews)
      .where(and(eq(mediaPreviews.batchId, batchId), eq(mediaPreviews.versionId, versionId)))
      .orderBy(asc(mediaPreviews.page)),
  )
}

/** Locks these observations of the batch, in ID order. */
export function lockEvidenceObservations(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureEvidenceObservations.id,
        status: captureEvidenceObservations.status,
        operatorEdited: captureEvidenceObservations.operatorEdited,
        origin: captureEvidenceObservations.origin,
        revision: captureEvidenceObservations.revision,
        evidenceVersionId: captureEvidenceObservations.evidenceVersionId,
        sameItemAs: captureEvidenceObservations.sameItemAs,
        readings: captureEvidenceObservations.readings,
        region: captureEvidenceObservations.region,
        visibleCount: captureEvidenceObservations.visibleCount,
      })
      .from(captureEvidenceObservations)
      .where(
        and(
          eq(captureEvidenceObservations.batchId, batchId),
          inArray(captureEvidenceObservations.id, [...ids]),
        ),
      )
      .orderBy(asc(captureEvidenceObservations.id))
      .for('update'),
  )
}

/** Locks the batch's suggested observation with this ID. */
export function lockSuggestedObservation(client: PoolClient, batchId: string, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(captureEvidenceObservations)
      .where(
        and(
          eq(captureEvidenceObservations.batchId, batchId),
          eq(captureEvidenceObservations.id, id),
          eq(captureEvidenceObservations.status, 'suggested'),
        ),
      )
      .for('update'),
  )
}

export function insertEvidenceObservation(
  client: PoolClient,
  observation: typeof captureEvidenceObservations.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(captureEvidenceObservations).values(observation),
  )
}

export function updateEvidenceObservation(
  client: PoolClient,
  id: string,
  change: EvidenceObservationChange,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureEvidenceObservations)
      .set(change)
      .where(eq(captureEvidenceObservations.id, id)),
  )
}

export function updateEvidenceObservations(
  client: PoolClient,
  ids: string[],
  change: EvidenceObservationChange,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureEvidenceObservations)
      .set(change)
      .where(inArray(captureEvidenceObservations.id, ids)),
  )
}

export function deleteEvidenceObservation(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(captureEvidenceObservations)
      .where(eq(captureEvidenceObservations.id, id)),
  )
}

/** The batch's observations marked the same item as this one. */
export function selectSameItemFollowers(client: PoolClient, batchId: string, rootId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureEvidenceObservations.id })
      .from(captureEvidenceObservations)
      .where(
        and(
          eq(captureEvidenceObservations.batchId, batchId),
          eq(captureEvidenceObservations.sameItemAs, rootId),
        ),
      ),
  )
}

/** Clears every same-item mark whose two observations are no longer active in one lot. */
export function clearBrokenSameItems(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client).execute(sql`
      UPDATE capture_evidence_observation o SET same_item_as = NULL
      WHERE o.batch_id = ${batchId} AND o.same_item_as IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM capture_lot_evidence_observation a
        JOIN capture_lot_evidence_observation b ON b.batch_id = a.batch_id AND b.lot_id = a.lot_id
        WHERE a.batch_id = o.batch_id AND a.evidence_observation_id = o.id AND a.status = 'active'
          AND b.evidence_observation_id = o.same_item_as AND b.status = 'active')`),
  )
}

/** The counting facts of a lot's active observations. */
export function selectLotCountFacts(client: PoolClient, batchId: string, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureEvidenceObservations.id,
        same_item_as: captureEvidenceObservations.sameItemAs,
        visible_count: captureEvidenceObservations.visibleCount,
      })
      .from(captureEvidenceObservations)
      .innerJoin(
        captureLotEvidenceObservations,
        and(
          eq(captureLotEvidenceObservations.evidenceObservationId, captureEvidenceObservations.id),
          eq(captureLotEvidenceObservations.status, 'active'),
        ),
      )
      .where(
        and(
          eq(captureEvidenceObservations.batchId, batchId),
          eq(captureLotEvidenceObservations.lotId, lotId),
          eq(captureEvidenceObservations.status, 'active'),
        ),
      ),
  )
}

/** Keeps a changed reading, before and after, at the revision that changed it. */
export function insertCorrection(
  client: PoolClient,
  correction: {
    batchId: string
    observationId: string
    revision: bigint
    before: unknown
    after: unknown
  },
) {
  return client.query(
    `INSERT INTO public.capture_evidence_observation_correction
         (batch_id,observation_id,revision,before_readings,after_readings)
       VALUES ($1,$2,$3,$4,$5)`,
    [
      correction.batchId,
      correction.observationId,
      correction.revision.toString(),
      JSON.stringify(correction.before),
      JSON.stringify(correction.after),
    ],
  )
}

/** The input schema version of the session's processing attempt. */
export function selectSessionInputVersion(client: PoolClient, writer: { sessionId: string }) {
  return client.query<{ version: string }>(
    `SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version' AS version
     FROM public.processing_attempt a JOIN public.processing_input i ON i.id=a.input_id
     WHERE a.id=$1`,
    [writer.sessionId],
  )
}

/** The batch's observations on evidence that is not removed, as the lead's view names them. */
export function selectLeadObservations(client: PoolClient, batchId: string) {
  return client.query<{
    id: string
    evidence_version_id: string
    page: number
    region: EvidenceRegionDto
    readings: { markings: string[] }
    visible_count: number | null
    status: 'active' | 'suggested'
    supersedes_observation_id: string | null
    operator_edited: boolean
    same_item_as: string | null
  }>(
    `SELECT o.id,o.evidence_version_id,o.page,o.region,o.readings,o.visible_count,o.status,
       o.supersedes_observation_id,o.operator_edited,o.same_item_as
     FROM public.capture_evidence_observation o
     JOIN public.media_version v ON v.id=o.evidence_version_id
     WHERE o.batch_id=$1 AND NOT ${versionRemovedSql('v')}
     ORDER BY o.created_at,o.id`,
    [batchId],
  )
}

/** The observation, if it is in the batch. */
export function selectBatchObservation(client: PoolClient, observationId: string, batchId: string) {
  return client.query(
    'SELECT 1 FROM public.capture_evidence_observation WHERE id=$1 AND batch_id=$2',
    [observationId, batchId],
  )
}

/** A cited observation that is missing, not active, or at another revision, if any. */
export function selectChangedObservation(client: PoolClient, ids: string[], revisions: string[]) {
  return client.query(
    `SELECT 1 FROM unnest($1::uuid[], $2::bigint[]) AS cited(id, revision)
     LEFT JOIN public.capture_evidence_observation o ON o.id=cited.id
     WHERE o.id IS NULL OR o.status <> 'active' OR o.revision <> cited.revision LIMIT 1`,
    [ids, revisions],
  )
}

/** These observations of the batch with the first lot each is active in. */
export function selectObservationsWithLot(client: PoolClient, batchId: string, ids: Set<string>) {
  return client.query<{
    id: string
    evidence_version_id: string
    page: number
    region: EvidenceRegionDto
    readings: EvidenceReadingsDto
    visible_count: number | null
    status: 'active' | 'suggested'
    lot_id: string | null
  }>(
    `SELECT o.id, o.evidence_version_id, o.page, o.region, o.readings, o.visible_count, o.status,
            (SELECT m.lot_id FROM public.capture_lot_evidence_observation m
              WHERE m.evidence_observation_id=o.id AND m.status='active'
              ORDER BY m.lot_id LIMIT 1) AS lot_id
       FROM public.capture_evidence_observation o
      WHERE o.batch_id=$1 AND o.id = ANY($2::uuid[])`,
    [batchId, [...ids]],
  )
}

/** The batch's kept reading corrections with who made each and when, oldest first. */
export function selectCorrections(client: PoolClient, batchId: string) {
  return client.query<{
    observation_id: string
    revision: string
    before_readings: EvidenceReadingsDto
    after_readings: EvidenceReadingsDto
    actor_id: string
    created_at: Date
    by_agent: boolean
  }>(
    `SELECT c.observation_id,c.revision::text AS revision,c.before_readings,c.after_readings,
       r.actor_id,r.created_at,r.agent_session_id IS NOT NULL AS by_agent
     FROM public.capture_evidence_observation_correction c
     JOIN public.capture_revision r ON r.batch_id=c.batch_id AND r.revision=c.revision
     WHERE c.batch_id=$1
     ORDER BY c.revision,c.observation_id`,
    [batchId],
  )
}

/** The batch's observations edited before corrections kept the earlier reading. */
export function selectUnkeptCorrections(client: PoolClient, batchId: string) {
  return client.query<{ observation_id: string }>(
    `SELECT u.observation_id FROM public.capture_evidence_observation_unkept_correction u
     JOIN public.capture_evidence_observation o ON o.id=u.observation_id
     WHERE o.batch_id=$1`,
    [batchId],
  )
}
