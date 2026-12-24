/** What a session's last check that counted found. */
export type CheckResult = 'granted' | 'denied' | 'unusable'

/** What one check learned. Only `unreachable` says nothing about the user. */
export type CheckAnswer = CheckResult | 'unreachable'

export type AccessStatus = 'allowed' | 'access_denied' | 'access_unverified'

/** A granted check is used this long before InvenTree is asked again. */
export const FRESH_MS = 60 * 1000
/** A granted check is used this long while InvenTree is unreachable (PM-2). */
export const OUTAGE_MS = 15 * 60 * 1000
const DENIED_RECHECK_MS = 60 * 1000
const UNUSABLE_RECHECK_MS = 10 * 1000

/**
 * The result to store after an answer. Only a granting answer widens access: a denial outlasts an
 * unusable answer, and an unreachable InvenTree changes nothing.
 */
export function resultAfter(
  stored: CheckResult | undefined,
  answer: CheckAnswer,
): CheckResult | undefined {
  if (answer === 'unreachable' || (stored === 'denied' && answer === 'unusable')) {
    return stored
  }
  return answer
}

/**
 * Whether a stored result must be checked again before it is used. A check from the future means
 * the clock was set back, so its age proves nothing.
 */
export function isDue(stored: CheckResult | undefined, ageMs: number) {
  if (ageMs < 0) {
    return true
  }
  switch (stored) {
    case undefined:
      return true
    case 'granted':
      return ageMs >= FRESH_MS
    case 'denied':
      return ageMs >= DENIED_RECHECK_MS
    case 'unusable':
      return ageMs >= UNUSABLE_RECHECK_MS
  }
}

/** The access a stored result gives, once any check that was due has been tried. */
export function accessFrom(stored: CheckResult | undefined, ageMs: number): AccessStatus {
  if (stored === 'denied') {
    return 'access_denied'
  }
  const current = ageMs >= 0 && ageMs < OUTAGE_MS
  return stored === 'granted' && current ? 'allowed' : 'access_unverified'
}
