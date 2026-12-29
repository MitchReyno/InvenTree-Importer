import { clock } from '#/time/clock.ts'
import { routeIdContext, wrapForeign } from '#/errors/foreign.ts'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import {
  schemas,
  type CatalogueModelDto,
  validate,
  type CaptureEditDto,
  type CaptureListQueryDto,
  type FieldAnswerDto,
  type CaptureObserveDto,
  type InventoryMappingDto,
  type BatchDefaultsUpdateDto,
} from '@invimport/contracts'
import {
  readBatchDefaults,
  resolveCreationDefaults,
  saveBatchDefaults,
} from './batch-defaults.service.ts'
import { pathId, commandKey } from '#/api/request.ts'
import { bootstrap, type DevConfig } from '#/config.ts'
import type { TemplateValues } from '#/inventory/parameter-values.ts'
import { captureService, type CaptureHooks } from './capture.service.ts'
import {
  CaptureError,
  CaptureFailed,
  FieldQuestionChangedError,
  ManufacturerAmbiguousError,
  fail,
} from './model.ts'
import type { CatalogueReader } from './catalogue.ts'
import { requireCurrentTargetContext } from './target-context.service.ts'

export type CaptureReadOperation = CaptureObserveDto & { includeTags?: true }
export type CaptureRead = (operation: CaptureReadOperation) => Promise<{
  label: string
  mapping?: InventoryMappingDto
  /** A category's place in InvenTree's tree, and whether it holds only subcategories. */
  path?: string
  structural?: boolean
  partIdentity?: { category_id: string; tags?: string[] }
  /** What a parameter template restricts its values to, when InvenTree said. */
  templateValues?: TemplateValues
}>

const catalogueModel = (request: FastifyRequest): CatalogueModelDto => {
  const model = (request.params as { model: string }).model
  if (model !== 'location' && model !== 'supplier' && model !== 'category') {
    fail('invalid_catalogue_model', 400)
  }
  return model
}

