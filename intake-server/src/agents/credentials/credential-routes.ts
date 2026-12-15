// The credential command routes. They use the same Origin and CSRF gate as every other command
// (`api/server.ts`); the dialogs need no management key.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  CREDENTIAL_COMMAND_BUDGET_MS,
  CREDENTIAL_SOCKET_MARGIN_MS,
  schemas,
  type ClaudeCredentialChangeDto,
  type CodexSignInCommandDto,
  type CodexSignInPollDto,
} from '@invimport/contracts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import {
  changeClaudeCredential,
  changeCodexSignIn,
  pollCodexSignIn,
  readClaudeCredential,
  commandDeadline,
  type CredentialCommandContext,
} from './credential-commands.service.ts'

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
) {
  // A read that changes nothing: whether a token is saved, and the revision to save with.
  scope.get(
    '/api/v1/agents/credentials/claude',
    { schema: { response: { 200: schemas.ClaudeCredential } } },
    (request, reply) => {
      holdConnection(request, reply, 'claude')
      return readClaudeCredential(context, commandDeadline('claude'))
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
      return changeClaudeCredential(context, request.body, commandDeadline('claude'))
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
      return changeCodexSignIn(context, request.body, commandDeadline('codex'))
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
      return pollCodexSignIn(context, request.body, commandDeadline('codex'))
    },
  )
}
