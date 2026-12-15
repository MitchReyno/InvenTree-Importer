import { and, asc, eq, inArray } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureLotEvidenceObservations } from './schema.ts'

type MembershipStatus = (typeof captureLotEvidenceObservations.$inferInsert)['status']

export function countActiveMembers(client: PoolClient, lotId: string) {
  return client.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM public.capture_lot_evidence_observation WHERE lot_id=$1 AND status='active'",
    [lotId],
  )
}

/** The lots these observations are active in. */
export function selectActiveMemberships(client: PoolClient, observationIds: readonly string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        observationId: captureLotEvidenceObservations.evidenceObservationId,
        lotId: captureLotEvidenceObservations.lotId,
      })
      .from(captureLotEvidenceObservations)
      .where(
        and(
          inArray(captureLotEvidenceObservations.evidenceObservationId, [...observationIds]),
          eq(captureLotEvidenceObservations.status, 'active'),
        ),
      ),
  )
}

export function deleteMembership(client: PoolClient, lotId: string, observationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(captureLotEvidenceObservations)
      .where(
        and(
          eq(captureLotEvidenceObservations.lotId, lotId),
          eq(captureLotEvidenceObservations.evidenceObservationId, observationId),
        ),
      ),
  )
}

/** Writes the membership, replacing the status and revision of one already there. */
export function upsertMembership(
  client: PoolClient,
  membership: {
    batchId: string
    lotId: string
    evidenceObservationId: string
    status: MembershipStatus
    agentSessionId?: string
    revision: bigint
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureLotEvidenceObservations)
      .values(membership)
      .onConflictDoUpdate({
        target: [
          captureLotEvidenceObservations.lotId,
          captureLotEvidenceObservations.evidenceObservationId,
        ],
        set: { status: membership.status, revision: membership.revision },
      }),
  )
}

/** Writes the membership unless the lot and observation already have one; returns what it wrote. */
export function insertMembershipIfAbsent(
  client: PoolClient,
  membership: {
    batchId: string
    lotId: string
    evidenceObservationId: string
    status: MembershipStatus
    agentSessionId: string
    revision: bigint
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureLotEvidenceObservations)
      .values(membership)
      .onConflictDoNothing()
      .returning({ lotId: captureLotEvidenceObservations.lotId }),
  )
}

/** The lot an observation is active in. */
export function selectActiveLot(client: PoolClient, batchId: string, observationId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ lotId: captureLotEvidenceObservations.lotId })
      .from(captureLotEvidenceObservations)
      .where(
        and(
          eq(captureLotEvidenceObservations.batchId, batchId),
          eq(captureLotEvidenceObservations.evidenceObservationId, observationId),
          eq(captureLotEvidenceObservations.status, 'active'),
        ),
      ),
  )
}

export function selectMembership(
  client: PoolClient,
  batchId: string,
  lotId: string,
  observationId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ status: captureLotEvidenceObservations.status })
      .from(captureLotEvidenceObservations)
      .where(
        and(
          eq(captureLotEvidenceObservations.batchId, batchId),
          eq(captureLotEvidenceObservations.lotId, lotId),
          eq(captureLotEvidenceObservations.evidenceObservationId, observationId),
        ),
      ),
  )
}

/** A lot's active observations, by ID. */
export function selectActiveMemberIds(client: PoolClient, batchId: string, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureLotEvidenceObservations.evidenceObservationId })
      .from(captureLotEvidenceObservations)
      .where(
        and(
          eq(captureLotEvidenceObservations.batchId, batchId),
          eq(captureLotEvidenceObservations.lotId, lotId),
          eq(captureLotEvidenceObservations.status, 'active'),
        ),
      )
      .orderBy(asc(captureLotEvidenceObservations.evidenceObservationId)),
  )
}

/** Drops the suggestions aimed at a lot. */
export function deleteSuggestedMemberships(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .delete(captureLotEvidenceObservations)
      .where(
        and(
          eq(captureLotEvidenceObservations.lotId, lotId),
          eq(captureLotEvidenceObservations.status, 'suggested'),
        ),
      ),
  )
}

/** Every membership of the batch, by lot then observation. */
export function selectMemberships(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        lotId: captureLotEvidenceObservations.lotId,
        observationId: captureLotEvidenceObservations.evidenceObservationId,
        status: captureLotEvidenceObservations.status,
      })
      .from(captureLotEvidenceObservations)
      .where(eq(captureLotEvidenceObservations.batchId, batchId))
      .orderBy(
        asc(captureLotEvidenceObservations.lotId),
        asc(captureLotEvidenceObservations.evidenceObservationId),
      ),
  )
}

/** Every membership of the batch, by lot then observation, as the lead's view names them. */
export function selectLeadMemberships(client: PoolClient, batchId: string) {
  return client.query<{ lot_id: string; observation_id: string; status: string }>(
    `SELECT lot_id,evidence_observation_id AS observation_id,status
     FROM public.capture_lot_evidence_observation WHERE batch_id=$1 ORDER BY lot_id,evidence_observation_id`,
    [batchId],
  )
}

/** The active membership of the observation in the batch's lot, if any. */
export function selectActiveLotMember(
  client: PoolClient,
  observationId: string,
  batchId: string,
  lotId: string,
) {
  return client.query(
    `SELECT 1 FROM public.capture_lot_evidence_observation
             WHERE evidence_observation_id=$1 AND batch_id=$2 AND lot_id=$3 AND status='active'`,
    [observationId, batchId, lotId],
  )
}

/** Which of these observations are active in the batch's lot. */
export function selectActiveNamedMembers(
  client: PoolClient,
  batchId: string,
  lotId: string,
  named: string[],
) {
  return client.query<{ id: string }>(
    `SELECT evidence_observation_id AS id FROM public.capture_lot_evidence_observation
     WHERE batch_id=$1 AND lot_id=$2 AND status='active' AND evidence_observation_id = ANY($3::uuid[])`,
    [batchId, lotId, named],
  )
}

/** The lots these observations are active in. */
export function selectActiveLotsOf(client: PoolClient, observations: string[]) {
  return client.query<{ lot_id: string }>(
    `SELECT DISTINCT lot_id::text FROM public.capture_lot_evidence_observation
     WHERE evidence_observation_id::text = ANY($1::text[]) AND status='active'`,
    [observations],
  )
}

/** The lots the observation is active in. */
export function selectActiveLotsOfObservation(client: PoolClient, observationId: string) {
  return client.query<{ lot_id: string }>(
    `SELECT lot_id FROM public.capture_lot_evidence_observation
     WHERE evidence_observation_id=$1 AND status='active'`,
    [observationId],
  )
}