/** Explicit registration: no connections, discovery, identity provisioning or target writes. */
export function registerCapture(
  app: FastifyInstance,
  pool: Pool,
  config: DevConfig,
  read?: CaptureRead,
  catalogue?: CatalogueReader,
  hooks?: CaptureHooks,
) {
  const repo = captureService(pool, config, hooks)
  const configured = bootstrap(config).status === 'configured'

  async function currentCatalogue(): Promise<CatalogueReader> {
    await requireCurrentTargetContext(pool, config)
    if (!catalogue) {
      fail('catalogue_unavailable', 503)
    }
    return catalogue
  }

  /** Scope, archive and target-context checks all precede any catalogue traffic. */
  async function authorizeCatalogue(id: string): Promise<CatalogueReader> {
    const saved = await repo.read(id)
    if (saved.archived) {
      fail('batch_archived', 409)
    }
    await requireCurrentTargetContext(pool, config)
    if (!catalogue) {
      fail('catalogue_unavailable', 503)
    }
    return catalogue
  }

  app.register(async (scope) => {
    scope.addHook('preHandler', async () => {
      if (!configured) {
        fail('setup_required', 503)
      }
    })
    scope.setErrorHandler((error, req, reply) => {
      const conflict = error instanceof Error && error.message === 'payload_conflict'
      if (!(error instanceof CaptureError) && !conflict) {
        throw wrapForeign(
          error,
          (cause) => new CaptureFailed('capture_failed', { cause, context: routeIdContext(req) }),
        )
      }
      const code = conflict ? 'payload_conflict' : (error as CaptureError).code
      reply.code(conflict ? 409 : (error as CaptureError).statusCode).send({
        code,
        message:
          code === 'revision_conflict'
            ? 'Another client saved first. Your unsaved input has not been applied.'
            : 'Capture request could not be accepted.',
        recovery: code === 'revision_conflict' ? 'refresh' : 'none',
        correlation_id: req.id,
        ...(error instanceof CaptureError && error.fields ? { fields: error.fields } : {}),
        ...(error instanceof FieldQuestionChangedError ? { questions: error.questions } : {}),
        ...(error instanceof ManufacturerAmbiguousError ? { companies: error.companies } : {}),
      })
    })
    scope.get<{ Querystring: CaptureListQueryDto }>(
      '/api/v1/batches',
      { schema: { querystring: schemas.CaptureListQuery, response: { 200: schemas.CaptureList } } },
      (req) => repo.list(req.query),
    )
    scope.get(
      '/api/v1/batches/:id',
      { schema: { response: { 200: schemas.CaptureSnapshot } } },
      (req) => repo.read(pathId(req)),
    )
    scope.post<{ Body: { title: string; note: string } }>(
      '/api/v1/batches',
      { schema: { body: schemas.BatchCreate, response: { 201: schemas.CaptureSnapshot } } },
      async (req, reply) => {
        // A bad key or a replay never reaches InvenTree for the defaults.
        const key = commandKey(req)
        const retained = await repo.retainedCreate(key, req.body)
        if (retained) {
          return reply.code(201).send(retained)
        }
        const defaults = await resolveCreationDefaults(pool, config, catalogue)
        return reply.code(201).send(await repo.create(key, req.body, defaults))
      },
    )
    scope.get(
      '/api/v1/batch-defaults',
      { schema: { response: { 200: schemas.BatchDefaults } } },
      () => readBatchDefaults(pool, config, catalogue),
    )
    scope.put<{ Body: BatchDefaultsUpdateDto }>(
      '/api/v1/batch-defaults',
      { schema: { body: schemas.BatchDefaultsUpdate, response: { 200: schemas.BatchDefaults } } },
      (req) => saveBatchDefaults(pool, config, req.body, catalogue),
    )
    // Batch-free pickers for Settings, with the same reads and bounds as a batch's pickers.
    scope.get<{ Querystring: { q: string } }>(
      '/api/v1/catalogue/:model',
      {
        schema: { querystring: schemas.CatalogueQuery, response: { 200: schemas.CatalogueSearch } },
      },
      async (req) => {
        const model = catalogueModel(req)
        const reader = await currentCatalogue()
        const result = await reader.search(model, req.query.q)
        await requireCurrentTargetContext(pool, config)
        return result
      },
    )
    scope.get(
      '/api/v1/catalogue/:model/candidates',
      { schema: { response: { 200: schemas.CatalogueCandidates } } },
      async (req) => {
        const model = catalogueModel(req)
        const reader = await currentCatalogue()
        const result = await reader.candidates(model)
        await requireCurrentTargetContext(pool, config)
        return result
      },
    )
    scope.post<{ Body: CaptureEditDto }>(
      '/api/v1/batches/:id/edits',
      { schema: { body: schemas.CaptureEdit, response: { 200: schemas.CaptureSnapshot } } },
      (req) => repo.edit(pathId(req), commandKey(req), req.body),
    )
    scope.post<{ Body: FieldAnswerDto }>(
      '/api/v1/batches/:id/field-answers',
      { schema: { body: schemas.FieldAnswer, response: { 200: schemas.CaptureSnapshot } } },
      (req) => repo.answerField(pathId(req), commandKey(req), req.body),
    )
    scope.get<{ Querystring: { q: string } }>(
      '/api/v1/batches/:id/catalogue/:model',
      {
        schema: { querystring: schemas.CatalogueQuery, response: { 200: schemas.CatalogueSearch } },
      },
      async (req) => {
        const model = catalogueModel(req)
        const reader = await authorizeCatalogue(pathId(req))
        const result = await reader.search(model, req.query.q)
        await requireCurrentTargetContext(pool, config)
        return result
      },
    )
    scope.get(
      '/api/v1/batches/:id/catalogue/:model/candidates',
      { schema: { response: { 200: schemas.CatalogueCandidates } } },
      async (req) => {
        const model = catalogueModel(req)
        const reader = await authorizeCatalogue(pathId(req))
        const result = await reader.candidates(model)
        await requireCurrentTargetContext(pool, config)
        return result
      },
    )
    scope.post<{ Body: CaptureObserveDto }>(
      '/api/v1/batches/:id/observations',
      { schema: { body: schemas.CaptureObserve, response: { 201: schemas.CaptureObservation } } },
      async (req, reply) => {
        const id = pathId(req)
        const key = commandKey(req)
        const saved = await repo.read(id) // Authorize before target traffic, not just before saving the result.
        if (saved.archived) {
          fail('batch_archived', 409)
        }
        if (!read) {
          fail('inventory_read_unavailable', 503)
        }
        // A proposal named the record in its target context: confirming it in another is refused.
        const { target_context_id: proposedIn, ...wanted } = req.body
        if (proposedIn !== undefined) {
          if (proposedIn !== config.targetContextId) {
            fail('target_context_changed', 409)
          }
          await requireCurrentTargetContext(pool, config)
        }
        const observed = await read(wanted)
        if (proposedIn !== undefined) {
          await requireCurrentTargetContext(pool, config)
        }
        const value = {
          id: randomUUID(),
          ...wanted,
          label: observed.label,
          ...(observed.mapping ? { mapping: observed.mapping } : {}),
          ...(observed.path ? { path: observed.path } : {}),
          ...(observed.structural === undefined ? {} : { structural: observed.structural }),
          target_context_id: config.targetContextId,
          observed_at: clock.wallNow().toISOString(),
        }
        validate('CaptureObservation', value)
        return reply.code(201).send(await repo.observe(id, key, value))
      },
    )
  })
}
