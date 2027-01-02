import { clock } from '#/time/clock.ts'
import { routeIdContext } from '#/errors/foreign.ts'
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
import { isPk } from '#/inventory/read-replies.ts'
import type { ObservedPartIdentity } from '#/inventory/part-identity.ts'
import { captureService, type CaptureHooks } from './capture.service.ts'
import { CaptureFailed, fail } from './model.ts'
import { isCatalogueModel, type CatalogueReader } from './catalogue.ts'
import type { CategoryMappingsRead } from './category-mappings.ts'
import { requireCurrentTargetContext } from './target-context.service.ts'
import { answerRefusals } from '#/api/errors.ts'

export type CaptureReadOperation = CaptureObserveDto & { includeTags?: true }
export type CaptureRead = (operation: CaptureReadOperation) => Promise<{
  label: string
  mapping?: InventoryMappingDto
  /** A category's or location's place in InvenTree's tree; for a category, whether it only holds others. */
  path?: string
  structural?: boolean
  partIdentity?: ObservedPartIdentity
  /** What a parameter template restricts its values to, when InvenTree said. */
  templateValues?: TemplateValues
}>

const catalogueModel = (request: FastifyRequest): CatalogueModelDto => {
  const { model } = request.params as { model: string }
  if (!isCatalogueModel(model)) {
    fail('invalid_catalogue_model', 400)
  }
  return model
}

/** Refusals of an edit made on what the batch no longer shows. */
const REFUSALS: Record<string, string> = {
  revision_conflict: 'Another client saved first. Your unsaved input has not been applied.',
  setting_changed: 'A setting was changed by another save first. Nothing was saved.',
  region_changed: 'The region or its photos changed after it was chosen. Nothing was saved.',
  proposal_changed: 'What is proposed changed after it was shown. Nothing was saved.',
  proposed_values_unavailable: 'What is proposed can’t be read now. Nothing was saved.',
}

const categoryPk = (request: FastifyRequest): string => {
  const { category_pk: pk } = request.params as { category_pk: string }
  if (!isPk(pk)) {
    fail('invalid_category', 400)
  }
  return pk
}

/** Explicit registration: no connections, discovery, identity provisioning or target writes. */
export function registerCapture(
  app: FastifyInstance,
  pool: Pool,
  config: DevConfig,
  read?: CaptureRead,
  catalogue?: CatalogueReader,
  hooks?: CaptureHooks,
  mappings?: CategoryMappingsRead,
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
  async function authorizeCatalogue<Reader>(
    id: string,
    reader: Reader | undefined,
  ): Promise<Reader> {
    const saved = await repo.read(id)
    if (saved.archived) {
      fail('batch_archived', 409)
    }
    await requireCurrentTargetContext(pool, config)
    if (!reader) {
      fail('catalogue_unavailable', 503)
    }
    return reader
  }

  app.register(async (scope) => {
    scope.addHook('preHandler', async () => {
      if (!configured) {
        fail('setup_required', 503)
      }
    })
    scope.setErrorHandler(
      answerRefusals({
        message: (code) => REFUSALS[code] ?? 'Capture request could not be accepted.',
        recovery: (code) => (code in REFUSALS ? 'refresh' : 'none'),
        wrap: (cause, request) =>
          new CaptureFailed('capture_failed', { cause, context: routeIdContext(request) }),
      }),
    )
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
        const reader = await authorizeCatalogue(pathId(req), catalogue)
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
        const reader = await authorizeCatalogue(pathId(req), catalogue)
        const result = await reader.candidates(model)
        await requireCurrentTargetContext(pool, config)
        return result
      },
    )
    scope.get(
      '/api/v1/batches/:id/categories/:category_pk/mappings',
      { schema: { response: { 200: schemas.CategoryMappings } } },
      async (req) => {
        const category = categoryPk(req)
        const read = await authorizeCatalogue(pathId(req), mappings)
        const result = await read(category)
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
