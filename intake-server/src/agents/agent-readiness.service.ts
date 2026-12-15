import type { Pool } from 'pg'
import type {
  AgentProviderId,
  AgentReadinessDto,
  AgentSettingsDto,
  ReadinessReason,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { transaction } from '#/db/database.ts'
import type { CredentialCommandContext } from '#/agents/credentials/credential-commands.service.ts'
import {
  credentialResolutions,
  type CredentialResolution,
} from './credentials/credential-holds.repository.ts'
import { credentialTurns, tokenFailure } from './agent-readiness.repository.ts'
import type { GuestStatusSource } from '#/agents/providers/provider-status.service.ts'
import { keyObservations } from './credentials/credential-status.service.ts'
import { readAgentSettings } from './settings.service.ts'
import { providerRefused } from '#/agents/failures/sign-in-failures.service.ts'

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

type CredentialTurn = Awaited<ReturnType<typeof credentialTurns>>[number]

/** The session rested after the turn, or went on to a later one. */
const AT_REST = new Set(['waiting_input', 'finished'])

/**
 * Each version's latest turn with a credential outcome decides it: the provider refused the
 * credential, or the turn ended with no failure. A turn still starting, and one that failed for
 * another reason, says nothing about the credential, so an earlier refusal stands through it.
 */
function refusedVersions(turns: CredentialTurn[]): CredentialFailure[] {
  const decided = new Set<string>()
  const refused: CredentialFailure[] = []
  for (const turn of turns) {
    const version = [turn.provider, turn.authentication, turn.version_id].join(':')
    if (decided.has(version)) {
      continue
    }
    if (turn.diagnostic) {
      if (!providerRefused(turn.provider, turn.diagnostic)) {
        continue
      }
      const { provider, authentication, version_id } = turn
      refused.push({ provider, authentication, version_id, reason: 'turn_refused' })
    } else if (
      BigInt(turn.session_turn_count) <= BigInt(turn.turn_count) &&
      !AT_REST.has(turn.session_state ?? '')
    ) {
      continue
    }
    decided.add(version)
  }

  return refused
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
    failures.push(...refusedVersions(await credentialTurns(client, config)))
    return projectReadiness(settings, choices, failures)
  })
}
