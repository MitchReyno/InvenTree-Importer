import { publishCheckList } from '#/agents/credentials/check-list.repository.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { requestVersionRead } from './model-catalog/vm-catalog.repository.ts'
import {
  checkAgentSettingsPage,
  type AgentPageProblem,
  type AgentSettingsUpdateDto,
  type CredentialFacts,
} from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { ProcessingError } from '#/processing/model.ts'
import {
  lockVmCredentials,
  adoptHold,
  retireCredential,
  selectCredentialVersion,
  credentialResolutions,
  holdStates,
  type CredentialResolution,
} from './credentials/credential-holds.repository.ts'

export class InvalidAgentPage extends IntakeError {
  readonly code = 'invalid_agent_settings'
  readonly statusCode = 422

  constructor(readonly problems: AgentPageProblem[]) {
    super('invalid_agent_settings')
  }
}

export type HostKeys = Partial<Record<'claude' | 'codex', boolean>>

export function pageFacts(
  resolutions: CredentialResolution[],
  holds: Awaited<ReturnType<typeof holdStates>>,
  hostKeys?: HostKeys,
): CredentialFacts {
  return {
    presence(provider, method) {
      if (hostKeys) {
        const present = hostKeys[provider]
        if (method !== 'api_key' || present === undefined) {
          return 'unknown'
        }
        return present ? 'present' : 'missing'
      }
      const row = resolutions.find((r) => r.provider === provider && r.authentication === method)
      if (!row) {
        return 'unknown'
      }
      return row.version_id === null ? 'missing' : 'present'
    },
    hold(provider, method, id) {
      const row = holds.find(
        (r) => r.version_id === id && r.provider === provider && r.authentication === method,
      )
      if (!row) {
        return 'invalid'
      }
      if (row.expired) {
        return 'expired'
      }
      return row.state === 'held' ? 'held' : 'invalid'
    },
  }
}

export async function validatePage(
  client: PoolClient,
  input: AgentSettingsUpdateDto,
  hostKeys?: HostKeys,
) {
  const versions: string[] = []
  for (const changes of Object.values(input.credentials ?? {})) {
    for (const choice of Object.values(changes)) {
      if ('hold_id' in choice) {
        versions.push(choice.hold_id)
      }
    }
  }
  const resolutions = await credentialResolutions(client)
  const holds = await holdStates(client, versions)
  const problems = checkAgentSettingsPage(input, pageFacts(resolutions, holds, hostKeys))
  if (problems.length) {
    throw new InvalidAgentPage(problems)
  }
  return resolutions
}

export { lockVmCredentials }

/** Called under the VM lock after page validation and before the receipt is committed. */
export async function applyCredentialChanges(
  client: PoolClient,
  input: AgentSettingsUpdateDto,
  previous: CredentialResolution[],
) {
  for (const provider of ['claude', 'codex'] as const) {
    for (const authentication of ['subscription', 'api_key'] as const) {
      const change = input.credentials?.[provider]?.[authentication]
      if (!change) {
        continue
      }
      const kind = { provider, authentication }
      const next = 'hold_id' in change ? change.hold_id : null
      if (next && !(await adoptHold(client, kind, next, 'adopted'))) {
        throw new InvalidAgentPage([
          { field: 'credentials.' + provider + '.' + authentication, code: 'expired_hold' },
        ])
      }
      const before = previous.find(
        (row) => row.provider === provider && row.authentication === authentication,
      )
      // Only retire versions this database previously adopted; never retire the shared guest default.
      if (
        before?.selected &&
        before.version_id &&
        !(await retireCredential(client, before, 'retired'))
      ) {
        throw new ProcessingError('credential_changed', 409)
      }
      await selectCredentialVersion(client, kind, next)
      if (next) {
        // The check's own list shows at once; the read requested next replaces it.
        await publishCheckList(client, kind, next)
        await requestVersionRead(client, { ...kind, version_id: next })
      }
    }
  }
}
