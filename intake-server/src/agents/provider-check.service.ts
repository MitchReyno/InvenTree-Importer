import { nextTokenCheck, recordTokenCheck } from './agent-readiness.repository.ts'
import type {
  AgentProviderId,
  ProviderCheckDto,
  ProviderCheckResultDto,
} from '@invimport/contracts'
import { ProcessingError } from '#/processing/model.ts'
import { vmAgentProfile } from '#/processing/session-policy.ts'
import {
  budgetLeft,
  refusedAnswer,
  type CredentialCommandContext,
  RECEIPT_RESERVE_MS,
} from './credential-commands.ts'
import { credentialReceipt } from './credential-receipt.service.ts'
import { credentialResolutions, lockVmCredentials } from './credential-holds.repository.ts'
import { requestVersionRead, type VersionKey } from './model-catalog/vm-catalog.repository.ts'
import type { CredentialCommand } from './shared-vm/credential-command.ts'

function recheckCommand({ provider, authentication, version_id }: VersionKey): CredentialCommand {
  if (authentication === 'api_key') {
    return { provider, action: 'recheck', kind: 'key', version_id }
  }
  return provider === 'claude'
    ? { provider, action: 'recheck', kind: 'token', version_id }
    : { provider, action: 'recheck', kind: 'signin', version_id }
}

export async function checkProvider(
  context: CredentialCommandContext,
  provider: AgentProviderId,
  input: ProviderCheckDto,
  deadline: number,
): Promise<ProviderCheckResultDto> {
  if (!vmAgentProfile(context.config.profileId)) {
    throw new ProcessingError('credential_not_configured', 503)
  }
  const key = { provider, ...input }

  const verify = (completed?: { order?: string; result: ProviderCheckResultDto['result'] }) =>
    credentialReceipt(
      context.pool,
      deadline,
      'local',
      async (client) => {
        await lockVmCredentials(client)
        const rows = await credentialResolutions(client)
        const selected = rows.find(
          (row) => row.provider === provider && row.authentication === input.authentication,
        )
        if (selected?.version_id !== input.version_id) {
          throw new ProcessingError('credential_changed', 409)
        }
        if (!completed) {
          return provider === 'claude' && input.authentication === 'subscription'
            ? nextTokenCheck(client)
            : undefined
        }
        if (completed.order) {
          await recordTokenCheck(client, input.version_id, completed.order, completed.result)
        }
        await requestVersionRead(client, key)
        return undefined
      },
      context.clock,
    )

  const order = await verify()
  const answer = await context.worker.send(
    recheckCommand(key),
    null,
    budgetLeft(deadline, context.clock, RECEIPT_RESERVE_MS),
  )
  if (
    !answer ||
    (answer.outcome !== 'checked' && answer.outcome !== 'rechecked') ||
    answer.provider !== provider ||
    answer.version_id !== key.version_id ||
    (answer.outcome === 'checked') !== (key.authentication === 'api_key')
  ) {
    throw refusedAnswer(answer, false)
  }
  await verify({ order, result: answer.result })
  return { ...key, result: answer.result }
}
