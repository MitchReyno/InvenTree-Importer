import type { PoolClient } from 'pg'
import { answerInboxDeliveries } from '#/agents/reads.service.ts'
import { questionView, type AnswerDeliveryDto, type ProcessingJobDto } from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  answerEffects,
  answeredValues,
  compactAnswerSummary,
  decodeStoredAnswer,
  fullAnswerSummary,
  type BudgetedAnswer,
} from './answer-summary.ts'
import { jobsWithSessionHistory } from '#/processing/sessions/session-history-job.service.ts'
import { selectAnswersOfJobs } from './answers.repository.ts'
import { questionClosures } from './question-closures.service.ts'
import { selectQuestionReplacements } from './question-details.repository.ts'

/** Each answered question's answer, one per question, in one query for the batch's jobs. */
async function storedAnswers(client: PoolClient, jobIds: readonly string[]) {
  const rows = await selectAnswersOfJobs(client, jobIds)
  return new Map(rows.rows.map((row) => [row.question_id, row]))
}

/**
 * Each session answer's inbox item, by its `answer:<question>` key, with the lineage's cursor and
 * the logged advance that first acknowledged it.
 */
async function answerDeliveries(client: PoolClient, jobIds: readonly string[]) {
  const rows = await answerInboxDeliveries(client, jobIds)
  const deliveries = new Map<string, AnswerDeliveryDto>()
  for (const row of rows.rows) {
    const read = row.acked_seq !== null && BigInt(row.seq) <= BigInt(row.acked_seq)
    deliveries.set(row.question_id, {
      state: read ? 'read' : 'waiting',
      read_at: read && row.acked_at ? row.acked_at.toISOString() : null,
    })
  }
  return deliveries
}

async function replacements(client: PoolClient, jobIds: readonly string[]) {
  const rows = await selectQuestionReplacements(client, jobIds)
  return new Map(rows.rows.map((row) => [row.question_id, row.replaced_by]))
}

/**
 * Marks every question with its job's session-history flag and any replacement or closure, and returns each
 * answered question's full and compact answer members for the caller to budget.
 */
export async function answeredQuestionFacts(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  jobs: readonly ProcessingJobDto[],
): Promise<BudgetedAnswer[]> {
  const jobIds = jobs.map((job) => job.id)
  const withHistory = await jobsWithSessionHistory(client, config, batchId, jobIds)
  const replacedBy = await replacements(client, jobIds)
  const closures = await questionClosures(
    client,
    jobs.flatMap((job) => job.questions.map((question) => question.id)),
  )
  const answers = await storedAnswers(client, jobIds)
  const deliveries = await answerDeliveries(client, jobIds)
  const budgeted: BudgetedAnswer[] = []
  for (const job of jobs) {
    for (const question of job.questions) {
      question.session_history = withHistory.has(job.id)
      const replacement = replacedBy.get(question.id)
      if (replacement) {
        question.replaced_by = replacement
      }
      const closure = closures.get(question.id)
      if (closure) {
        question.closure = closure
      }
      const stored = answers.get(question.id)
      if (question.state !== 'answered' || !stored) {
        continue
      }
      const values = answeredValues(questionView(question), decodeStoredAnswer(stored.value_bytes))
      const delivery = deliveries.get(question.id)
      const input = {
        answerId: stored.id,
        answeredAt: stored.created_at.toISOString(),
        values,
        effects: answerEffects(
          values.map((value) => value.value),
          job.subject_id ?? question.subject_id,
        ),
        ...(delivery ? { delivery } : {}),
      }
      budgeted.push({
        question,
        full: fullAnswerSummary(input),
        compact: compactAnswerSummary(input),
        answeredAt: input.answeredAt,
      })
    }
  }
  return budgeted
}
