import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, eq, sql } from 'drizzle-orm'
import {
  validate,
  type CaptureEditDto,
  type ProcessingAnswerDto,
  type ProcessingAnswerV1Dto,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import {
  processingAnswers,
  processingAttempts,
  processingDependencies,
  processingInputs,
  processingQuestions,
  processingJobs,
} from './schema.ts'
import { appendEvent, idempotent } from '#/db/authority.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { LockCapture } from './capture.ts'
import { channelToken, createAttempt, type ProcessingConfig } from './attempts.ts'
import { commandScope, lockLane } from './scope.ts'
import { fail, unseal, sealed, decodeProcessingInput } from './model.ts'
import { lockProcessingAttempt, requireLotJob } from './state.ts'
import { loadRetainedQuestionSpec } from './retained.ts'
import { continueDependentJobs, continuationSubjectIds } from './continuations.ts'
import { answerSessionQuestion } from './session-answers.ts'
import { isSessionProfile } from './session-policy.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import { decodeMediaInputs } from '#/media/inputs.service.ts'
import { reserveProcessingMedia, reservedMediaFor } from './media.ts'
import { loadProcessingAuthority, processingInputIsCurrent } from './authority.ts'
import { processingDependencyStatus } from './dependencies.ts'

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
  const answers = await executeDatabaseQuery(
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
          eq(processingQuestions.id, questionId),
          eq(processingAnswers.actorId, config.actorId),
        ),
      ),
  )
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
  const references = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ jobId: processingQuestions.jobId })
      .from(processingQuestions)
      .where(and(eq(processingQuestions.batchId, batchId), eq(processingQuestions.id, questionId))),
  )
  const reference = references[0] ?? fail('question_not_found', 404)
  const { job, attempt } = await lockProcessingAttempt(client, reference.jobId, input.attempt_id)
  const questions = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: processingQuestions.id,
        job_id: processingQuestions.jobId,
        attempt_id: processingQuestions.attemptId,
        input_id: processingQuestions.inputId,
        revision: sql<string>`${processingQuestions.revision}::text`,
        state: processingQuestions.state,
        spec_bytes: processingQuestions.specBytes,
        spec_digest: processingQuestions.specDigest,
      })
      .from(processingQuestions)
      .where(and(eq(processingQuestions.batchId, batchId), eq(processingQuestions.id, questionId)))
      .for('update'),
  )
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
  const inputs = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        manifestBytes: processingInputs.manifestBytes,
        manifestDigest: processingInputs.manifestDigest,
        captureRevision: processingInputs.captureRevision,
      })
      .from(processingInputs)
      .where(eq(processingInputs.id, question.input_id)),
  )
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
      const answered = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ profileId: processingAttempts.profileId })
          .from(processingAttempts)
          .where(
            and(
              eq(processingAttempts.batchId, batchId),
              eq(processingAttempts.id, input.attempt_id),
            ),
          ),
      )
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

      const dependencyRows = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ dependencyAttemptId: processingDependencies.dependencyAttemptId })
          .from(processingDependencies)
          .where(eq(processingDependencies.attemptId, attempt.id))
          .orderBy(processingDependencies.dependencyAttemptId),
      )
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

      await executeDatabaseQuery(
        queryDatabase(client).insert(processingAnswers).values({
          id: answerId,
          jobId: job.id,
          questionId,
          actorId: config.actorId,
          valueBytes: value.bytes,
          valueDigest: value.digest,
          continuationAttemptId: continuation.attemptId,
        }),
      )
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(processingQuestions)
          .set({ state: 'answered', revision: sql`${processingQuestions.revision}+1` })
          .where(eq(processingQuestions.id, questionId)),
      )
      await executeDatabaseQuery(
        queryDatabase(client)
          .update(processingJobs)
          .set({
            currentAttemptId: continuation.attemptId,
            state: 'queued',
            revision: sql`${processingJobs.revision}+1`,
          })
          .where(eq(processingJobs.id, job.id)),
      )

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
