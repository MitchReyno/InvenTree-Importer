import { IntakeError } from '#/errors/intake-error.ts'
import { routeIdContext, wrapForeign } from '#/errors/foreign.ts'
import { readPreparationIssues } from './preparation/preparation-issues.service.ts'
import type { ManualAttachmentRead } from './part-attachments.service.ts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import {
  schemas,
  type CaptureListQueryDto,
  type ManualRunCommandDto,
  type ManualPrepareScopeDto,
  type ManualScopeDto,
} from '@invimport/contracts'
import { pathId, commandKey } from '#/api/request.ts'
import { bootstrap } from '#/config.ts'
import { CaptureError, fail } from '#/capture/model.ts'
import type { CaptureRead } from '#/capture/routes.ts'
import type { ApprovalInput } from './approve-preparation.service.ts'
import type { ManualConfig } from './authority.service.ts'
import { manualService } from './manual.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { MatchGateDeps } from './match/match-gate.service.ts'
import { recordsConfirmedFills } from './stage-plan.service.ts'
import { inboxIdentityProjection, inboxProjection } from '#/inbox/projection.service.ts'
import {
  fieldQuestionMemory,
  type FieldQuestionMemory,
} from '#/processing/field-question-memory.ts'
import { unreadableBatches, type UnreadableBatches } from '#/processing/unreadable-batches.ts'
import { registerOperatorReview } from '#/operator-review/routes.ts'

const safeCodes = new Set([
  'payload_conflict',
  'source_reserved',
  'source_history_unsettled',
  'original_contribution_already_approved',
  'create_not_recoverable',
  'retained_bytes_corrupt',
  'deployment_binding_mismatch',
  'original_source_authority_missing',
  'run_authority_missing',
  'command_authority_mismatch',
])

/** An unexpected failure inside Review's routes; the original error is its cause. */
class ReviewFailed extends IntakeError {
  readonly code = 'review_failed'
}

