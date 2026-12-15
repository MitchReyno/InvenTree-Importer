import { and, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { captureParts, captureSubjects } from './schema.ts'

export function selectSubjects(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureSubjects.id,
        label: captureSubjects.label,
        revision: sql<string>`${captureSubjects.revision}::text`,
        kind: captureSubjects.kind,
      })
      .from(captureSubjects)
      .where(eq(captureSubjects.batchId, batchId))
      .orderBy(captureSubjects.id),
  )
}

/** Locks every subject head of the batch, in ID order. */
export function lockSubjects(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: captureSubjects.id,
        label: captureSubjects.label,
        revision: sql<string>`${captureSubjects.revision}::text`,
        kind: captureSubjects.kind,
      })
      .from(captureSubjects)
      .where(eq(captureSubjects.batchId, batchId))
      .orderBy(captureSubjects.id)
      .for('update'),
  )
}

/** `agentSessionId` names the lead session that made the subject. */
export function insertSubject(
  client: PoolClient,
  subject: {
    batchId: string
    id: string
    kind: 'lot' | 'part'
    label: string
    agentSessionId?: string
  },
) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureSubjects).values(subject))
}

export function insertPart(client: PoolClient, batchId: string, id: string) {
  return executeDatabaseQuery(queryDatabase(client).insert(captureParts).values({ batchId, id }))
}

/** Raises the subject's revision. */
export function touchSubject(client: PoolClient, subjectId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureSubjects)
      .set({ revision: sql`${captureSubjects.revision}+1` })
      .where(eq(captureSubjects.id, subjectId)),
  )
}

/** Raises the revision of the batch's subject. */
export function touchBatchSubject(client: PoolClient, batchId: string, subjectId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureSubjects)
      .set({ revision: sql`${captureSubjects.revision}+1` })
      .where(and(eq(captureSubjects.id, subjectId), eq(captureSubjects.batchId, batchId))),
  )
}

/** Raises the subject's revision, relabelling it unless `label` is null. */
export function reviseSubject(client: PoolClient, subjectId: string, label: string | null) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureSubjects)
      .set({
        label: sql`coalesce(${label}, ${captureSubjects.label})`,
        revision: sql`${captureSubjects.revision}+1`,
      })
      .where(eq(captureSubjects.id, subjectId)),
  )
}

/** Relabels the subject, raising its revision. */
export function relabelSubject(client: PoolClient, subjectId: string, label: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(captureSubjects)
      .set({ label, revision: sql`${captureSubjects.revision}+1` })
      .where(eq(captureSubjects.id, subjectId)),
  )
}

export function selectSubjectLabel(client: PoolClient, subjectId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ label: captureSubjects.label })
      .from(captureSubjects)
      .where(eq(captureSubjects.id, subjectId)),
  )
}

/** The batch's subject IDs. */
export function selectSubjectIds(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: captureSubjects.id })
      .from(captureSubjects)
      .where(eq(captureSubjects.batchId, batchId)),
  )
}

/** These subjects of the scope's batches, with their labels and whether each is a live lot. */
export function selectSubjectDisplay(
  client: PoolClient,
  binding: { actorId: string; targetId: string; targetContextId: string },
  subjectBatchIds: string[],
  subjectIds: string[],
) {
  return client.query<{
    batch_id: string
    id: string
    label: string
    live_lot: boolean
  }>(
    `SELECT s.batch_id,
              s.id,
              s.label,
              (s.kind = 'lot' AND r.lot_id IS NULL) AS live_lot
         FROM public.capture_subject s
         JOIN public.capture_batch b
           ON b.id = s.batch_id
         LEFT JOIN public.capture_lot_retirement r
           ON r.batch_id = s.batch_id
          AND r.lot_id = s.id
        WHERE b.actor_id = $1
          AND b.target_id = $2
          AND b.target_context_id = $3
          AND s.batch_id = ANY($4::uuid[])
          AND s.id = ANY($5::uuid[])`,
    [binding.actorId, binding.targetId, binding.targetContextId, subjectBatchIds, subjectIds],
  )
}
