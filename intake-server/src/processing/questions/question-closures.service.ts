import type { PoolClient } from 'pg'
import type { QuestionClosureDto, SessionCloseQuestionArgsDto } from '@invimport/contracts'
import { readMatch } from '#/processing/match/state.service.ts'
import {
  insertQuestionClosure,
  selectOpenLotQuestions,
  selectQuestionClosures,
  selectQuestionJob,
  type ClosureRow,
} from './question-closures.repository.ts'
import { lockJobQuestion, updateQuestionState } from './questions.repository.ts'

const closureOf = ({ reason, note, created_at: closedAt }: ClosureRow): QuestionClosureDto => ({
  reason,
  note,
  closed_at: closedAt.toISOString(),
})

/** How each of these questions was closed by the session that asked it, if it was. */
export async function questionClosures(client: PoolClient, questionIds: readonly string[]) {
  if (!questionIds.length) {
    return new Map<string, QuestionClosureDto>()
  }
  const { rows } = await selectQuestionClosures(client, questionIds)
  return new Map(rows.map((row) => [row.question_id, closureOf(row)]))
}

/** The identity revision a lot has now; null for what is no lot, or a lot Match hasn't seen. */
export async function lotIdentityRevision(client: PoolClient, subjectId: string | null) {
  return subjectId === null
    ? null
    : ((await readMatch(client, subjectId))?.identityRevision ?? null)
}

/** The job that asked a question of the batch, or undefined. */
export async function questionJob(client: PoolClient, batchId: string, questionId: string) {
  return (await selectQuestionJob(client, batchId, questionId)).rows[0]?.job_id
}

/** The job's question, its row locked as an answer locks it, with its closure if it has one. */
export async function lockedQuestion(client: PoolClient, questionId: string, jobId: string) {
  const [question] = (await lockJobQuestion(client, questionId, jobId)).rows
  return (
    question && {
      ...question,
      closure: (await questionClosures(client, [questionId])).get(questionId),
    }
  )
}

export type LockedQuestion = NonNullable<Awaited<ReturnType<typeof lockedQuestion>>>

/** Closes an open question for the session that asked it. The caller holds its row lock. */
export async function closeOwnQuestion(
  client: PoolClient,
  { question_id: questionId, reason, note }: SessionCloseQuestionArgsDto,
  question: Pick<LockedQuestion, 'subject_id'>,
  attemptId: string,
): Promise<QuestionClosureDto> {
  const { rows } = await insertQuestionClosure(client, {
    questionId,
    reason,
    note: note ?? null,
    attemptId,
    identityRevision: await lotIdentityRevision(client, question.subject_id),
  })
  await updateQuestionState(client, 'superseded', questionId)
  return closureOf(rows[0]!)
}

/** What the job's session still has open to the operator about the lot. */
export async function openLotQuestions(client: PoolClient, jobId: string, lotId: string) {
  return (await selectOpenLotQuestions(client, jobId, lotId)).rows
}
