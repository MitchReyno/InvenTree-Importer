import type { ManualRunDto } from '@invimport/contracts'

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS

/** The server's time and this browser's differ a little even when both are right. */
const MARGIN_MS = SECOND_MS

/** How soon to ask again when the server still says it is too early: this clock is ahead of it. */
const RETRY_MS = 10 * SECOND_MS

/** The longest wait for a read, since this clock can be behind the server's by any amount. */
const LONGEST_MS = MINUTE_MS

/**
 * How long until the runs should be read again, so that “Nothing was made” is offered once the
 * server takes it: a finished run sends no update when that time comes. False when none waits.
 */
export function answerReadIn(runs: readonly ManualRunDto[], now: number): number | false {
  const waits = runs
    .flatMap((run) => run.supported_effects ?? [])
    .map((effect) => effect.effect_answers?.lost)
    .filter((lost) => lost && !lost.not_made_ready)
    .map((lost) => {
      const left = Date.parse(lost!.not_made_from) - now
      return left > 0 ? Math.min(left + MARGIN_MS, LONGEST_MS) : RETRY_MS
    })
  return waits.length ? Math.min(...waits) : false
}

/** The first whole minute at which the server takes the answer, for a text that shows no seconds. */
export function answerMinute(from: string) {
  return new Date(Math.ceil(Date.parse(from) / MINUTE_MS) * MINUTE_MS).toISOString()
}
