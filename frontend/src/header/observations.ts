import type { ConnectionStatusDto, HeaderWorkDto } from '@invimport/contracts'

import type { ServerScope } from '#/queries/scope'

/** The connection read's interval while its target is reachable or refused. */
export const HEADER_POLL_MS = 30_000
/** How long a work or connection observation stays current. */
export const HEADER_FRESH_MS = 60_000
/**
 * The work read's interval while the live channel is healthy. Lane occupancy includes claims in
 * other target contexts, which no subscribed stream hints, so a successful read every 45 s keeps
 * it, and Resume, current within `HEADER_FRESH_MS`.
 */
export const OCCUPANCY_VERIFY_MS = 45_000

export function assertHeaderScope(
  value: { actor_id: string; target_id: string; target_context_id: string },
  scope: ServerScope,
) {
  if (
    value.actor_id !== scope.actorId ||
    value.target_id !== scope.targetId ||
    value.target_context_id !== scope.targetContextId
  ) {
    throw new Error('header_scope_mismatch')
  }
}

const CLOCK_SKEW_TOLERANCE_MS = 5000

export function timestampFresh(timestamp: number, now: number, maximumAge = HEADER_FRESH_MS) {
  return (
    Number.isFinite(timestamp) &&
    timestamp <= now + CLOCK_SKEW_TOLERANCE_MS &&
    now - timestamp < maximumAge
  )
}

export function observationFresh(at: string | null, now: number) {
  return timestampFresh(at === null ? NaN : Date.parse(at), now)
}

export function safeTargetNavigation(value: string | null | undefined) {
  if (!value) {
    return null
  }
  try {
    const url = new URL(value)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    ) {
      return null
    }
    return url.href
  } catch {
    return null
  }
}

export type TargetTone = 'ok' | 'info' | 'warn' | 'bad' | 'muted'

/** Connection text, its tone and a short phone-width word. Stale data is never `ok`. */
export type TargetStatus = { summary: string; tone: TargetTone; short: string }

const UNKNOWN: TargetStatus = {
  summary: 'InvenTree status unknown',
  tone: 'muted',
  short: 'Unknown',
}
const UNAVAILABLE: TargetStatus = {
  summary: 'InvenTree unreachable',
  tone: 'bad',
  short: 'Offline',
}

export function targetStatus(
  target: ConnectionStatusDto['target'] | undefined,
  unavailable: boolean,
  now: number,
  disconnected = false,
): TargetStatus {
  if (disconnected) {
    return { summary: 'No connection to Intake', tone: 'bad', short: 'Intake offline' }
  }
  if (unavailable) {
    return { summary: 'Intake service degraded', tone: 'warn', short: 'Degraded' }
  }
  if (!target) {
    return { summary: 'Reading connection…', tone: 'muted', short: 'Reading…' }
  }
  if (target.state === 'unconfigured') {
    return { summary: 'InvenTree target unconfigured', tone: 'muted', short: 'Not set up' }
  }
  if (!target.observed_at || target.freshness === 'unobserved') {
    return UNKNOWN
  }
  if (target.freshness === 'stale' || !observationFresh(target.observed_at, now)) {
    return { summary: 'InvenTree status stale', tone: 'warn', short: 'Stale' }
  }
  if (target.state === 'reachable' && target.kind === 'owned_test') {
    // The one place the test target is named outside Changes.
    return { summary: 'Test InvenTree', tone: 'info', short: 'Test' }
  }
  if (target.state === 'reachable') {
    const safeUrl = safeTargetNavigation(target.navigation_url)
    if (safeUrl) {
      const hostname = new URL(safeUrl).hostname
      return { summary: hostname, tone: 'ok', short: hostname }
    }
    return { summary: 'InvenTree connected', tone: 'ok', short: 'Connected' }
  }
  if (target.state === 'unavailable' && target.failure_code === 'unauthorized') {
    return { summary: 'InvenTree refused the token', tone: 'bad', short: 'Refused' }
  }
  if (
    target.state === 'unavailable' &&
    (target.root_responded ||
      ['http_error', 'unexpected_response', 'redirect_refused'].includes(target.failure_code ?? ''))
  ) {
    return {
      summary: 'InvenTree responded; inventory read unavailable',
      tone: 'warn',
      short: 'Read failed',
    }
  }
  if (target.state === 'unavailable') {
    return UNAVAILABLE
  }

  return UNKNOWN
}

export function targetSummary(
  target: ConnectionStatusDto['target'] | undefined,
  unavailable: boolean,
  now: number,
) {
  return targetStatus(target, unavailable, now).summary
}

export function preferredWork(value: HeaderWorkDto | undefined, batchId?: string) {
  const work = value?.work ?? []
  const current = work.filter((item) => item.batch_id === batchId)
  const candidates = current.length ? current : work
  return (
    candidates.find(
      (item) =>
        item.state === 'running' ||
        item.state === 'stopping' ||
        (item.kind === 'processing' && item.occupies_lane),
    ) ??
    candidates.find(
      (item) => !['ready', 'cancelled', 'superseded', 'settled_complete'].includes(item.state),
    ) ??
    candidates[0]
  )
}

/** The target as it stands before any probe with the new token has answered. */
export function unobserved(target: ConnectionStatusDto['target']): ConnectionStatusDto['target'] {
  return {
    ...target,
    state: 'unknown',
    freshness: 'unobserved',
    observed_at: null,
    failure_code: null,
    // The old token's read of the version describes nothing yet.
    version: null,
  }
}
