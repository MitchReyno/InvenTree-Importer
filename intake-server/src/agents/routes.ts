import { requestCleanup } from './credential-cleanup.service.ts'
import { readReadiness } from './agent-readiness.service.ts'
import { InvalidAgentPage } from './agent-page.service.ts'
import { forReadLevel } from '#/api/read-level.ts'
import { readSessionFailure } from './failures.ts'
import { readRawOutputList, readRawOutputTurn } from './raw-output-reads.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import {
  Id,
  schemas,
  validationIssues,
  type AgentModelCatalogRefreshDto,
  type AgentPauseUpdateDto,
  type AgentSessionQueryDto,
  type AgentSettingsUpdateDto,
  type ProviderStatusQueryDto,
  validInt64,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { ProcessingError } from '#/processing/model.ts'
import { readAgentSettings, saveAgentSettings } from './settings.ts'
import { listAgentSessions } from './session/sessions.ts'
import { setAllPause, setBatchPause } from './pause.ts'
import { lastSignInFailures } from './sign-in-failures.ts'
import { deliverInstructions } from './instructions.ts'
import { readModelCatalog, refreshModelCatalog } from './model-catalog/api.ts'
import {
  readProviderStatus,
  workerStatusSource,
  type GuestStatusSource,
} from './provider-status.ts'
import { registerCredentialRoutes } from './credential-routes.ts'
import type { CredentialCommandContext } from './credential-commands.ts'
import type { Clock } from '#/time/clock.ts'

/** Refusals a reload of what is saved resolves: a conflict, or a save whose outcome is unknown. */
const RELOAD_RECOVERY = new Set([
  'revision_conflict',
  'save_outcome_unknown',
  'credential_revision_conflict',
  'credential_outcome_unknown',
])

/**
 * `credentials` carries the credential commands' worker client and locks; without it, as in a
 * test that needs none, those routes are not registered.
 */
