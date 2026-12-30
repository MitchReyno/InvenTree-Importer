import type { PoolClient } from 'pg'
import type { QuestionClosureDto } from '@invimport/contracts'

export interface ClosureRow {
  question_id: string
  reason: QuestionClosureDto['reason']
  note: string | null
  created_at: Date
}

export function insertQuestionClosure(
  client: PoolClient,
  closure: {
    questionId: string
    reason: QuestionClosureDto['reason']
    note: string | null
    attemptId: string
    identityRevision: bigint | null
  },
) {
  return client.query<ClosureRow>(
    `INSERT INTO public.processing_question_closure(question_id,reason,note,attempt_id,identity_revision)
     VALUES($1,$2,$3,$4,$5) RETURNING question_id, reason, note, created_at`,
    [
      closure.questionId,
      closure.reason,
      closure.note,
      closure.attemptId,
      closure.identityRevision?.toString() ?? null,
    ],
  )
}

export function selectQuestionClosures(client: PoolClient, questionIds: readonly string[]) {
  return client.query<ClosureRow>(
    `SELECT question_id, reason, note, created_at FROM public.processing_question_closure
     WHERE question_id = ANY($1::uuid[])`,
    [[...questionIds]],
  )
}

/** The job a question of the batch was asked by. */
export function selectQuestionJob(client: PoolClient, batchId: string, questionId: string) {
  return client.query<{ job_id: string }>(
    'SELECT job_id FROM public.processing_question WHERE batch_id=$1 AND id=$2',
    [batchId, questionId],
  )
}

/** The open questions about the lot that the job's current session asked, oldest first. */
export function selectOpenLotQuestions(client: PoolClient, jobId: string, lotId: string) {
  return client.query<{ id: string; identity_revision: string | null }>(
    `SELECT q.id, q.identity_revision::text FROM public.processing_question q
     JOIN public.processing_job j ON j.id=q.job_id AND j.current_attempt_id=q.attempt_id
     WHERE q.job_id=$1 AND q.state='open'
       AND COALESCE(convert_from(q.spec_bytes,'UTF8')::jsonb->>'subject_id', j.subject_id::text)=$2
     ORDER BY q.asked_at, q.id`,
    [jobId, lotId],
  )
}
