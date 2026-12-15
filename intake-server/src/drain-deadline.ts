import type { EventLog } from '#/events/log.ts'
import { log } from '#/events/log.ts'

/** How long a stopping web process may drain before it exits anyway. */
export const WEB_DRAIN_DEADLINE_MS = 10_000

/**
 * Exits the process if it is still alive `ms` after its drain began. A database peer that stalls
 * rather than fails can hold a query, and so the server's close, or leave a half-closed socket
 * that keeps the event loop alive; the deadline bounds both. The timer is unref'd, so a drain
 * that finishes lets the process exit without waiting for it.
 */
export function exitAfterDrainDeadline(
  _log: EventLog,
  ms = WEB_DRAIN_DEADLINE_MS,
  exit: (code: number) => void = (code) => process.exit(code),
) {
  const timer = setTimeout(() => {
    log.error({ event: 'web_drain_timed_out', deadline_ms: ms })
    exit(1)
  }, ms)
  timer.unref()
  return timer
}
