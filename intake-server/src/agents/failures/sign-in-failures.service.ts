import type { Pool } from 'pg'
import {
  validate,
  type ProviderSignInFailureDto,
  type SessionFailureDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { decodeJobInput } from '#/processing/session-input.ts'
import type { StatusProvider } from '#/agents/shared-vm/provider-status.ts'
import { selectLatestSignInSessions } from './failures.repository.ts'
import { LatestSessionRow } from '#/agents/model.ts'

/** The provider's own refusal of a sign-in: never a missing token or an unreachable guest. */
const REFUSED_SIGN_IN_KIND: Record<StatusProvider, string> = {
  claude: 'authentication_failed',
  codex: 'unauthorized',
}
const UNAUTHORIZED_HTTP_STATUS = 401

/**
 * Each provider's latest queued sessions in this scope, in either sign-in mode, with the failure
 * retained for each one's current turn. Several share the latest time only when queued together.
 */
async function latestSessions(pool: Pool, binding: ProcessingConfig) {
  const result = await selectLatestSignInSessions(
    pool,
    binding.actorId,
    binding.targetId,
    binding.targetContextId,
  )
  return result.rows
}

/** Whether this session used the subscription and its current turn's provider refused sign-in. */
function refusedSignIn(provider: StatusProvider, row: LatestSessionRow) {
  const manifest = decodeJobInput(row.manifest_bytes, row.manifest_digest)
  // Only session inputs (`/4` and `/6`) seal an agent selection.
  const agent = 'agent' in manifest ? manifest.agent : undefined
  if (agent?.provider !== provider || agent.authentication !== 'subscription') {
    return false
  }
  if (!row.diagnostic) {
    return false
  }
  return providerRefused(provider, row.diagnostic)
}

export function providerRefused(provider: StatusProvider, diagnostic: SessionFailureDto) {
  validate('SessionFailure', diagnostic)
  const error = diagnostic.provider_error
  if (!error) {
    return false
  }
  return (
    error.kind === REFUSED_SIGN_IN_KIND[provider] || error.http_status === UNAUTHORIZED_HTTP_STATUS
  )
}

/**
 * The last-session line for each provider: shown only when every one of its latest sessions
 * used the subscription and was refused sign-in by the provider.
 */
export async function lastSignInFailures(
  pool: Pool,
  binding: ProcessingConfig,
): Promise<Record<StatusProvider, ProviderSignInFailureDto | null>> {
  const rows = await latestSessions(pool, binding)
  const lines: Record<StatusProvider, ProviderSignInFailureDto | null> = {
    claude: null,
    codex: null,
  }
  for (const provider of ['claude', 'codex'] as const) {
    const latest = rows.filter((row) => row.provider === provider)
    const first = latest[0]
    if (!first || !latest.every((row) => refusedSignIn(provider, row))) {
      continue
    }
    lines[provider] = {
      attempt_id: first.attempt_id,
      failure_id: first.failure_id!,
      failed_at: first.diagnostic!.timestamp,
    }
  }
  return lines
}

/**
 * Claude's refusals of the account behind the credential, which come without a 401: its
 * organisation is not allowed, the account is on hold, or it must be verified.
 */
const REFUSED_ACCOUNT_KINDS: ReadonlySet<string> = new Set([
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
])

/**
 * Whether a provider error says the provider will not take this credential, as opposed to this
 * request, this model, a limit or a bill. Wider than the last-session line's `providerRefused`,
 * which keeps to a refused sign-in.
 */
export function refusesCredential(
  provider: StatusProvider,
  error: { kind: string; http_status: number | null },
) {
  return (
    error.kind === REFUSED_SIGN_IN_KIND[provider] ||
    error.http_status === UNAUTHORIZED_HTTP_STATUS ||
    (provider === 'claude' && REFUSED_ACCOUNT_KINDS.has(error.kind))
  )
}

/** Whether a turn's failure says its provider will not take the credential it ran with. */
export function credentialRefused(provider: StatusProvider, diagnostic: SessionFailureDto) {
  validate('SessionFailure', diagnostic)
  const error = diagnostic.provider_error

  return Boolean(error) && refusesCredential(provider, error!)
}
