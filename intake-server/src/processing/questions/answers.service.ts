import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  validate,
  type CaptureEditDto,
  type ProcessingAnswerDto,
  type ProcessingAnswerV1Dto,
} from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { LockCapture } from '#/processing/capture.ts'
import {
  channelToken,
  createAttempt,
  type ProcessingConfig,
} from '#/processing/attempts/attempts.service.ts'
import { commandScope, lockLane } from '#/processing/scope.service.ts'
import { fail, unseal, sealed, decodeProcessingInput } from '#/processing/model.ts'
import { lockProcessingAttempt, requireLotJob } from '#/processing/state.service.ts'
import { loadRetainedQuestionSpec } from '#/processing/retained.service.ts'
import {
  continueDependentJobs,
  continuationSubjectIds,
} from '#/processing/continuations.service.ts'
import { answerSessionQuestion } from '#/processing/sessions/session-answers.service.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { reserveProcessingMedia, reservedMediaFor } from '#/processing/media.service.ts'
import {
  loadProcessingAuthority,
  processingInputIsCurrent,
} from '#/processing/authority.service.ts'
import { processingDependencyStatus } from '#/processing/dependencies.service.ts'
import { insertAnswer, selectActorAnswer } from './answers.repository.ts'
import {
  lockBatchQuestion,
  selectQuestionJobId,
  updateQuestionState,
} from './questions.repository.ts'
import { selectInputWithCaptureRevision } from '#/processing/inputs.repository.ts'
import { selectAttemptProfileId } from '#/processing/attempts/attempts.repository.ts'
import { selectAttemptDependencies } from '#/processing/lanes.repository.ts'
import { updateJobContinuationAttempt } from '#/processing/jobs/jobs.repository.ts'

type QuestionRow = {
  id: string
  job_id: string
  attempt_id: string
  input_id: string
  revision: string
  state: 'open' | 'answered' | 'superseded'
  spec_bytes: Buffer
  spec_digest: Buffer
}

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
    // Session answers keep the revision they returned; earlier profiles use the continuation's.
    capture_revision: (answer.answerRevision ?? answer.captureRevision).toString(),
    command_id: answer.commandId,
  }
}

async function lockCurrentQuestion(
  client: PoolClient,
  batchId: string,
  questionId: string,
  input: ProcessingAnswerDto,
) {
  const references = await selectQuestionJobId(client, batchId, questionId)
  const reference = references[0] ?? fail('question_not_found', 404)
  const { job, attempt } = await lockProcessingAttempt(client, reference.jobId, input.attempt_id)
  const questions = await lockBatchQuestion(client, batchId, questionId)
  const question = questions[0]
  const currentQuestion =
    question.state === 'open' &&
    question.revision === input.expected_question_revision &&
    question.attempt_id === input.attempt_id &&
    question.input_id === attempt.input_id
  const waitingAttempt =
    job.current_attempt_id === attempt.id &&
    job.state === 'waiting_for_user' &&
    attempt.state === 'waiting_for_user'

  if (!currentQuestion || !waitingAttempt) {
    fail('stale_question', 412)
  }

  return { job, attempt, question }
}

async function answerEdit(
  client: PoolClient,
  question: QuestionRow,
  input: ProcessingAnswerV1Dto,
  subjectId: string,
  captureRevision: string,
): Promise<CaptureEditDto> {
  const inputs = await selectInputWithCaptureRevision(client, question.input_id)
  const retainedInput = inputs[0]
  decodeProcessingInput(retainedInput.manifestBytes, retainedInput.manifestDigest)
  const matchingInput =
    retainedInput.manifestDigest.toString('hex') === input.input_sha256 &&
    retainedInput.captureRevision.toString() === captureRevision
  if (!matchingInput) {
    fail('stale_question', 412)
  }

  const spec = await loadRetainedQuestionSpec(client, question.id, subjectId)
  validate('ProcessingQuestionSpec', spec)
  if (spec.kind !== input.value.kind || spec.subject_id !== subjectId) {
    fail('invalid_answer', 422)
  }

  if (input.value.kind === 'quantity') {
    return {
      expected_revision: input.expected_capture_revision,
      change: { kind: 'lot', id: subjectId, quantity: { mode: 'set', value: input.value.value } },
    }
  }

  return {
    expected_revision: input.expected_capture_revision,
    change: { kind: 'note', subject_id: subjectId, text: input.value.text },
  }
}

