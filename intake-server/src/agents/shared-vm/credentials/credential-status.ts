// Wires a credential process's state into its status-only endpoint (`provider-status.ts`).
import type { CodexAccount } from './codex-login.ts'
import { legacyRevision } from './credential-command.ts'
import { defaultOf, type VersionStore } from './credential-versions.ts'
import { pairing } from '#/agents/shared-vm/pair.ts'
import {
  serveProviderStatus,
  type GuestProviderStatus,
  type StatusProvider,
  type StatusReader,
} from '#/agents/shared-vm/provider-status.ts'
import type { EventLog } from '#/events/log.ts'
import { log } from '#/events/log.ts'

/**
 * Claude's answer from its token versions: about the version asked for, or the default. The
 * revision is today's app's, so its save and remove still compare against it.
 */
export function claudeStatusReader(tokens: VersionStore): StatusReader {
  return async (_signal, _refresh, versionId): Promise<GuestProviderStatus> => {
    const listed = await tokens.list()
    const about = versionId ?? listed.default
    const version = listed.versions.find((listedVersion) => listedVersion.version_id === about)
    const revision = legacyRevision(listed)
    const fact = defaultOf(listed)
    if (version) {
      return {
        provider: 'claude',
        state: 'saved',
        revision,
        saved_at: version.created_at,
        version_id: version.version_id,
        default: fact,
      }
    }
    return { provider: 'claude', state: 'not_saved', revision, version_id: null, default: fact }
  }
}

/**
 * Codex's answer, read without changing a sign-in. It comes at once from the last check, which
 * runs apart from the request: the request's signal only keeps an ended request from starting one.
 */
export function codexStatusReader(account: CodexAccount, signins: VersionStore): StatusReader {
  return async (signal, refresh, versionId) => {
    const fact = defaultOf(await signins.list())
    const { status, versionId: about } = await account.readVersionStatus(refresh, signal, versionId)
    switch (status.state) {
      case 'signed_in':
      case 'signed_out':
      case 'signing_in':
        return {
          provider: 'codex',
          state: status.state,
          age_ms: Math.round(status.ageMs),
          refreshing: status.refreshing,
          version_id: about,
          default: fact,
        }
      case 'checking':
        return { provider: 'codex', state: status.state, version_id: about, default: fact }
      case 'busy':
      case 'timeout':
      case 'unavailable':
        return { provider: 'codex', state: status.state }
    }
  }
}

/**
 * Starts the status endpoint with the guest pairing identity. A container provisioned without
 * that identity serves no status endpoint; its provider then reads as unavailable.
 */
export async function startStatusService(
  provider: StatusProvider,
  read: StatusReader,
  pairDirectory: string,
  socketPath: string,
  _log: EventLog,
) {
  let identity: Awaited<ReturnType<typeof pairing>>
  try {
    identity = await pairing(pairDirectory)
  } catch (error) {
    log.warn({ event: 'provider_status_unavailable', error })
    return undefined
  }
  return serveProviderStatus({ provider, pairing: identity, socketPath, read, log: _log })
}
