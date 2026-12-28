/** How long value notices settle before they alone wake an idle session. */
export interface NoticePeriods {
  /** The newest must be this old, so a run of the operator's edits is told in one turn. */
  quietMs: number
  /** One this old wakes the session however many follow, so steady edits can't hold it asleep. */
  maxWaitMs: number
}

export const VALUE_NOTICE_QUIET_MS = 60_000
export const VALUE_NOTICE_MAX_WAIT_MS = 300_000

export const NOTICE_PERIODS: NoticePeriods = {
  quietMs: VALUE_NOTICE_QUIET_MS,
  maxWaitMs: VALUE_NOTICE_MAX_WAIT_MS,
}