/** Human edit and fresh continuation are one caller-owned transaction, with events published last. */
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
      await captureInTransaction(client, config, batchId, true)
      const originalReceipt = await adoptRetainedAnswer(client, config, batchId, questionId, input)
      if (originalReceipt) {
        return originalReceipt
      }
      const answered = await selectAttemptProfileId(client, batchId, input.attempt_id)
      if (answered[0] && isSessionProfile(answered[0].profileId)) {
        const capture = await lockCapture(client, config, batchId, input.expected_capture_revision)
        return answerSessionQuestion(client, config, capture, batchId, questionId, input)
      }
      // Earlier runner questions have one value; a stepped answer can't be about one of them.
      if (input.schema_version !== 'bench-intake-answer/1') {
        fail('invalid_answer', 422)
      }
      const runnerInput = input

      const capture = await lockCapture(client, config, batchId, input.expected_capture_revision)
      const affectedSubjects = await continuationSubjectIds(client, batchId, input.attempt_id)
      const media = await reserveProcessingMedia(client, config, capture.snapshot, affectedSubjects)
      const authority = await loadProcessingAuthority(client, config, input.attempt_id)
      const questionMedia = reservedMediaFor(media, authority.manifest.subject_id)
      const currentMedia = decodeMediaInputs(
        Buffer.from(questionMedia.manifest, 'utf8'),
        Buffer.from(questionMedia.manifestDigest, 'hex'),
      )
      const dependencyStatus = await processingDependencyStatus(client, config, authority)
      const questionCurrent =
        dependencyStatus.current &&
        dependencyStatus.ready &&
        processingInputIsCurrent(
          authority.manifest,
          capture.snapshot,
          currentMedia,
          config.approvedSourceUrls,
        )
      if (!questionCurrent) {
        fail('stale_question', 412)
      }
      await lockLane(client, config.actorId)
      const current = await lockCurrentQuestion(client, batchId, questionId, input)
      const job = requireLotJob(current.job)
      const { attempt, question } = current
      const edit = await answerEdit(
        client,
        question,
        runnerInput,
        job.subject_id,
        capture.snapshot.revision,
      )
      const snapshot = await capture.apply(edit)

      const dependencyRows = await selectAttemptDependencies(client, attempt.id)
      const dependencies = dependencyRows.map((dependency) => dependency.dependencyAttemptId)
      const answerId = randomUUID()
      const attemptNumber = (BigInt(attempt.number) + 1n).toString()
      const continuation = await createAttempt(
        client,
        config,
        snapshot,
        job,
        attemptNumber,
        dependencies,
        reservedMediaFor(media, job.subject_id),
        attempt.input_id,
        answerId,
      )
      const value = sealed({ ...input, question_id: questionId })

      await insertAnswer(client, {
        id: answerId,
        jobId: job.id,
        questionId,
        actorId: config.actorId,
        valueBytes: value.bytes,
        valueDigest: value.digest,
        continuationAttemptId: continuation.attemptId,
      })
      await updateQuestionState(client, 'answered', questionId)
      await updateJobContinuationAttempt(client, continuation.attemptId, 'queued', job.id)

      await continueDependentJobs(
        client,
        config,
        snapshot,
        attempt.id,
        continuation.attemptId,
        answerId,
        media,
      )

      await capture.publish()
      await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: batchId })
      return {
        answer_id: answerId,
        question_id: questionId,
        attempt_id: continuation.attemptId,
        capture_revision: snapshot.revision,
        command_id: continuation.commandId,
      }
    })
  })
}
