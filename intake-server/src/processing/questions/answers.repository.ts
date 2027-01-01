import { and, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import type { StoredAnswerRow } from '#/processing/model.ts'
import {
  processingAnswers,
  processingAttempts,
  processingInputs,
  processingQuestions,
} from '#/processing/schema.ts'

export function selectAnswersOfJobs(client: PoolClient, jobIds: readonly string[]) {
  return client.query<StoredAnswerRow>(
    `SELECT a.id, a.question_id, a.value_bytes, a.created_at
       FROM public.processing_answer a
      WHERE a.job_id=ANY($1::uuid[])`,
    [[...jobIds]],
  )
}

export function selectActorAnswer(
  client: PoolClient,
  batchId: string,
  id: string,
  actorId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: processingAnswers.id,
        valueBytes: processingAnswers.valueBytes,
        valueDigest: processingAnswers.valueDigest,
        continuationAttemptId: processingAnswers.continuationAttemptId,
        captureRevision: processingInputs.captureRevision,
        answerRevision: processingAnswers.captureRevision,
        commandId: processingAttempts.commandId,
      })
      .from(processingAnswers)
      .innerJoin(processingQuestions, eq(processingQuestions.id, processingAnswers.questionId))
      .innerJoin(
        processingAttempts,
        eq(processingAttempts.id, processingAnswers.continuationAttemptId),
      )
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .where(
        and(
          eq(processingQuestions.batchId, batchId),
          eq(processingQuestions.id, id),
          eq(processingAnswers.actorId, actorId),
        ),
      ),
  )
}

export function insertAnswer(client: PoolClient, row: typeof processingAnswers.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(processingAnswers).values(row))
}

export function selectAnswersOfQuestions(client: PoolClient, map: string[]) {
  return client.query<{
    id: string
    question_id: string
    actor_id: string
    value_bytes: Buffer
    created_at: Date
  }>(
    `SELECT id,question_id,actor_id,value_bytes,created_at FROM public.processing_answer
     WHERE question_id=ANY($1::uuid[])`,
    [map],
  )
}

/** The byte length of a JSON value as Postgres stores it as text. */
export function selectJsonTextBytes(client: PoolClient, json: string) {
  return client.query<{ bytes: number }>('SELECT octet_length($1::jsonb::text)::int AS bytes', [
    json,
  ])
}
