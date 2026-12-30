import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { and, asc, desc, eq, like } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { captureContexts, captureGroupLocations, captureSelections } from './schema.ts'

type SelectionField = (typeof captureSelections.$inferInsert)['field']

/** The latest selection of each subject and field, the batch's own under a null subject. */
export function selectLatestSelections(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureSelections.subjectId, captureSelections.field], {
        subject_id: captureSelections.subjectId,
        field: captureSelections.field,
        value: captureSelections.value,
      })
      .from(captureSelections)
      .where(eq(captureSelections.batchId, batchId))
      .orderBy(
        captureSelections.subjectId,
        captureSelections.field,
        desc(captureSelections.version),
      ),
  )
}

/** The latest stock detail selections of each subject and field. */
export function selectLatestStockSelections(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureSelections.subjectId, captureSelections.field], {
        subject_id: captureSelections.subjectId,
        field: captureSelections.field,
        value: captureSelections.value,
      })
      .from(captureSelections)
      .where(and(eq(captureSelections.batchId, batchId), like(captureSelections.field, 'stock_%')))
      .orderBy(
        captureSelections.subjectId,
        captureSelections.field,
        desc(captureSelections.version),
      ),
  )
}

/** The latest selection of one field for a subject. */
export function selectLatestSelection(
  client: PoolClient,
  batchId: string,
  subjectId: string,
  field: SelectionField,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ value: captureSelections.value })
      .from(captureSelections)
      .where(
        and(
          eq(captureSelections.batchId, batchId),
          eq(captureSelections.subjectId, subjectId),
          eq(captureSelections.field, field),
        ),
      )
      .orderBy(desc(captureSelections.version))
      .limit(1),
  )
}

export function insertSelection(
  client: PoolClient,
  selection: {
    batchId: string
    subjectId: string | null
    field: SelectionField
    version: string
    value: unknown
    observationId: string | null
    actorId: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureSelections)
      .values({ id: randomUUID(), ...selection, version: BigInt(selection.version) }),
  )
}

export function insertFillConfirmation(
  client: PoolClient,
  fill: {
    batchId: string
    lotId: string
    partPk: string
    templatePk: string
    value: string | null
    /** The parameter a new value replaces; null when it fills an empty one. */
    expected: { row_pk: string; data: string } | null
    sourceKind: string
    sourceProposalId: string | null
    revision: string
    actorId: string
  },
) {
  return client.query(
    `INSERT INTO public.capture_fill_confirmation
       (id,batch_id,lot_id,part_pk,template_pk,value,source_kind,source_proposal_id,revision,actor_id,
        expected_row_pk,expected_data)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      randomUUID(),
      fill.batchId,
      fill.lotId,
      fill.partPk,
      fill.templatePk,
      fill.value,
      fill.sourceKind,
      fill.sourceProposalId,
      fill.revision,
      fill.actorId,
      fill.expected?.row_pk ?? null,
      fill.expected?.data ?? null,
    ],
  )
}

/** The latest context of each subject, the batch's own under a null subject. */
export function selectLatestContexts(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureContexts.subjectId])
      .from(captureContexts)
      .where(eq(captureContexts.batchId, batchId))
      .orderBy(asc(captureContexts.subjectId), desc(captureContexts.version)),
  )
}

export function insertContext(
  client: PoolClient,
  context: {
    batchId: string
    subjectId: string | null
    version: string
    value: unknown
    actorId: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureContexts)
      .values({ id: randomUUID(), ...context, version: BigInt(context.version) }),
  )
}

/** The latest location assignment of each evidence group. */
export function selectLatestGroupLocations(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([captureGroupLocations.groupId], {
        group_id: captureGroupLocations.groupId,
        version: captureGroupLocations.version,
        value: captureGroupLocations.value,
      })
      .from(captureGroupLocations)
      .where(eq(captureGroupLocations.batchId, batchId))
      .orderBy(asc(captureGroupLocations.groupId), desc(captureGroupLocations.version)),
  )
}

export function insertGroupLocation(
  client: PoolClient,
  location: {
    batchId: string
    groupId: string
    version: string
    value: unknown
    observationId: string | null
    actorId: string
  },
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(captureGroupLocations)
      .values({ id: randomUUID(), ...location, version: BigInt(location.version) }),
  )
}

/**
 * The latest key parameter confirmation, a fill or a replaced value, per lot, Part and template, a
 * cleared one included.
 */
export function selectLatestFillConfirmations(
  client: PoolClient,
  batchId: string,
  lotIds: string[],
) {
  return client.query<{
    lot_id: string
    part_pk: string
    template_pk: string
    value: string | null
    source_kind: 'proposal' | 'operator'
    source_proposal_id: string | null
    expected_row_pk: string | null
    expected_data: string | null
  }>(
    `SELECT DISTINCT ON (lot_id, part_pk, template_pk)
       lot_id, part_pk::text, template_pk::text, value, source_kind, source_proposal_id,
       expected_row_pk::text, expected_data
     FROM public.capture_fill_confirmation
     WHERE batch_id=$1 AND lot_id = ANY($2::uuid[])
     ORDER BY lot_id, part_pk, template_pk, revision DESC`,
    [batchId, lotIds],
  )
}

/**
 * When the operator last confirmed or cleared each value and company part of these lots, by the
 * Part and the template or role it is for.
 */
export function selectConfirmationTimes(client: PoolClient, batchId: string, lotIds: string[]) {
  return client.query<{ lot_id: string; part_pk: string; field: string; confirmed_at: Date }>(
    `SELECT lot_id, part_pk::text, template_pk::text AS field, max(created_at) AS confirmed_at
     FROM public.capture_fill_confirmation
     WHERE batch_id=$1 AND lot_id = ANY($2::uuid[]) GROUP BY lot_id, part_pk, template_pk
     UNION ALL
     SELECT lot_id, part_pk::text, role, max(created_at) FROM public.capture_company_part_confirmation
     WHERE batch_id=$1 AND lot_id = ANY($2::uuid[]) GROUP BY lot_id, part_pk, role`,
    [batchId, lotIds],
  )
}

/**
 * Every value and company part the operator ever confirmed or cleared for these lots, oldest first,
 * by the Part and the template or role it is for. `choice` is a value, or a company's PK or draft.
 */
export function selectConfirmations(client: PoolClient, batchId: string, lotIds: string[]) {
  return client.query<{
    lot_id: string
    part_pk: string
    field: string
    choice: string | null
    number: string | null
  }>(
    `SELECT lot_id, part_pk::text, template_pk::text AS field, value AS choice, NULL AS number, revision
     FROM public.capture_fill_confirmation
     WHERE batch_id=$1 AND lot_id = ANY($2::uuid[])
     UNION ALL
     SELECT c.lot_id, c.part_pk::text, c.role,
       coalesce(o.pk::text, c.draft_id::text, c.supplier_draft_id::text), c.number, c.revision
     FROM public.capture_company_part_confirmation c
     LEFT JOIN public.capture_observation o ON o.batch_id = c.batch_id AND o.id = c.observation_id
     WHERE c.batch_id=$1 AND c.lot_id = ANY($2::uuid[])
     ORDER BY revision`,
    [batchId, lotIds],
  )
}
