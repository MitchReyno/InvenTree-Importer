import { forReadLevel } from '#/api/read-level.ts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import {
  Id,
  schemas,
  type FlagResolutionDto,
  type ProcessingStartDto,
  type ProcessingAnswerDto,
  type ProcessingCancellationDto,
  type SessionInboxSubmissionDto,
  type SessionReplacementDto,
} from '@invimport/contracts'
import { commandKey } from '#/api/request.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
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
import { CaptureError } from '#/capture/model.ts'
import { CommandPayloadConflict } from '#/db/authority.ts'

function id(request: FastifyRequest, field = 'id') {
  const value = (request.params as Record<string, string>)[field]
  if (!value || !new RegExp(Id.pattern!).test(value)) {
    fail('invalid_id', 400)
  }
  return value
}

/** Explicit protected browser routes; no runner channel, worker startup or inference. */
function processingRefusalMessage(code: string) {
  if (code === 'stale_question') {
    return 'This question is no longer current. Your unsaved answer has been kept.'
  }
  if (code === 'update_required') {
    return UPDATE_REQUIRED_MESSAGE
  }
  return 'Processing request could not be accepted.'
}

export function registerProcessing(
  app: FastifyInstance,
  pool: Pool,
  config: ProcessingConfig,
  lockCapture: LockCapture,
) {
  const repository = processingService(pool, config, lockCapture)
  app.register(async (scope) => {
    // CaptureError stays accepted: the shared api/request.ts parsers throw it on these routes.
    scope.setErrorHandler((error, request, reply) => {
      const conflict = error instanceof CommandPayloadConflict
      // Only operator chat lets an outdated write through, to replay an exact receipt. Any
      // failure, a body of another build's shape included, is not one, so the tab must reload.
      const outdated =
        request.method === 'POST' && replaysReceipts(request.url) && outdatedWrite(request)
      if (
        !outdated &&
        !(error instanceof ProcessingError) &&
        !(error instanceof CaptureError) &&
        !conflict
      ) {
        throw error
      }
      const code = outdated
        ? 'update_required'
        : conflict
          ? 'payload_conflict'
          : (error as ProcessingError).code
      if (code === 'update_required') {
        markUpdateRequired(reply)
      }
      reply.code(outdated || conflict ? 409 : (error as ProcessingError).statusCode).send({
        code,
        message: processingRefusalMessage(code),
        recovery: [
          'stale_question',
          'revision_conflict',
          'stale_attempt',
          'update_required',
        ].includes(code)
          ? 'refresh'
          : 'none',
        correlation_id: request.id,
        ...(!outdated && error instanceof ProcessingError && error.stepId
          ? { step_id: error.stepId }
          : {}),
      })
    })
    registerMatchRoutes(scope, pool, config)
    scope.get(
      '/api/v1/processing-activity',
      { schema: { response: { 200: schemas.ProcessingActivity } } },
      async (request) => forReadLevel(request.headers, await repository.activity()),
    )
    scope.get(
      '/api/v1/batches/:id/processing',
      { schema: { response: { 200: schemas.ProcessingSnapshot } } },
      async (request) => forReadLevel(request.headers, await repository.read(id(request))),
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
      async (request) =>
        forReadLevel(
          request.headers,
          await readBatchActivity(
            pool,
            config,
            id(request),
            request.query.limit === undefined ? undefined : Number(request.query.limit),
          ),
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
      async (request) =>
        forReadLevel(
          request.headers,
          await readSessionHistory(pool, config, id(request), id(request, 'jobId'), {
            before: request.query.before,
            attemptId: request.query.attempt_id,
          }),
        ),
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
    scope.post<{ Body: SessionInboxSubmissionDto }>(
      '/api/v1/batches/:id/processing/:jobId/inbox',
      {
        schema: {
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
          receiptOnly: outdatedWrite(request),
          ...(request.body.attempt_id ? { attemptId: request.body.attempt_id } : {}),
        }),
    )
  })
}
