import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import {
  schemas,
  type BulkEditDto,
  type InstructionEditDto,
  type IssueDispositionDto,
  type RestructureDto,
} from '@invimport/contracts'
import { pathId, commandKey } from '#/api/request.ts'
import { bootstrap } from '#/config.ts'
import { fail } from '#/capture/model.ts'
import type { ManualConfig } from '#/review/authority.service.ts'
import { operatorReviewService } from './operator-review.service.ts'
import { deliverInstructions } from '#/agents/instructions.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { routeIdContext } from '#/errors/foreign.ts'
import { log } from '#/events/log.ts'
import { answerRefusals } from '#/api/errors.ts'

/** Refusals that reading the review again settles. */
const REFRESHED = new Set(['revision_conflict', 'region_changed', 'instructions_changed'])

const answerRefusal = answerRefusals({
  message: (code) => {
    if (code === 'payload_conflict') {
      return 'This request key was already used for a different command.'
    }
    if (code === 'region_changed') {
      return 'The lot’s observations or their photos changed since. Nothing was applied.'
    }
    if (code === 'instructions_changed') {
      return 'Other instructions were saved first. Yours have not been saved.'
    }
    return code === 'revision_conflict'
      ? 'Another client saved first. Your unsaved input has not been applied.'
      : 'This review command could not be accepted; inspect the current review state.'
  },
  recovery: (code) => {
    if (code === 'payload_conflict') {
      return 'none'
    }
    return REFRESHED.has(code) ? 'refresh' : 'review'
  },
  wrap: (cause, request) =>
    new OperatorReviewFailed('operator_review_failed', { cause, context: routeIdContext(request) }),
})

/** An unexpected failure inside Operator Review's routes; the original error is its cause. */
class OperatorReviewFailed extends IntakeError {
  readonly code = 'operator_review_failed'
}

/** Operator review routes share the manual scope's setup guard; no target writes happen here. */
export function registerOperatorReview(app: FastifyInstance, pool: Pool, config: ManualConfig) {
  const repository = operatorReviewService(pool, config)
  const configured = bootstrap(config).status === 'configured'
  app.register(async (scope) => {
    scope.addHook('preHandler', async () => {
      if (!configured) {
        fail('setup_required', 503)
      }
    })
    scope.setErrorHandler(answerRefusal)

    scope.get(
      '/api/v1/batches/:id/operator-review',
      { schema: { response: { 200: schemas.OperatorReview } } },
      (request) => repository.read(pathId(request)),
    )

    scope.post<{ Body: IssueDispositionDto }>(
      '/api/v1/batches/:id/issue-dispositions',
      { schema: { body: schemas.IssueDisposition, response: { 200: schemas.OperatorReview } } },
      (request) => repository.dismiss(pathId(request), commandKey(request), request.body),
    )

    scope.post<{ Body: BulkEditDto }>(
      '/api/v1/batches/:id/bulk-edits',
      { schema: { body: schemas.BulkEdit, response: { 200: schemas.BulkEditResult } } },
      (request) => repository.bulkEdit(pathId(request), commandKey(request), request.body),
    )

    scope.post<{ Body: RestructureDto }>(
      '/api/v1/batches/:id/restructures',
      { schema: { body: schemas.Restructure, response: { 200: schemas.RestructureResult } } },
      (request) => repository.restructure(pathId(request), commandKey(request), request.body),
    )

    scope.post<{ Body: InstructionEditDto }>(
      '/api/v1/batches/:id/instructions',
      { schema: { body: schemas.InstructionEdit, response: { 200: schemas.OperatorReview } } },
      async (request) => {
        const id = pathId(request)
        const review = await repository.instruct(id, commandKey(request), request.body)
        // Best effort once saved, so Capture's autosave reaches the agents too; Processing
        // sends again through the delivery route to report it and retry.
        await deliverInstructions(pool, config, id).catch((error: unknown) => {
          log.warn({ event: 'operator_review_delivery_failed', error })
        })
        return review
      },
    )
  })
}
