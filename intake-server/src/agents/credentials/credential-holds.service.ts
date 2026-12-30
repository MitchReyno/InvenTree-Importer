import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type {
  CodexHoldCommandDto,
  CodexHoldPollDto,
  CodexHoldStatusDto,
  CredentialCheckDto,
  CredentialHoldDto,
  CredentialReleaseDto,
} from '@invimport/contracts'
import { idempotent, retainedResponse } from '#/db/authority.ts'
import { ProcessingError } from '#/processing/model.ts'
import type { CredentialCommand } from '#/agents/shared-vm/credentials/credential-command.ts'
import type { WorkerCommandAnswer } from './credential-command-channel.ts'
import { checkList } from './check-list.repository.ts'
import {
  codexAcknowledgement,
  mutateCredential,
  budgetLeft,
  RECEIPT_RESERVE_MS,
  refusedAnswer,
  requireSessions,
  type CredentialCommandContext,
} from './credential-commands.service.ts'
import { credentialReceipt } from './credential-receipt.service.ts'
import { clock } from '#/time/clock.ts'
import {
  type CredentialKind,
  activeHolds,
  credentialOwnerId,
  recordedHold,
  insertHold,
  lockVmCredentials,
  releaseLiveHold,
} from './credential-holds.repository.ts'

const HOLD_MS = 60 * 60 * 1000
const MAX_HELD_PER_KIND = 4

function requireGuest(context: CredentialCommandContext) {
  requireSessions(context.config)
  if (!context.config.profileId.startsWith('shared-vm-agent/')) {
    throw new ProcessingError('credential_not_configured', 503)
  }
}

export async function listHolds(context: CredentialCommandContext, deadline: number) {
  requireGuest(context)
  return credentialReceipt(context.pool, deadline, 'local', async (client) => {
    await lockVmCredentials(client)
    const rows = await activeHolds(client)
    return {
      holds: rows.map((row) => ({
        ...row,
        checked_at: row.checked_at.toISOString(),
        expires_at: row.expires_at.toISOString(),
      })),
    }
  })
}

async function checkCapacity(client: PoolClient, input: CredentialKind) {
  await lockVmCredentials(client)
  const rows = await activeHolds(client)
  const matching = rows.filter(
    (row) => row.provider === input.provider && row.authentication === input.authentication,
  )
  if (matching.length >= MAX_HELD_PER_KIND) {
    throw new ProcessingError('credential_hold_limit', 409)
  }
}

function checkedHold(
  input: CredentialCheckDto,
  answer: WorkerCommandAnswer | undefined,
  models: CredentialHoldDto['models'],
): CredentialHoldDto {
  if (answer?.outcome === 'refused') {
    throw new ProcessingError('credential_refused', 422)
  }
  if (answer?.outcome === 'version_limit') {
    throw new ProcessingError('credential_version_limit', 409)
  }
  if (
    answer?.outcome !== 'held' ||
    answer.provider !== input.provider ||
    !('model_count' in answer) ||
    !('listed' in answer) ||
    'kind' in answer !== (input.authentication === 'api_key')
  ) {
    throw refusedAnswer(answer, true)
  }
  const checkedAt = clock.wallNow()
  return {
    provider: input.provider,
    authentication: input.authentication,
    hold_id: answer.version_id,
    model_count: answer.model_count,
    models,
    checked: answer.checked,
    checked_at: checkedAt.toISOString(),
    expires_at: new Date(checkedAt.getTime() + HOLD_MS).toISOString(),
  }
}

export async function checkCredential(
  context: CredentialCommandContext,
  input: CredentialCheckDto,
  deadline: number,
) {
  requireGuest(context)
  const scope = {
    actorId: context.config.actorId,
    action: 'agent_credential',
    resourceKey: input.provider,
    key: input.idempotency_key,
  }
  const secret = 'token' in input ? input.token : input.key
  const semantic = {
    action: 'check',
    authentication: input.authentication,
    digest: createHash('sha256').update(secret).digest('hex'),
  }
  return context.locks.hold(
    scope,
    async (held) => {
      const prior = await credentialReceipt(context.pool, deadline, 'local', async (client) => {
        const replay = await retainedResponse(client, scope, semantic)
        if (replay !== undefined) {
          return { replay: replay as CredentialHoldDto, ownerId: '' }
        }
        await checkCapacity(client, input)
        return { replay: undefined, ownerId: await credentialOwnerId(client) }
      })
      if (prior.replay !== undefined) {
        return prior.replay
      }
      if (!held()) {
        throw new ProcessingError('credential_unavailable', 503)
      }
      const command: CredentialCommand =
        input.authentication === 'subscription'
          ? {
              provider: 'claude',
              kind: 'token',
              action: 'check',
              token: input.token,
              owner_id: prior.ownerId,
            }
          : {
              provider: input.provider,
              kind: 'key',
              action: 'check',
              key: input.key,
              owner_id: prior.ownerId,
            }
      const answer = await context.worker.send(
        command,
        scope.key,
        budgetLeft(deadline, RECEIPT_RESERVE_MS),
        held,
      )
      // The worker stored the list before replying; its reply only says whether it did.
      const listed = answer?.outcome === 'held' && 'listed' in answer && answer.listed
      const models = listed ? await checkList(context.pool, answer.version_id) : null
      const hold = checkedHold(input, answer, models)
      return (await credentialReceipt(context.pool, deadline, 'acknowledged', (client) =>
        idempotent(client, scope, semantic, () => keepHold(client, input, hold), {
          afterEffect: true,
        }),
      )) as CredentialHoldDto
    },
    deadline,
  )
}

