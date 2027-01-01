import type { PoolClient } from 'pg'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { captureObservations } from './schema.ts'

/** A batch's inventory read observations, oldest first. */
export function selectObservations(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureObservations.id,
        model: captureObservations.model,
        pk: captureObservations.pk,
        target_context_id: captureObservations.targetContextId,
        label: captureObservations.label,
        observed_at: captureObservations.observedAt,
        mapping: captureObservations.mapping,
        path: captureObservations.path,
        structural: captureObservations.structural,
      })
      .from(captureObservations)
      .where(eq(captureObservations.batchId, batchId))
      .orderBy(asc(captureObservations.observedAt), asc(captureObservations.id)),
  )
}

/** The observation a reference names, when it was retained for this batch, target and context. */
export function selectReferencedObservation(
  client: PoolClient,
  reference: {
    batchId: string
    observationId: string
    targetId: string
    targetContextId: string
    model: string
    pk: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureObservations.id })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.batchId, reference.batchId),
          eq(captureObservations.id, reference.observationId),
          eq(captureObservations.targetId, reference.targetId),
          eq(captureObservations.targetContextId, reference.targetContextId),
          eq(captureObservations.model, reference.model),
          eq(captureObservations.pk, reference.pk),
        ),
      ),
  )
}

/** The retained location observation a settings reference names, for its owner. */
export function selectOwnedLocationObservation(
  client: PoolClient,
  reference: {
    observationId: string
    batchId: string
    targetId: string
    targetContextId: string
    pk: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureObservations.id })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.id, reference.observationId),
          eq(captureObservations.batchId, reference.batchId),
          eq(captureObservations.targetId, reference.targetId),
          eq(captureObservations.targetContextId, reference.targetContextId),
          eq(captureObservations.model, 'location'),
          eq(captureObservations.pk, reference.pk),
        ),
      ),
  )
}

/** The mapping of the company observation a supplier reference names. */
export function selectCompanyMapping(
  client: PoolClient,
  reference: {
    batchId: string
    observationId: string
    targetId: string
    targetContextId: string
    pk: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ mapping: captureObservations.mapping })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.id, reference.observationId),
          eq(captureObservations.batchId, reference.batchId),
          eq(captureObservations.targetId, reference.targetId),
          eq(captureObservations.targetContextId, reference.targetContextId),
          eq(captureObservations.model, 'company'),
          eq(captureObservations.pk, reference.pk),
        ),
      ),
  )
}

export function countObservations(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<string>`count(*)::text` })
      .from(captureObservations)
      .where(eq(captureObservations.batchId, batchId)),
  )
}

export function insertObservation(
  client: PoolClient,
  observation: {
    id: string
    batchId: string
    targetId: string
    targetContextId: string
    model: string
    pk: string
    label: string
    observedAt: string
    mapping: (typeof captureObservations.$inferInsert)['mapping']
    path: string | null
    structural: boolean | null
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureObservations)
      .values({
        ...observation,
        observedAt: sql`${observation.observedAt}::timestamptz`,
      }),
  )
}

/** Labels of the batch's parameter template observations with these PKs, the latest read last. */
export function selectTemplateLabels(
  client: PoolClient,
  batchId: string,
  templates: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ pk: captureObservations.pk, label: captureObservations.label })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.batchId, batchId),
          eq(captureObservations.model, 'parameter_template'),
          inArray(captureObservations.pk, [...new Set(templates)]),
        ),
      )
      .orderBy(asc(captureObservations.observedAt), asc(captureObservations.id)),
  )
}

export function selectObservationLabels(
  client: PoolClient,
  batchId: string,
  ids: readonly string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureObservations.id, label: captureObservations.label })
      .from(captureObservations)
      .where(
        and(
          eq(captureObservations.batchId, batchId),
          inArray(captureObservations.id, [...new Set(ids)]),
        ),
      ),
  )
}