export function registerAgents(
  app: FastifyInstance,
  pool: Pool,
  config: ProcessingConfig,
  guestStatus: GuestStatusSource = workerStatusSource(pool, config),
  credentials?: Pick<CredentialCommandContext, 'worker' | 'locks'>,
  clock?: Pick<Clock, 'now' | 'wallNow' | 'epochMs'>,
) {
  app.register(async (scope) => {
    scope.setErrorHandler((error, request, reply) => {
      if (!(error instanceof ProcessingError) && !(error instanceof InvalidAgentPage)) {
        throw error
      }
      reply.code(error.statusCode).send({
        code: error.code,
        ...(error instanceof InvalidAgentPage ? { problems: error.problems } : {}),
        message: 'Agent request could not be accepted.',
        recovery: RELOAD_RECOVERY.has(error.code) ? 'refresh' : 'none',
        correlation_id: request.id,
      })
    })
    scope.get(
      '/api/v1/agent-settings',
      { schema: { response: { 200: schemas.AgentSettings } } },
      () => {
        if (clock) {
          requestCleanup(pool, config.profileId, clock)
        }
        return readAgentSettings(pool, config)
      },
    )
    scope.put<{ Body: AgentSettingsUpdateDto }>(
      '/api/v1/agent-settings',
      {
        schema: {
          body: schemas.AgentSettingsUpdate,
          response: { 200: schemas.AgentSettingsSaveResult },
        },
      },
      async (request) => {
        const hostKeys =
          config.profileId === 'native-agent/2' && request.body.page_save
            ? ((await guestStatus(false)).statuses?.hostKeys ?? {})
            : undefined
        const result = await saveAgentSettings(pool, config, request.body, hostKeys)
        if (clock) {
          requestCleanup(pool, config.profileId, clock)
        }
        guestStatus.invalidate?.()
        return result
      },
    )
    scope.get(
      '/api/v1/agents/readiness',
      { schema: { response: { 200: schemas.AgentReadiness } } },
      () => {
        if (clock) {
          requestCleanup(pool, config.profileId, clock)
        }
        return readReadiness(pool, config, guestStatus, credentials?.worker)
      },
    )
    scope.get<{ Querystring: ProviderStatusQueryDto }>(
      '/api/v1/agents/provider-status',
      {
        schema: {
          querystring: schemas.ProviderStatusQuery,
          response: { 200: schemas.ProviderStatus },
        },
      },
      (request) =>
        readProviderStatus(
          pool,
          config,
          guestStatus,
          request.query.refresh === 'true',
          request.query.credentials === 'true' ? { worker: credentials?.worker } : undefined,
        ),
    )
    if (credentials && clock) {
      registerCredentialRoutes(
        scope,
        { pool, config, ...credentials, clock },
        guestStatus.invalidate,
      )
    }
    // Stored session state only, so a live hint can refresh it without probing a provider.
    scope.get(
      '/api/v1/agents/sign-in-failures',
      { schema: { response: { 200: schemas.ProviderSignInFailures } } },
      () => lastSignInFailures(pool, config),
    )
    scope.get(
      '/api/v1/agents/models',
      { schema: { response: { 200: schemas.AgentModelCatalog } } },
      () => readModelCatalog(pool, config),
    )
    scope.post<{ Body: AgentModelCatalogRefreshDto }>(
      '/api/v1/agents/models/refresh',
      {
        schema: {
          body: schemas.AgentModelCatalogRefresh,
          response: { 202: schemas.AgentModelCatalogRefreshReceipt },
        },
      },
      async (request, reply) => {
        reply.code(202)
        return refreshModelCatalog(pool, config, request.body)
      },
    )
    scope.put<{ Body: AgentPauseUpdateDto }>(
      '/api/v1/agents/pause',
      { schema: { body: schemas.AgentPauseUpdate, response: { 200: schemas.AgentPauseAll } } },
      (request) => setAllPause(pool, config, request.body.paused),
    )
    scope.put<{ Params: { id: string }; Body: AgentPauseUpdateDto }>(
      '/api/v1/batches/:id/agents/pause',
      { schema: { body: schemas.AgentPauseUpdate, response: { 200: schemas.AgentPause } } },
      (request) => {
        if (!new RegExp(Id.pattern!).test(request.params.id)) {
          throw new ProcessingError('not_found', 404)
        }
        return setBatchPause(pool, config, request.params.id, request.body.paused)
      },
    )
    scope.post<{ Params: { id: string } }>(
      '/api/v1/batches/:id/agents/instructions',
      { schema: { response: { 200: schemas.InstructionDelivery } } },
      (request) => {
        if (!new RegExp(Id.pattern!).test(request.params.id)) {
          throw new ProcessingError('not_found', 404)
        }
        return deliverInstructions(pool, config, request.params.id)
      },
    )
    scope.get<{
      Params: { attemptId: string; failureId: string }
      Querystring: { job_id?: string }
    }>(
      '/api/v1/agent-sessions/:attemptId/failures/:failureId',
      {
        schema: {
          response: { 200: schemas.SessionFailure },
        },
      },
      (request) => {
        if (
          ![request.params.attemptId, request.params.failureId].every((value) =>
            new RegExp(Id.pattern!).test(value),
          )
        ) {
          throw new ProcessingError('invalid_session_failure_id', 400)
        }
        const jobId = request.query.job_id
        if (jobId !== undefined && !new RegExp(Id.pattern!).test(jobId)) {
          throw new ProcessingError('invalid_session_failure_id', 400)
        }
        return readSessionFailure(
          pool,
          config,
          request.params.attemptId,
          request.params.failureId,
          jobId,
        )
      },
    )
    scope.get<{ Params: { attemptId: string } }>(
      '/api/v1/agent-sessions/:attemptId/raw-output',
      { schema: { response: { 200: schemas.RawOutputTurnList } } },
      (request) => {
        if (!new RegExp(Id.pattern!).test(request.params.attemptId)) {
          throw new ProcessingError('invalid_raw_output_argument', 400)
        }
        return readRawOutputList(pool, config, request.params.attemptId)
      },
    )
    scope.get<{ Params: { attemptId: string; turn: string } }>(
      '/api/v1/agent-sessions/:attemptId/raw-output/:turn',
      { schema: { response: { 200: schemas.RawOutputTurn } } },
      (request) => {
        const { attemptId, turn } = request.params
        // Turn 0 is well formed but never a turn, so it reads as not found rather than invalid.
        const wellFormed = new RegExp(Id.pattern!).test(attemptId) && validInt64(turn)
        if (!wellFormed) {
          throw new ProcessingError('invalid_raw_output_argument', 400)
        }
        return readRawOutputTurn(pool, config, attemptId, BigInt(turn))
      },
    )
    scope.get<{ Querystring: Record<string, unknown> }>(
      '/api/v1/agent-sessions',
      { schema: { response: { 200: schemas.AgentSessionList } } },
      async (request) =>
        forReadLevel(
          request.headers,
          await listAgentSessions(pool, config, sessionQuery(request.query)),
        ),
    )
  })
}

/** The list's query as the contract allows it; a malformed cursor is refused as one. */
function sessionQuery(query: Record<string, unknown>): AgentSessionQueryDto {
  if (query.before !== undefined && validationIssues('AgentSessionCursor', query.before).length) {
    throw new ProcessingError('invalid_session_cursor', 400)
  }
  if (validationIssues('AgentSessionQuery', query).length) {
    throw new ProcessingError('invalid_session_query', 400)
  }
  return query as AgentSessionQueryDto
}
