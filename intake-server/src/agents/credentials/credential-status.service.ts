import type { AgentProviderId, KeyStatusDto } from '@invimport/contracts'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { agentSettingsRevision } from '#/agents/settings.service.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import { credentialResolutions } from './credential-holds.repository.ts'
import { STATUS_REQUEST_TIMEOUT_MS } from '#/agents/providers/provider-status-channel.ts'

type Worker = CredentialCommandContext['worker']

/** The guest may answer after another tab switches credentials. Keep the ID with the result. */
export async function keyObservations(pool: Pool, worker?: Worker) {
  const answers = new Map<AgentProviderId, KeyStatusDto>()
  if (!worker) {
    return answers
  }
  const rows = await transaction(pool, credentialResolutions)
  await Promise.all(
    rows.map(async ({ provider, authentication, version_id }) => {
      if (authentication !== 'api_key' || !version_id) {
        return
      }
      const answer = await worker.send(
        { provider, action: 'status', kind: 'key', version_id },
        null,
        STATUS_REQUEST_TIMEOUT_MS,
      )
      if (
        answer?.outcome !== 'checked' ||
        answer.provider !== provider ||
        answer.version_id !== version_id
      ) {
        return
      }
      const { result, checked_at, saved_at } = answer
      const states = {
        accepted: 'saved',
        missing: 'not_saved',
        refused: 'refused',
        unavailable: 'unknown',
      } as const
      answers.set(provider, { state: states[result], version_id, checked_at, saved_at })
    }),
  )
  return answers
}

/**
 * The credentials in use, stamped with the agent-settings revision they are at least as new as.
 * A save changes both in one transaction, so the revision is read first: a save that commits
 * between the two reads can only make the credentials newer than the stamp, never older.
 */
export async function credentialStatus(pool: Pool, binding: CaptureBinding, worker?: Worker) {
  const answers = await keyObservations(pool, worker)
  const { settingsRevision, choices } = await transaction(pool, async (client) => {
    const revision = await agentSettingsRevision(client, binding)
    const rows = await credentialResolutions(client)

    return { settingsRevision: revision, choices: rows }
  })

  function project(provider: AgentProviderId) {
    const rows = choices.filter((row) => row.provider === provider)
    const version = rows.find((row) => row.authentication === 'api_key')?.version_id
    const subscription = rows.find((row) => row.authentication === 'subscription')?.version_id
    const answer = answers.get(provider)
    const api_key: KeyStatusDto =
      answer && answer.version_id === version
        ? answer
        : {
            version_id: version ?? null,
            state: version === null ? 'not_saved' : 'unknown',
            checked_at: null,
            saved_at: null,
          }
    return { subscription, api_key }
  }

  return {
    settings_revision: settingsRevision,
    claude: project('claude'),
    codex: project('codex'),
  }
}
