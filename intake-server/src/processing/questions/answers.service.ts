import type { Pool, PoolClient } from 'pg'
import { validate, type ProcessingAnswerDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { idempotent } from '#/db/authority.ts'
import { scopedBatchInTransaction } from '#/capture/capture.service.ts'
import type { LockCapture } from '#/processing/capture.ts'
import { channelToken, type ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { commandScope } from '#/processing/scope.service.ts'
import { fail, unseal, sealed } from '#/processing/model.ts'
import { answerSessionQuestion } from '#/processing/sessions/session-answers.service.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { selectActorAnswer } from './answers.repository.ts'

async function adoptRetainedAnswer(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  questionId: string,
  input: ProcessingAnswerDto,
) {
  const answers = await selectActorAnswer(client, batchId, questionId, config.actorId)
  const answer = answers[0]
  if (!answer) {
    return null
  }

  unseal(answer.valueBytes, answer.valueDigest)
  const expected = sealed({ ...input, question_id: questionId })
  if (!answer.valueBytes.equals(expected.bytes)) {
    fail('payload_conflict')
  }

  return {
    answer_id: answer.id,
    question_id: questionId,
    attempt_id: answer.continuationAttemptId,
    capture_revision: (answer.answerRevision ?? answer.captureRevision).toString(),
    command_id: answer.commandId,
  }
}

/** The human edit and the session's answer are one caller-owned transaction, with events published last. */
export async function answerQuestion(
  pool: Pool,
  config: ProcessingConfig,
  lockCapture: LockCapture,
  batchId: string,
  questionId: string,
  key: string,
  input: ProcessingAnswerDto,
) {
  validate('ProcessingAnswer', input)
  channelToken(config, input.attempt_id)
  const scope = commandScope(config, 'processing_answer', `${batchId}:${questionId}`, key)

  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    return idempotent(client, scope, input, async () => {
      // Serialize different keys before inspecting a previous answer, including after lost COMMIT ACK.
      await scopedBatchInTransaction(client, config, batchId, true)
      const originalReceipt = await adoptRetainedAnswer(client, config, batchId, questionId, input)
      if (originalReceipt) {
        return originalReceipt
      }
      const capture = await lockCapture(client, config, batchId, input.expected_capture_revision)
      return answerSessionQuestion(client, config, capture, batchId, questionId, input)
    })
  })
}
