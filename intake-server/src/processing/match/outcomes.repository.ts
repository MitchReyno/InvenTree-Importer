import type { MatchOutcomeDto } from '@invimport/contracts'
import { and, desc, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingMatchOutcomes } from './schema.ts'

export function insertOwnPart(
  client: PoolClient,
  lotId: string,
  partSubjectId: string,
  identityRevision: string,
) {
  return client.query(
    `INSERT INTO public.processing_match_own_part(lot_id,part_subject_id,identifiers,identity_revision)
       SELECT $1, $2, public.processing_match_part_identifiers(s.value), $3
       FROM public.capture_selection s
       WHERE s.subject_id=$2 AND s.field='choice'
       ORDER BY s.version DESC LIMIT 1
       ON CONFLICT (lot_id, part_subject_id) DO NOTHING`,
    [lotId, partSubjectId, identityRevision],
  )
}

export function selectOutcomeBasis(client: PoolClient, lotId: string, revision: string) {
  return client.query<{ basis: MatchOutcomeDto['basis'] }>(
    `SELECT convert_from(outcome_bytes,'UTF8')::jsonb->'basis' AS basis
     FROM public.processing_match_outcome WHERE lot_id=$1 AND revision=$2`,
    [lotId, revision],
  )
}

/** The latest search generation an outcome settled under an identity revision of the lot. */
export function selectRevisionGeneration(client: PoolClient, lotId: string, revision: bigint) {
  return client.query<{ generation: string | null }>(
    `SELECT max(generation)::text AS generation FROM public.processing_match_outcome
     WHERE lot_id=$1 AND identity_revision=$2`,
    [lotId, revision.toString()],
  )
}

export function insertOutcome(
  client: PoolClient,
  row: typeof processingMatchOutcomes.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMatchOutcomes).values(row))
}

export function selectCurrentOutcome(client: PoolClient, lotId: string, revision: bigint) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchOutcomes)
      .where(
        and(
          eq(processingMatchOutcomes.lotId, lotId),
          eq(processingMatchOutcomes.revision, revision),
        ),
      ),
  )
}

export function selectLatestOutcome(client: PoolClient, lotId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchOutcomes)
      .where(eq(processingMatchOutcomes.lotId, lotId))
      .orderBy(desc(processingMatchOutcomes.revision))
      .limit(1),
  )
}