export function registerManual(
  app: FastifyInstance,
  pool: Pool,
  config: ManualConfig,
  read: CaptureRead | undefined,
  attachmentRead: ManualAttachmentRead | undefined,
  processing: ProcessingConfig,
  /**
   * Match's InvenTree reads, for the validation preparation runs before approval, its purchase
   * order reads, and the reader of the operator's confirmed key-parameter fills.
   */
  match: Pick<MatchGateDeps, 'reader' | 'orders' | 'confirmedFills'>,
  /**
   * What a new approval, start or recovery must pass first in sign-in mode. Development-key mode
   * says `undefined`, so forgetting it doesn't compile.
   */
  requireFreshAccess: ((request: FastifyRequest) => Promise<void>) | undefined,
  /** The field-question counts the inbox shares with the header. */
  fieldQuestions: FieldQuestionMemory = fieldQuestionMemory(),
  /** The batches either read has left out as unreadable, so each is logged once. */
  unreadable: UnreadableBatches = unreadableBatches(),
) {
  const freshAccess = (request: FastifyRequest) =>
    requireFreshAccess && (() => requireFreshAccess(request))

  const repository = manualService(pool, config, read, attachmentRead, {
    processing,
    reader: match.reader,
    orders: match.orders,
    confirmedFills: match.confirmedFills ?? recordsConfirmedFills(config),
  })
  const configured = bootstrap(config).status === 'configured'
  registerOperatorReview(app, pool, config)
  app.register(async (scope) => {
    scope.addHook('preHandler', async () => {
      if (!configured) {
        fail('setup_required', 503)
      }
    })
    scope.setErrorHandler((error, request, reply) => {
      const known = error instanceof CaptureError
      const code = error instanceof Error ? error.message : ''
      if (!known && !safeCodes.has(code)) {
        throw wrapForeign(
          error,
          (cause) => new ReviewFailed('review_failed', { cause, context: routeIdContext(request) }),
        )
      }
      reply.code(known ? error.statusCode : 409).send({
        code: known ? error.code : code,
        message:
          code === 'revision_conflict'
            ? 'Saved state changed. Refresh before submitting this command.'
            : 'This manual command could not be accepted; inspect current review or original-run results.',
        recovery: code === 'revision_conflict' ? 'refresh' : 'review',
        correlation_id: request.id,
      })
    })
    scope.get<{ Querystring: CaptureListQueryDto }>(
      '/api/v1/inbox',
      { schema: { querystring: schemas.CaptureListQuery, response: { 200: schemas.InboxList } } },
      (request) =>
        inboxProjection(pool, config, request.query, processing, fieldQuestions, unreadable),
    )
    scope.get<{ Querystring: CaptureListQueryDto }>(
      '/api/v1/inbox/identities',
      { schema: { querystring: schemas.CaptureListQuery, response: { 200: schemas.CaptureList } } },
      (request) => inboxIdentityProjection(pool, config, request.query),
    )
    scope.get('/api/v1/activity', { schema: { response: { 200: schemas.ManualActivity } } }, () =>
      repository.activity(),
    )
    scope.get(
      '/api/v1/batches/:id/manual',
      { schema: { response: { 200: schemas.ManualWorkspace } } },
      (request) => repository.workspace(pathId(request)),
    )
    // Read only when Records asks, since it waits on InvenTree.
    scope.get(
      '/api/v1/batches/:id/lots/:lot_id/bought-as',
      { schema: { response: { 200: schemas.LotBoughtAs } } },
      (request) => repository.boughtAs(pathId(request), pathId(request, 'lot_id')),
    )
    scope.post<{ Body: ManualScopeDto }>(
      '/api/v1/batches/:id/reviews',
      { schema: { body: schemas.ManualScope, response: { 200: schemas.ManualReviewResult } } },
      (request) => repository.review(pathId(request), commandKey(request), request.body),
    )
    scope.post<{ Body: ManualPrepareScopeDto }>(
      '/api/v1/batches/:id/preparations',
      {
        schema: {
          body: schemas.ManualPrepareScope,
          response: { 200: schemas.ManualPreparationResult },
        },
      },
      (request) => repository.prepare(pathId(request), commandKey(request), request.body),
    )
    scope.post<{ Body: ApprovalInput }>(
      '/api/v1/preparations/:id/approvals',
      { schema: { body: schemas.Approval, response: { 200: schemas.ManualAccepted } } },
      (request) => {
        if (pathId(request) !== request.body.preparation_id) {
          fail('approval_binding_mismatch', 409)
        }
        return repository.approve(commandKey(request), request.body, freshAccess(request))
      },
    )
    scope.get(
      '/api/v1/preparation-issue-pages/:id',
      { schema: { response: { 200: schemas.PreparationIssuePage } } },
      (request) => readPreparationIssues(pool, config, pathId(request)),
    )
    scope.get(
      '/api/v1/preparations/:id/tree',
      { schema: { response: { 200: schemas.PreparationTree } } },
      (request) => repository.tree(pathId(request)),
    )
    scope.get('/api/v1/runs/:id', { schema: { response: { 200: schemas.ManualRun } } }, (request) =>
      repository.run(pathId(request)),
    )

    const recordFiles = (request: FastifyRequest<{ Body: ManualRunCommandDto }>) => ({
      runId: pathId(request),
      key: commandKey(request),
      input: request.body,
    })

    const runCommand = {
      schema: { body: schemas.ManualRunCommand, response: { 200: schemas.ManualAccepted } },
    }
    scope.post<{ Body: ManualRunCommandDto }>(
      '/api/v1/runs/:id/attach-record-files',
      runCommand,
      (request) => repository.attachRecordFiles(recordFiles(request), freshAccess(request)),
    )
    scope.post<{ Body: ManualRunCommandDto }>(
      '/api/v1/runs/:id/stop-record-files',
      runCommand,
      (request) => repository.stopRecordFiles(recordFiles(request)),
    )
    for (const action of ['start', 'cancel', 'recover'] as const) {
      scope.post<{
        Body: {
          expected_run_revision: string
          operation_keys?: string[]
          attachment_keys?: string[]
        }
      }>(
        `/api/v1/runs/:id/${action}`,
        {
          schema: {
            body: action === 'recover' ? schemas.ManualRecoveryCommand : schemas.ManualRunCommand,
            response: { 200: schemas.ManualAccepted },
          },
        },
        (request) =>
          repository.command(
            pathId(request),
            commandKey(request),
            request.body,
            action,
            freshAccess(request),
          ),
      )
    }
  })
}
