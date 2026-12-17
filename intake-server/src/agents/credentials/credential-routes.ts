import { checkProvider } from '#/agents/providers/provider-check.service.ts'
import { requestCleanup } from './credential-cleanup.service.ts'
// The credential command routes: a version's check, and the holds a dialog makes and releases.
// They use the same Origin and CSRF gate as every other command (`api/server.ts`); the dialogs
// need no management key. Nothing here puts a credential in use: a page save does.
import {
  checkCredential,
  listHolds,
  releaseCredential,
  codexHoldCommand,
  pollCodexHold,
} from './credential-holds.service.ts'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  CREDENTIAL_COMMAND_BUDGET_MS,
  CREDENTIAL_SOCKET_MARGIN_MS,
  schemas,
  type CodexHoldCommandDto,
  type CodexHoldPollDto,
  type ProviderCheckDto,
  type CredentialCheckDto,
  type CredentialReleaseDto,
} from '@invimport/contracts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { commandDeadline, type CredentialCommandContext } from './credential-commands.service.ts'

/**
 * Keeps this request's connection open past the server's 10 s inactivity limit, which would drop
 * a Codex command while the guest works, and restores the limit once the response is sent.
 */
function holdConnection(request: FastifyRequest, reply: FastifyReply, provider: StatusProvider) {
  const socket = request.raw.socket
  // An injected request (`app.inject`) has no connection to keep open.
  if (typeof socket.setTimeout !== 'function') {
    return
  }
  const usual = socket.timeout ?? 0
  socket.setTimeout(CREDENTIAL_COMMAND_BUDGET_MS[provider] + CREDENTIAL_SOCKET_MARGIN_MS)
  reply.raw.once('close', () => {
    if (!socket.destroyed) {
      socket.setTimeout(usual)
    }
  })
}

export function registerCredentialRoutes(
  scope: FastifyInstance,
  context: CredentialCommandContext,
  invalidateStatus?: () => void,
) {
  scope.post<{ Params: { provider: StatusProvider }; Body: ProviderCheckDto }>(
    '/api/v1/agents/providers/:provider/check',
    {
      schema: {
        params: schemas.ProviderCheckParams,
        body: schemas.ProviderCheck,
        response: { 200: schemas.ProviderCheckResult },
      },
    },
    (request, reply) => {
      const { provider } = request.params
      holdConnection(request, reply, provider)
      return checkProvider(context, provider, request.body, commandDeadline(provider)).finally(() =>
        invalidateStatus?.(),
      )
    },
  )
  scope.get(
    '/api/v1/agents/credentials/holds',
    {
      schema: { response: { 200: schemas.CredentialHolds } },
    },
    (request, reply) => {
      holdConnection(request, reply, 'claude')
      return listHolds(context, commandDeadline('claude'))
    },
  )
  scope.post<{ Body: CredentialCheckDto }>(
    '/api/v1/agents/credentials/holds',
    {
      schema: { body: schemas.CredentialCheck, response: { 200: schemas.CredentialHold } },
    },
    (request, reply) => {
      holdConnection(request, reply, request.body.provider)
      return checkCredential(context, request.body, commandDeadline(request.body.provider))
    },
  )
  scope.post<{ Body: CredentialReleaseDto }>(
    '/api/v1/agents/credentials/holds/release',
    {
      schema: { body: schemas.CredentialRelease, response: { 200: schemas.CredentialReleased } },
    },
    async (request, reply) => {
      holdConnection(request, reply, 'claude')
      const released = await releaseCredential(context, request.body, commandDeadline('claude'))
      requestCleanup(context.pool, context.config.profileId)
      return released
    },
  )
  scope.post<{ Body: CodexHoldCommandDto }>(
    '/api/v1/agents/credentials/holds/codex',
    {
      schema: {
        body: schemas.CodexHoldCommand,
        response: { 200: schemas.CodexSignInCommandResult },
      },
    },
    (request, reply) => {
      holdConnection(request, reply, 'codex')
      return codexHoldCommand(context, request.body, commandDeadline('codex'))
    },
  )
  scope.post<{ Body: CodexHoldPollDto }>(
    '/api/v1/agents/credentials/holds/codex/status',
    {
      schema: { body: schemas.CodexHoldPoll, response: { 200: schemas.CodexHoldStatus } },
    },
    (request, reply) => {
      holdConnection(request, reply, 'codex')
      return pollCodexHold(context, request.body, commandDeadline('codex'))
    },
  )
}
