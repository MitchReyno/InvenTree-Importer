import type { MatchBindingDto } from '@invimport/contracts'
import { and, desc, eq, inArray, ne } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { processingMatchAnswers, processingMatchQuestions } from './schema.ts'

export function selectBatchQuestion(client: PoolClient, id: string, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(
        and(eq(processingMatchQuestions.id, id), eq(processingMatchQuestions.batchId, batchId)),
      ),
  )
}

export function insertMatchAnswer(
  client: PoolClient,
  row: typeof processingMatchAnswers.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMatchAnswers).values(row))
}

export function selectOpenQuestionRequest(client: PoolClient, questionId: string) {
  return client.query<{
    binding: MatchBindingDto | null
    generation: string
    request_bytes: Buffer | null
  }>(
    `SELECT q.binding, q.generation::text AS generation, s.request_bytes FROM public.processing_match_question q
     LEFT JOIN public.processing_match_search s ON s.lot_id=q.lot_id AND s.generation=q.generation
     WHERE q.id=$1 AND q.state='open'`,
    [questionId],
  )
}

export function updateQuestionBinding(client: PoolClient, questionId: string, binding: string) {
  return client.query('UPDATE public.processing_match_question SET binding=$2 WHERE id=$1', [
    questionId,
    binding,
  ])
}

export function selectOpenQuestions(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(
        and(
          eq(processingMatchQuestions.batchId, batchId),
          eq(processingMatchQuestions.state, 'open'),
        ),
      )
      .orderBy(desc(processingMatchQuestions.askedAt), processingMatchQuestions.id),
  )
}

export function selectAnsweredQuestions(client: PoolClient, batchId: string, max: number) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(
        and(
          eq(processingMatchQuestions.batchId, batchId),
          ne(processingMatchQuestions.state, 'open'),
        ),
      )
      .orderBy(desc(processingMatchQuestions.askedAt), processingMatchQuestions.id)
      .limit(max),
  )
}

export function selectAnswers(client: PoolClient, questionIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchAnswers)
      .where(inArray(processingMatchAnswers.questionId, questionIds)),
  )
}

export function selectOpenQuestion(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(and(eq(processingMatchQuestions.id, id), eq(processingMatchQuestions.state, 'open'))),
  )
}

export function insertMatchQuestion(
  client: PoolClient,
  row: typeof processingMatchQuestions.$inferInsert,
) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingMatchQuestions).values(row))
}

export function updateQuestionClosed(
  client: PoolClient,
  questionId: string,
  state: 'answered' | 'superseded',
) {
  return client.query(
    `UPDATE public.processing_match_question SET state=$2, closed_at=now()
     WHERE id=$1 AND state='open'`,
    [questionId, state],
  )
}

export function selectQuestion(client: PoolClient, id: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(eq(processingMatchQuestions.id, id)),
  )
}
