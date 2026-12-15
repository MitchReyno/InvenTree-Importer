import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureLots } from './schema.ts'

export function selectLots(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureLots.id,
        contribution_key: captureLots.contributionKey,
        part_subject_id: captureLots.partSubjectId,
        origin: captureLots.origin,
        agent_session_id: captureLots.agentSessionId,
        operator_edited: captureLots.operatorEdited,
        reexamine: captureLots.reexamine,
        excluded_reason: captureLots.excludedReason,
        excluded_at: captureLots.excludedAt,
        formed_at: captureLots.formedAt,
        estimated_quantity: captureLots.estimatedQuantity,
        quantity_basis: captureLots.quantityBasis,
        observation_set_version: captureLots.observationSetVersion,
      })
      .from(captureLots)
      .where(eq(captureLots.batchId, batchId))
      .orderBy(captureLots.id),
  )
}

/** Locks these lots of the batch, in ID order, with what lot forming checks. */
export function lockLots(client: PoolClient, batchId: string, ids: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureLots.id,
        origin: captureLots.origin,
        operatorEdited: captureLots.operatorEdited,
        changedRevision: captureLots.changedRevision,
        partSubjectId: captureLots.partSubjectId,
      })
      .from(captureLots)
      .where(and(eq(captureLots.batchId, batchId), inArray(captureLots.id, [...ids])))
      .orderBy(asc(captureLots.id))
      .for('update'),
  )
}

export function insertLot(client: PoolClient, lot: typeof captureLots.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureLots).values(lot))
}

/** Which of these lots already have a Part. */
export function selectLinkedLots(client: PoolClient, lotIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureLots.id })
      .from(captureLots)
      .where(and(inArray(captureLots.id, [...lotIds]), isNotNull(captureLots.partSubjectId))),
  )
}

export function setLotPart(client: PoolClient, lotId: string, partSubjectId: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ partSubjectId })
      .where(eq(captureLots.id, lotId)),
  )
}

export function setBatchLotPart(
  client: PoolClient,
  batchId: string,
  lotId: string,
  partSubjectId: string | null,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ partSubjectId })
      .where(and(eq(captureLots.id, lotId), eq(captureLots.batchId, batchId))),
  )
}

export function selectContributionKey(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ key: captureLots.contributionKey })
      .from(captureLots)
      .where(eq(captureLots.id, lotId)),
  )
}

export function excludeLot(client: PoolClient, lotId: string, reason: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ excludedReason: reason, excludedAt: sql`now()` })
      .where(eq(captureLots.id, lotId)),
  )
}

export function includeLot(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ excludedReason: null, excludedAt: null })
      .where(eq(captureLots.id, lotId)),
  )
}

export function selectLotOrigin(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ origin: captureLots.origin })
      .from(captureLots)
      .where(eq(captureLots.id, lotId)),
  )
}

export function selectLotEstimate(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ value: captureLots.estimatedQuantity, basis: captureLots.quantityBasis })
      .from(captureLots)
      .where(eq(captureLots.id, lotId)),
  )
}

/** Changes a lead-formed lot: any of its Part link and estimate, at the revision that changed it. */
export function updateFormedLot(
  client: PoolClient,
  lotId: string,
  change: {
    partSubjectId?: string | null
    estimatedQuantity?: string | null
    quantityBasis?: string | null
    changedRevision: bigint
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client).update(captureLots).set(change).where(eq(captureLots.id, lotId)),
  )
}

/** Moves the lot's estimate from `before` to `estimate`; another estimate is left as it is. */
export function replaceLotEstimate(
  client: PoolClient,
  lotId: string,
  before: string,
  estimate: { estimatedQuantity: string; quantityBasis: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set(estimate)
      .where(and(eq(captureLots.id, lotId), eq(captureLots.estimatedQuantity, before))),
  )
}

/** The lot's observation set changed at `revision`; returns its batch. */
export function bumpObservationSet(client: PoolClient, lotId: string, revision: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({
        observationSetVersion: sql`${captureLots.observationSetVersion}+1`,
        changedRevision: revision,
      })
      .where(eq(captureLots.id, lotId))
      .returning({ batchId: captureLots.batchId }),
  )
}

/** Sets the re-examine mark of a lot whose mark is `was`; another lot is left untouched. */
export function setLotReexamine(
  client: PoolClient,
  lotId: string,
  change: { was: boolean; reexamine: boolean },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ reexamine: change.reexamine })
      .where(and(eq(captureLots.id, lotId), eq(captureLots.reexamine, change.was))),
  )
}

export function setLotOperatorEdited(
  client: PoolClient,
  lotId: string,
  operatorEdited: boolean,
  revision: bigint,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureLots)
      .set({ operatorEdited, changedRevision: revision })
      .where(eq(captureLots.id, lotId)),
  )
}

/** The batch's subjects with each lot's lead-facing facts and whether it is retired. */
export function selectLeadSubjects(client: PoolClient, batchId: string) {
  return client.query<{
    id: string
    kind: 'lot' | 'part'
    label: string
    origin: 'agent' | 'operator' | null
    operator_edited: boolean | null
    reexamine: boolean | null
    part_subject_id: string | null
    estimated_quantity: string | null
    observation_set_version: string | null
    retired: boolean
  }>(
    `SELECT s.id,s.kind,s.label,l.origin,l.operator_edited,l.reexamine,l.part_subject_id,l.estimated_quantity,
       l.observation_set_version::text AS observation_set_version,
       EXISTS (SELECT 1 FROM public.capture_lot_retirement r WHERE r.lot_id=s.id) AS retired
     FROM public.capture_subject s LEFT JOIN public.capture_lot l ON l.id=s.id
     WHERE s.batch_id=$1 ORDER BY s.id`,
    [batchId],
  )
}

/** The lot's observation-set version as text. */
export function selectObservationSetVersion(client: PoolClient, lotId: string) {
  return client.query<{ version: string }>(
    'SELECT observation_set_version::text AS version FROM public.capture_lot WHERE id=$1',
    [lotId],
  )
}

/** Locks the lot for update and returns its observation-set version. */
export function lockObservationSetVersion(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ version: captureLots.observationSetVersion })
      .from(captureLots)
      .where(eq(captureLots.id, lotId))
      .for('update'),
  )
}

/** Locks the lot row for update. */
export function lockLotRow(client: PoolClient, lotId: string) {
  return client.query('SELECT 1 FROM public.capture_lot WHERE id=$1 FOR UPDATE', [lotId])
}

/** The lot, if it is in the batch. */
export function selectBatchLot(client: PoolClient, lotId: string, batchId: string) {
  return client.query('SELECT 1 FROM public.capture_lot WHERE id=$1 AND batch_id=$2', [
    lotId,
    batchId,
  ])
}

/** A lot whose observation-set version differs from the one cited for it, if any. */
export function selectMovedLot(client: PoolClient, lots: string[], versions: string[]) {
  return client.query(
    `SELECT 1 FROM public.capture_lot l
     JOIN unnest($1::uuid[], $2::bigint[]) AS cited(lot, version) ON cited.lot=l.id
     WHERE l.observation_set_version <> cited.version LIMIT 1`,
    [lots, versions],
  )
}

/** These lots of the batch with their linked Part subjects. */
export function selectLotParts(client: PoolClient, batchId: string, lotIds: string[]) {
  return client.query<{ id: string; part_subject_id: string | null }>(
    'SELECT id, part_subject_id FROM public.capture_lot WHERE batch_id=$1 AND id = ANY($2::uuid[])',
    [batchId, lotIds],
  )
}
