import { checkProvider } from './provider-check.service.ts'
import { requestCleanup } from './credential-cleanup.service.ts'
// The credential command routes. They use the same Origin and CSRF gate as every other command
// (`api/server.ts`); the dialogs need no management key.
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
  type ClaudeCredentialChangeDto,
  type CodexSignInCommandDto,
  type CodexSignInPollDto,
} from '@invimport/contracts'
import type { StatusProvider } from './shared-vm/provider-status.ts'
import {
  changeClaudeCredential,
  changeCodexSignIn,
  pollCodexSignIn,
  readClaudeCredential,
  commandDeadline,
  type CredentialCommandContext,
} from './credential-commands.ts'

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
      return checkProvider(
        context,
        provider,
        request.body,
        commandDeadline(provider, context.clock),
      ).finally(() => invalidateStatus?.())
    },
  )
  scope.get(
    '/api/v1/agents/credentials/holds',
    {
      schema: { response: { 200: schemas.CredentialHolds } },
    },
    (request, reply) => {
      holdConnection(request, reply, 'claude')
      return listHolds(context, commandDeadline('claude', context.clock))
    },
  )
  scope.post<{ Body: CredentialCheckDto }>(
    '/api/v1/agents/credentials/holds',
    {
      schema: { body: schemas.CredentialCheck, response: { 200: schemas.CredentialHold } },
    },
    (request, reply) => {
      holdConnection(request, reply, request.body.provider)
      return checkCredential(
        context,
        request.body,
        commandDeadline(request.body.provider, context.clock),
      )
    },
  )
  scope.post<{ Body: CredentialReleaseDto }>(
    '/api/v1/agents/credentials/holds/release',
    {
      schema: { body: schemas.CredentialRelease, response: { 200: schemas.CredentialReleased } },
    },
    async (request, reply) => {
      holdConnection(request, reply, 'claude')
      const released = await releaseCredential(
        context,
        request.body,
        commandDeadline('claude', context.clock),
      )
      requestCleanup(context.pool, context.config.profileId, context.clock)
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
      return codexHoldCommand(context, request.body, commandDeadline('codex', context.clock))
    },
  )
  scope.post<{ Body: CodexHoldPollDto }>(
    '/api/v1/agents/credentials/holds/codex/status',
    {
      schema: { body: schemas.CodexHoldPoll, response: { 200: schemas.CodexHoldStatus } },
    },
    (request, reply) => {
      holdConnection(request, reply, 'codex')
      return pollCodexHold(context, request.body, commandDeadline('codex', context.clock))
    },
  )
  // A read that changes nothing: whether a token is saved, and the revision to save with.
  scope.get(
    '/api/v1/agents/credentials/claude',
    { schema: { response: { 200: schemas.ClaudeCredential } } },
    (request, reply) => {
      holdConnection(request, reply, 'claude')
      return readClaudeCredential(context, commandDeadline('claude', context.clock))
    },
  )
  scope.post<{ Body: ClaudeCredentialChangeDto }>(
    '/api/v1/agents/credentials/claude',
    {
      schema: {
        body: schemas.ClaudeCredentialChange,
        response: { 200: schemas.ClaudeCredentialChangeResult },
      },
    },
    (request, reply) => {
      holdConnection(request, reply, 'claude')
      return changeClaudeCredential(
        context,
        request.body,
        commandDeadline('claude', context.clock),
      ).finally(() => invalidateStatus?.())
    },
  )
  scope.post<{ Body: CodexSignInCommandDto }>(
    '/api/v1/agents/credentials/codex',
    {
      schema: {
        body: schemas.CodexSignInCommand,
        response: { 200: schemas.CodexSignInCommandResult },
      },
    },
    (request, reply) => {
      holdConnection(request, reply, 'codex')
      return changeCodexSignIn(
        context,
        request.body,
        commandDeadline('codex', context.clock),
      ).finally(() => invalidateStatus?.())
    },
  )
  // A POST, not a GET: a poll can complete or end a sign-in.
  scope.post<{ Body: CodexSignInPollDto }>(
    '/api/v1/agents/credentials/codex/status',
    {
      schema: {
        body: schemas.CodexSignInPoll,
        response: { 200: schemas.CodexSignInStatus },
      },
    },
    (request, reply) => {
      holdConnection(request, reply, 'codex')
      return pollCodexSignIn(
        context,
        request.body,
        commandDeadline('codex', context.clock),
      ).finally(() => invalidateStatus?.())
    },
  )
}
