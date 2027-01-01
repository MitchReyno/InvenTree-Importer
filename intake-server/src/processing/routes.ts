import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import {
  Id,
  schemas,
  type FlagResolutionDto,
  type ProcessingStartDto,
  type ProcessingAnswerDto,
  type ProcessingCancellationDto,
  type SessionInboxQueryDto,
  type SessionInboxSubmissionDto,
  type SessionReplacementDto,
} from '@invimport/contracts'
import { commandKey } from '#/api/request.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import { submitSessionInbox, type AskSource } from '#/agents/tools/inbox.service.ts'
import { readSessionBrief, readSessionHistory } from '#/agents/tools/history.service.ts'
import { readBatchActivity } from '#/agents/tools/activity.service.ts'
import { readImagesReview } from './images-review.service.ts'
import type { LockCapture } from './capture.ts'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { processingService } from './processing.service.ts'
import { registerMatchRoutes } from './match/routes.ts'
import {
  outdatedWrite,
  markUpdateRequired,
  replaysReceipts,
  UPDATE_REQUIRED_MESSAGE,
} from '#/api/client-level.ts'
import { fail, ProcessingError } from './model.ts'
import { answerRefusals } from '#/api/errors.ts'
import { Refusal } from '#/errors/refusal.ts'

function id(request: FastifyRequest, field = 'id') {
  const value = (request.params as Record<string, string>)[field]
  if (!value || !new RegExp(Id.pattern!).test(value)) {
    fail('invalid_id', 400)
  }
  return value
}

/**
 * The lots and Parts a batch's record is about, in the caller's transaction, or null when the batch
 * is past that Capture revision or has no such record.
 */
export type RecordSubjects = (
  client: PoolClient,
  batchId: string,
  recordKey: string,
  captureRevision: string,
) => Promise<ReadonlySet<string> | null>

/**
 * Whether a send may only replay its receipt, and for whom. Every page names the session it writes
 * to, so one that doesn't was loaded before they did.
 */
function replayOf(
  request: FastifyRequest<{ Body: SessionInboxSubmissionDto; Querystring: SessionInboxQueryDto }>,
) {
  if (outdatedWrite(request) || request.body.attempt_id === undefined) {
    return { replay: 'outdated' as const }
  }
  return request.query.receipt_only ? { replay: 'receipt' as const } : {}
}

function askSource(
  batchId: string,
  { record_key: recordKey, capture_revision: captureRevision }: SessionInboxQueryDto,
  subjects: RecordSubjects,
): { source?: AskSource } {
  if (recordKey === undefined && captureRevision === undefined) {
    return {}
  }
  if (recordKey === undefined || captureRevision === undefined) {
    fail('invalid_ask_source', 400)
  }
  return {
    source: {
      recordKey,
      captureRevision,
      subjects: (client) => subjects(client, batchId, recordKey, captureRevision),
    },
  }
}

/** Explicit protected browser routes; no runner channel, worker startup or inference. */
function processingRefusalMessage(code: string) {
  if (code === 'stale_question') {
    return 'This question is no longer current. Your unsaved answer has been kept.'
  }
  if (code === 'update_required') {
    return UPDATE_REQUIRED_MESSAGE
  }
  if (code === 'message_not_committed') {
    return 'The server has no record of this message.'
  }
  return 'Processing request could not be accepted.'
}

const REFRESH_RECOVERY = new Set([
  'stale_question',
  'revision_conflict',
  'stale_attempt',
  'ask_source_changed',
  'update_required',
])

const answerRefusal = answerRefusals({
  message: processingRefusalMessage,
  recovery: (code) => (REFRESH_RECOVERY.has(code) ? 'refresh' : 'none'),
})

