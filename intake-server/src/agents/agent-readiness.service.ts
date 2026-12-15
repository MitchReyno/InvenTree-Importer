import type { Pool } from 'pg'
import type {
  AgentProviderId,
  AgentReadinessDto,
  AgentSettingsDto,
  ReadinessReason,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { vmAgentProfile } from '#/processing/session-policy.ts'
import { transaction } from '#/db/database.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import { credentialResolutions, type CredentialResolution } from './credential-holds.repository.ts'
import { latestCredentialTurns, tokenFailure } from './agent-readiness.repository.ts'
import type { GuestStatusSource } from './provider-status.service.ts'
import { keyObservations } from './credential-status.service.ts'
import { readAgentSettings } from './settings.service.ts'
import { providerRefused } from './sign-in-failures.service.ts'

export type CredentialFailure = Omit<CredentialResolution, 'selected'> & {
  reason: Exclude<ReadinessReason, 'off'>
}

export function projectReadiness(
  settings: AgentSettingsDto,
  choices: CredentialResolution[],
  failures: CredentialFailure[],
): AgentReadinessDto {
  function reason(provider: AgentProviderId): ReadinessReason | undefined {
    const { enabled, authentication } = settings.providers[provider]
    if (!enabled) {
      return 'off'
    }
    const current = choices.find(
      (row) => row.provider === provider && row.authentication === authentication,
    )
    if (!current) {
      return undefined
    }
    if (!current.version_id) {
      return 'missing'
    }
    return failures.find(
      (row) =>
        row.provider === provider &&
        row.authentication === authentication &&
        row.version_id === current.version_id,
    )?.reason
  }

  const claude = reason('claude')
  const codex = reason('codex')
  if (claude && codex) {
    return { state: 'no_provider_can_run', reasons: { claude, codex } }
  }
  const provider = settings.default_provider
  const blocked = provider && reason(provider)
  if (provider && blocked && blocked !== 'off') {
    return { state: 'default_cannot_run', provider, reason: blocked }
  }
  return { state: 'ready' }
}

async function keyFailures(pool: Pool, worker?: CredentialCommandContext['worker']) {
  const failures: CredentialFailure[] = []
  for (const [provider, status] of await keyObservations(pool, worker)) {
    if (status.state === 'refused' || status.state === 'not_saved') {
      failures.push({
        provider,
        authentication: 'api_key',
        version_id: status.version_id,
        reason: status.state === 'refused' ? 'refused' : 'missing',
      })
    }
  }
  return failures
}

/** Take the settings snapshot after guest I/O. A replacement committed meanwhile wins. */
export async function readReadiness(
  pool: Pool,
  config: ProcessingConfig,
  guest: GuestStatusSource,
  worker?: CredentialCommandContext['worker'],
) {
  if (!vmAgentProfile(config.profileId)) {
    const keys =
      config.profileId === 'native-agent/2' ? (await guest(false)).statuses?.hostKeys : undefined
    const missing: CredentialResolution[] = []
    for (const provider of ['claude', 'codex'] as const) {
      if (keys?.[provider] === false) {
        missing.push({ provider, authentication: 'api_key', version_id: null, selected: false })
      }
    }
    return projectReadiness(await readAgentSettings(pool, config), missing, [])
  }
  const [{ statuses }, failures] = await Promise.all([guest(false), keyFailures(pool, worker)])
  if (statuses?.claude.state === 'not_saved' && statuses.claude.version_id) {
    failures.push({
      provider: 'claude',
      authentication: 'subscription',
      version_id: statuses.claude.version_id,
      reason: 'missing',
    })
  }
  if (statuses?.codex.state === 'signed_out' && statuses.codex.version_id) {
    failures.push({
      provider: 'codex',
      authentication: 'subscription',
      version_id: statuses.codex.version_id,
      reason: 'signed_out',
    })
  }
  return transaction(pool, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const settings = await readAgentSettings(client, config)
    const choices = await credentialResolutions(client)
    const token = await tokenFailure(client)
    if (token) {
      failures.push({ provider: 'claude', authentication: 'subscription', ...token })
    }
    for (const row of await latestCredentialTurns(client, config)) {
      if (row.diagnostic && providerRefused(row.provider, row.diagnostic)) {
        failures.push({ ...row, reason: 'turn_refused' })
      }
    }
    return projectReadiness(settings, choices, failures)
  })
}