async function keepHold(client: PoolClient, input: CredentialCheckDto, hold: CredentialHoldDto) {
  // Another check can finish while the guest is working. Never evict its hold.
  await checkCapacity(client, input)
  await insertHold(client, hold, 'held')
  return hold
}

export async function releaseCredential(
  context: CredentialCommandContext,
  input: CredentialReleaseDto,
  deadline: number,
) {
  requireGuest(context)
  const scope = {
    actorId: context.config.actorId,
    action: 'agent_credential',
    resourceKey: 'release',
    key: input.idempotency_key,
  }
  return credentialReceipt(context.pool, deadline, 'local', (client) =>
    idempotent(client, scope, { hold_id: input.hold_id }, async () => {
      await lockVmCredentials(client)
      if (!(await releaseLiveHold(client, input.hold_id, 'released'))) {
        throw new ProcessingError('credential_hold_unavailable', 409)
      }
      return { hold_id: input.hold_id, released: true }
    }),
  )
}

export async function codexHoldCommand(
  context: CredentialCommandContext,
  body: CodexHoldCommandDto,
  deadline: number,
) {
  requireGuest(context)
  const ownerId = await credentialReceipt(context.pool, deadline, 'local', (client) =>
    credentialOwnerId(client),
  )
  const command: CredentialCommand =
    body.action === 'start'
      ? { provider: 'codex', action: 'start_sign_in_hold', owner_id: ownerId }
      : {
          provider: 'codex',
          action: 'cancel_sign_in_hold',
          login_id: body.login_id,
          owner_id: ownerId,
        }
  const semantic =
    body.action === 'start'
      ? { provider: 'codex', action: 'start_sign_in_hold' }
      : { provider: 'codex', action: 'cancel_sign_in_hold', login_id: body.login_id }
  return mutateCredential(
    context,
    {
      provider: 'codex',
      key: body.idempotency_key,
      semantic,
      beforeSend:
        body.action === 'start'
          ? (client) => checkCapacity(client, { provider: 'codex', authentication: 'subscription' })
          : undefined,
      command,
      acknowledge: (answer) => codexAcknowledgement(body, answer),
    },
    deadline,
  )
}

async function rememberSignIn(client: PoolClient, version: string): Promise<CredentialHoldDto> {
  await lockVmCredentials(client)
  const rows = await activeHolds(client)
  const signIns = rows.filter(
    (row) => row.provider === 'codex' && row.authentication === 'subscription',
  )
  const prior = signIns.find((row) => row.hold_id === version)
  if (prior) {
    return {
      ...prior,
      checked_at: prior.checked_at.toISOString(),
      expires_at: prior.expires_at.toISOString(),
    }
  }
  // A late poll must never extend a hold or bring a released or adopted version back.
  if (await recordedHold(client, version)) {
    throw new ProcessingError('credential_hold_unavailable', 409)
  }
  if (signIns.length >= MAX_HELD_PER_KIND) {
    throw new ProcessingError('credential_hold_limit', 409)
  }
  const now = clock.wallNow()
  const hold: CredentialHoldDto = {
    provider: 'codex',
    authentication: 'subscription',
    hold_id: version,
    checked_at: now.toISOString(),
    expires_at: new Date(now.getTime() + HOLD_MS).toISOString(),
    checked: 'provider',
    model_count: null,
    models: null,
  }
  await insertHold(client, hold, 'held')
  return hold
}

export async function pollCodexHold(
  context: CredentialCommandContext,
  body: CodexHoldPollDto,
  deadline: number,
): Promise<CodexHoldStatusDto> {
  requireGuest(context)
  const ownerId = await credentialReceipt(context.pool, deadline, 'local', (client) =>
    credentialOwnerId(client),
  )
  const answer = await context.worker.send(
    { provider: 'codex', action: 'poll_sign_in_hold', login_id: body.login_id, owner_id: ownerId },
    body.idempotency_key,
    budgetLeft(deadline, RECEIPT_RESERVE_MS),
  )
  if (answer?.provider !== 'codex' || 'kind' in answer) {
    throw refusedAnswer(answer, false)
  }
  if (answer.outcome === 'pending') {
    if (answer.login_id !== body.login_id) {
      throw new ProcessingError('credential_unavailable', 503)
    }
    return {
      state: 'pending',
      login_id: answer.login_id,
      verification_url: answer.verification_url,
      user_code: answer.user_code,
    }
  }
  if (answer.outcome === 'held') {
    const hold = await credentialReceipt(context.pool, deadline, 'acknowledged', (client) =>
      rememberSignIn(client, answer.version_id),
    )
    return { state: 'held', hold }
  }
  if (answer.outcome === 'expired' || answer.outcome === 'disconnected') {
    return { state: 'disconnected' }
  }
  if (answer.outcome === 'denied') {
    return { state: 'denied' }
  }
  throw refusedAnswer(answer, false)
}