export function registerProcessing(
  app: FastifyInstance,
  pool: Pool,
  config: ProcessingConfig,
  lockCapture: LockCapture,
  recordSubjects: RecordSubjects,
) {
  const repository = processingService(pool, config, lockCapture)
  app.register(async (scope) => {
    scope.setErrorHandler((error, request, reply) => {
      // Only operator chat lets an outdated write through, to replay an exact receipt. Any
      // failure, a body of another build's shape included, is not one, so the tab must reload.
      const outdated =
        request.method === 'POST' && replaysReceipts(request.url) && outdatedWrite(request)
      const answered = outdated ? new ProcessingError('update_required') : error
      if (answered instanceof Refusal && answered.code === 'update_required') {
        markUpdateRequired(reply)
      }
      answerRefusal(answered, request, reply)
    })
    registerMatchRoutes(scope, pool, config)
    scope.get(
      '/api/v1/processing-activity',
      { schema: { response: { 200: schemas.ProcessingActivity } } },
      () => repository.activity(),
    )
    scope.get(
      '/api/v1/batches/:id/processing',
      { schema: { response: { 200: schemas.ProcessingSnapshot } } },
      (request) => repository.read(id(request)),
    )
    scope.get(
      '/api/v1/batches/:id/field-questions',
      { schema: { response: { 200: schemas.FieldQuestions } } },
      async (request) => repository.fieldQuestions(id(request)),
    )
    scope.get(
      '/api/v1/batches/:id/flags',
      { schema: { response: { 200: schemas.LotFlags } } },
      (request) => repository.flags(id(request)),
    )
    scope.post<{ Body: FlagResolutionDto }>(
      '/api/v1/batches/:id/flags/:flagId/resolution',
      {
        schema: {
          body: schemas.FlagResolution,
          response: { 200: schemas.FlagResolutionReceipt },
        },
      },
      (request) =>
        repository.resolveFlag(
          id(request),
          id(request, 'flagId'),
          commandKey(request),
          request.body,
        ),
    )
    scope.post<{ Body: ProcessingStartDto }>(
      '/api/v1/batches/:id/processing',
      {
        schema: {
          body: schemas.ProcessingStart,
          response: { 202: schemas.ProcessingCommandReceipt },
        },
      },
      async (request, reply) =>
        reply
          .code(202)
          .send(await repository.start(id(request), commandKey(request), request.body)),
    )
    scope.post<{ Body: ProcessingCancellationDto }>(
      '/api/v1/batches/:id/processing/:jobId/cancellation',
      {
        schema: {
          body: schemas.ProcessingCancellation,
          response: { 200: schemas.ProcessingCommandReceipt },
        },
      },
      (request) =>
        repository.cancel(id(request), id(request, 'jobId'), commandKey(request), request.body),
    )
    scope.post<{ Body: ProcessingAnswerDto }>(
      '/api/v1/batches/:id/questions/:questionId/answers',
      {
        schema: {
          body: schemas.ProcessingAnswer,
          response: { 200: schemas.ProcessingAnswerReceipt },
        },
      },
      (request) =>
        repository.answer(
          id(request),
          id(request, 'questionId'),
          commandKey(request),
          request.body,
        ),
    )
    scope.get<{ Querystring: { limit?: string } }>(
      '/api/v1/batches/:id/processing/activity',
      {
        schema: {
          querystring: schemas.BatchActivityQuery,
          response: { 200: schemas.BatchActivity },
        },
      },
      (request) =>
        readBatchActivity(
          pool,
          config,
          id(request),
          request.query.limit === undefined ? undefined : Number(request.query.limit),
        ),
    )
    scope.get<{ Querystring: { before?: string; attempt_id?: string } }>(
      '/api/v1/batches/:id/processing/:jobId/history',
      {
        schema: {
          querystring: schemas.SessionHistoryQuery,
          response: { 200: schemas.SessionHistory },
        },
      },
      (request) =>
        readSessionHistory(pool, config, id(request), id(request, 'jobId'), {
          before: request.query.before,
          attemptId: request.query.attempt_id,
        }),
    )
    scope.get(
      '/api/v1/batches/:id/processing/images',
      { schema: { response: { 200: schemas.ProcessingImagesReview } } },
      (request) => readImagesReview(pool, config, id(request)),
    )
    scope.get(
      '/api/v1/batches/:id/processing/:jobId/attempts/:attemptId/brief',
      { schema: { response: { 200: schemas.SessionHistoryBrief } } },
      (request) =>
        readSessionBrief(pool, config, id(request), id(request, 'jobId'), id(request, 'attemptId')),
    )
    scope.post<{ Body: SessionReplacementDto }>(
      '/api/v1/batches/:id/processing/:jobId/replacement',
      {
        schema: {
          body: schemas.SessionReplacement,
          response: { 202: schemas.ProcessingCommandReceipt },
        },
      },
      async (request, reply) =>
        reply
          .code(202)
          .send(
            await replaceSession(
              pool,
              config,
              id(request),
              id(request, 'jobId'),
              commandKey(request),
              request.body,
            ),
          ),
    )
    scope.post<{ Body: SessionInboxSubmissionDto; Querystring: SessionInboxQueryDto }>(
      '/api/v1/batches/:id/processing/:jobId/inbox',
      {
        schema: {
          querystring: schemas.SessionInboxQuery,
          body: schemas.SessionInboxSubmission,
          response: { 200: schemas.SessionInboxReceipt },
        },
      },
      (request) =>
        submitSessionInbox(pool, {
          binding: config,
          batchId: id(request),
          lineageId: id(request, 'jobId'),
          actorId: config.actorId,
          idempotencyKey: `chat:${request.body.idempotency_key}`,
          kind: 'chat',
          payload: { text: request.body.text },
          ...replayOf(request),
          ...(request.body.attempt_id ? { attemptId: request.body.attempt_id } : {}),
          ...askSource(id(request), request.query, recordSubjects),
        }),
    )
  })
}
