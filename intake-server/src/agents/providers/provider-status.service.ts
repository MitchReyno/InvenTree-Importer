import { credentialStatus } from '#/agents/credentials/credential-status.service.ts'
import type { CredentialCommandContext } from '#/agents/credentials/credential-commands.service.ts'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import { clock } from '#/time/clock.ts'
import type { Pool } from 'pg'
import type {
  ClaudeProviderStatusDto,
  CodexProviderStatusDto,
  ProviderSignInFailureDto,
  ProviderStatusDto,
} from '@invimport/contracts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import type { CodexBridgeStatus } from '#/agents/shared-vm/coordinator.ts'
import {
  requestProviderStatus,
  type ClaudeDisplayStatus,
  type DisplayProviderStatuses,
} from './provider-status-channel.ts'
import { lastSignInFailures } from '#/agents/failures/sign-in-failures.service.ts'

/** A read of the guest is reused this long, so repeated page loads don't each reach the VM. */
export const PROVIDER_STATUS_CACHE_MS = 5000

export interface GuestStatusRead {
  /** Undefined when the session worker didn't answer. */
  statuses: DisplayProviderStatuses | undefined
  readAt: Date
}

/**
 * Where the route's guest status comes from; the session worker unless a test supplies one.
 * `invalidate` follows a change to what is in use or a check: the next read reuses nothing.
 */
export type GuestStatusSource = (() => Promise<GuestStatusRead>) & {
  invalidate?: () => void
}

const NOT_CONFIGURED: DisplayProviderStatuses = {
  claude: { state: 'unknown', reason: 'not_configured' },
  codex: { state: 'unknown', reason: 'not_configured' },
}

/**
 * Whether an answer may be given to the next reader too. One that may differ a moment later is
 * not: no answer from the worker, a provider that couldn't be read, or a Codex check a reader
 * may be waiting for. A profile with no VM stays as it is.
 */
function reusable(statuses: DisplayProviderStatuses | undefined) {
  if (!statuses) {
    return false
  }
  const { claude, codex } = statuses
  if (claude.state === 'unknown' || codex.state === 'unknown') {
    return claude.state === codex.state && claude.reason === 'not_configured'
  }
  return !codex.refreshing
}

/**
 * Asks the session worker, reusing an answer for the cache window, with concurrent callers
 * sharing a read.
 * The first read after `invalidate` shares no read in flight, here or in the worker, and its
 * answer is reused like any other. An answer whose Codex check hasn't finished, or that couldn't
 * read a provider, is never reused, so a client waiting for a check or trying again reads the
 * worker each time. A profile that runs no agent sessions has no worker to ask.
 */
export function workerStatusSource(
  pool: Pool,
  config: ProcessingConfig,
  cacheMs = PROVIDER_STATUS_CACHE_MS,
): GuestStatusSource {
  let cached: { read: Promise<GuestStatusRead>; until: number } | undefined
  // Set by `invalidate`: a read in flight in the worker may predate the change.
  let alone = false

  const read = async (unshared: boolean): Promise<GuestStatusRead> => {
    if (!config.profileId || !isSessionProfile(config.profileId)) {
      return { statuses: NOT_CONFIGURED, readAt: clock.wallNow() }
    }
    const statuses = await requestProviderStatus(pool, config, undefined, unshared)
    return { statuses, readAt: clock.wallNow() }
  }

  /** Makes `pending` the reused read once it settles; a failed read is never reused. */
  const remember = (pending: Promise<GuestStatusRead>) => {
    cached = { read: pending, until: Number.POSITIVE_INFINITY }
    void pending.then(
      (answer) => {
        if (cached?.read !== pending) {
          return
        }
        if (reusable(answer.statuses)) {
          // Monotonic, so a wall-clock step back never keeps a read past its window.
          cached = { read: pending, until: clock.now() + cacheMs }
        } else {
          cached = undefined
        }
      },
      () => {
        if (cached?.read === pending) {
          cached = undefined
        }
      },
    )
  }

  const source: GuestStatusSource = () => {
    const time = clock.now()
    if (!cached || time >= cached.until) {
      remember(read(alone))
      alone = false
    }
    return cached!.read
  }

  source.invalidate = () => {
    cached = undefined
    alone = true
  }
  return source
}

function claudeView(
  status: ClaudeDisplayStatus | undefined,
  failure: ProviderSignInFailureDto | null,
): ClaudeProviderStatusDto {
  if (!status) {
    return { state: 'unknown', reason: 'worker_unavailable', last_sign_in_failure: failure }
  }
  switch (status.state) {
    case 'saved':
      return {
        state: 'saved',
        saved_at: status.saved_at,
        checked_at: status.checked_at,
        last_sign_in_failure: failure,
      }
    case 'not_saved':
      return { state: 'not_saved', checked_at: status.checked_at, last_sign_in_failure: failure }
    case 'unknown':
      return { state: 'unknown', reason: status.reason, last_sign_in_failure: failure }
  }
}

function codexView(
  status: CodexBridgeStatus | undefined,
  failure: ProviderSignInFailureDto | null,
): CodexProviderStatusDto {
  if (!status) {
    return { state: 'unknown', reason: 'worker_unavailable', last_sign_in_failure: failure }
  }
  if (status.state === 'unknown') {
    return { state: 'unknown', reason: status.reason, last_sign_in_failure: failure }
  }
  return {
    state: status.state,
    checked_at: status.checked_at,
    refreshing: status.refreshing,
    last_sign_in_failure: failure,
  }
}

/**
 * Each provider's sign-in status with its last-session line. The credential revision the guest
 * reports never reaches the API: saving needs the protected management read.
 */
export async function readProviderStatus(
  pool: Pool,
  config: ProcessingConfig,
  guest: GuestStatusSource,
  details?: { worker?: CredentialCommandContext['worker'] },
): Promise<ProviderStatusDto> {
  const [read, failures, credentials] = await Promise.all([
    guest(),
    lastSignInFailures(pool, config),
    details && vmAgentProfile(config.profileId)
      ? credentialStatus(pool, config, details.worker)
      : undefined,
  ])
  return {
    ...(credentials ? { credentials } : {}),
    claude: claudeView(read.statuses?.claude, failures.claude),
    codex: codexView(read.statuses?.codex, failures.codex),
    read_at: read.readAt.toISOString(),
  }
}
