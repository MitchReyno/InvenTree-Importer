import { and, eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingQuestions } from '#/processing/schema.ts'

export function selectJobOpenQuestion(client: PoolClient, jobId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: processingQuestions.id })
      .from(processingQuestions)
      .where(and(eq(processingQuestions.jobId, jobId), eq(processingQuestions.state, 'open')))
      .limit(1),
  )
}

export function updateQuestionState(
  client: PoolClient,
  state: (typeof processingQuestions.$inferInsert)['state'],
  id: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingQuestions)
      .set({ state: state, revision: sql`${processingQuestions.revision}+1` })
      .where(eq(processingQuestions.id, id)),
  )
}

export function insertQuestion(client: PoolClient, row: typeof processingQuestions.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingQuestions).values(row))
}

export function lockJobQuestion(client: PoolClient, questionId: string, principalJobId: string) {
  return client.query<{
    state: string
    replaced: boolean
    attempt_id: string
    subject_id: string | null
  }>(
    `SELECT q.state, q.attempt_id, convert_from(q.spec_bytes,'UTF8')::jsonb->>'subject_id' AS subject_id,
       EXISTS (
         SELECT 1 FROM public.processing_question_replacement r WHERE r.question_id=q.id
       ) AS replaced
       FROM public.processing_question q WHERE q.id=$1 AND q.job_id=$2 FOR UPDATE OF q`,
    [questionId, principalJobId],
  )
}

export function selectQuestionEvidence(client: PoolClient, questionIds: readonly string[]) {
  return client.query<{ id: string; evidence: string[]; conflict: string | null }>(
    `SELECT q.id,
       ARRAY(SELECT f.version_id::text FROM public.processing_question_figure f WHERE f.question_id=q.id
             UNION
             SELECT unnest(b.evidence_version_ids)::text) AS evidence,
       b.conflict
     FROM public.processing_question q
     LEFT JOIN public.processing_question_basis b ON b.question_id=q.id
     WHERE q.id = ANY($1::uuid[])`,
    [[...questionIds]],
  )
}

export function selectJobOpenCounts(client: PoolClient, batchId: string, map: string[]) {
  return client.query<{ job_id: string; open_count: number }>(
    `SELECT job_id, COUNT(*)::int AS open_count FROM public.processing_question
     WHERE batch_id=$1 AND state='open' AND job_id = ANY($2::uuid[]) GROUP BY job_id`,
    [batchId, map],
  )
}

export function updateMemberOpenQuestions(
  client: PoolClient,
  jobId: string,
  groupAttemptId: string,
  state: 'superseded',
) {
  return client.query(
    `UPDATE public.processing_question SET state=$3, revision=revision+1
     WHERE job_id=$1 AND attempt_id=$2 AND state='open'`,
    [jobId, groupAttemptId, state],
  )
}

export function selectAttemptOpenCounts(client: PoolClient, captureId: string, chunk: string[]) {
  return client.query<{ job_id: string; open_count: number }>(
    `SELECT job_id, COUNT(*)::int AS open_count
         FROM public.processing_question
         WHERE batch_id = $1 AND state = 'open' AND attempt_id = ANY($2::uuid[])
         GROUP BY job_id`,
    [captureId, chunk],
  )
}

export function lockQuestion(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        state: processingQuestions.state,
        revision: sql<string>`${processingQuestions.revision}::text`,
      })
      .from(processingQuestions)
      .where(eq(processingQuestions.id, id))
      .for('update'),
  )
}

export function updateJobOpenQuestions(
  client: PoolClient,
  state: (typeof processingQuestions.$inferInsert)['state'],
  jobId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(processingQuestions)
      .set({ state: state, revision: sql`${processingQuestions.revision}+1` })
      .where(and(eq(processingQuestions.jobId, jobId), eq(processingQuestions.state, 'open'))),
  )
}

/** Marks an open question as blocking approval. Its revision stays, so an answer under way holds. */
export function updateQuestionBlocking(client: PoolClient, id: string, blocksApproval: boolean) {
  return client.query(
    `UPDATE public.processing_question SET blocks_approval=$2
     WHERE id=$1 AND state='open' AND blocks_approval<>$2`,
    [id, blocksApproval],
  )
}

/** The batch's open questions marked as blocking approval, each with the lot it is about. */
export function selectBlockingQuestions(client: PoolClient, batchId: string) {
  return client.query<{ job_id: string; attempt_id: string; lot_id: string }>(
    `SELECT job_id, attempt_id, convert_from(spec_bytes,'UTF8')::jsonb->>'subject_id' AS lot_id
     FROM public.processing_question
     WHERE batch_id=$1 AND state='open' AND blocks_approval`,
    [batchId],
  )
}

/** How many questions a job has asked. */
export function countJobQuestions(client: PoolClient, jobId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: sql<number>`count(*)::int` })
      .from(processingQuestions)
      .where(eq(processingQuestions.jobId, jobId)),
  )
}
