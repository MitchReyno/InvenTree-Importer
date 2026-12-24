import type { Pool } from 'pg'
import type {
  ProcessingAnswerDto,
  ProcessingCancellationDto,
  ProcessingStartDto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { LockCapture } from './capture.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { startProcessing, cancelProcessing, answerQuestion } from './jobs/jobs.service.ts'
import { processingActivity, processingSnapshot } from './read.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { fieldQuestionsRead } from './field-questions.service.ts'
import { operatorFlags } from './flags/lot-flags.service.ts'

export function processingService(pool: Pool, config: ProcessingConfig, lockCapture: LockCapture) {
  return {
    start: (batchId: string, key: string, input: ProcessingStartDto) =>
      startProcessing(pool, config, batchId, key, input),

    cancel: (batchId: string, jobId: string, key: string, input: ProcessingCancellationDto) =>
      cancelProcessing(pool, config, batchId, jobId, key, input),

    answer: (batchId: string, questionId: string, key: string, input: ProcessingAnswerDto) =>
      answerQuestion(pool, config, lockCapture, batchId, questionId, key, input),

    /**
     * The batch's Processing read. Without `sessions` it reads no session table, for reads (such as
     * Records) that a `sessions` hint doesn't refresh: jobs then carry no session state, status
     * line, questions or Start fresh.
     */
    async read(batchId: string, { sessions = true }: { sessions?: boolean } = {}) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        await prepareMediaTransaction(client)
        const capture = await captureInTransaction(client, config, batchId)
        return processingSnapshot(client, config, capture.snapshot, {
          startFresh: sessions,
          sessions,
        })
      })
    },

    async fieldQuestions(batchId: string) {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        await prepareMediaTransaction(client)
        const capture = await captureInTransaction(client, config, batchId)
        return fieldQuestionsRead(client, config, capture.snapshot)
      })
    },

    ...operatorFlags(pool, config),

    async activity() {
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        await prepareMediaTransaction(client)
        return processingActivity(client, config)
      })
    },
  }
}
