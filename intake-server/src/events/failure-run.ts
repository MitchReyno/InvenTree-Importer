import type { EventCode, FieldsOf } from './catalogue.ts'
import type { EventLog } from './log.ts'

export interface FailureRun<F extends EventCode, R extends EventCode> {
  /** Records the failure when it starts a run; later failures in the same run are silent. */
  failed(fields: FieldsOf<F>): void
  /** Ends a run with one recovery record. Call it only on evidence the failed work succeeded. */
  succeeded(fields?: FieldsOf<R>): void
  readonly failing: boolean
}

/** One `failed` record when a run of failures starts, and one `recovered` record when it ends. */
export function failureRun<F extends EventCode, R extends EventCode>(
  log: EventLog,
  events: { failed: F; recovered: R },
): FailureRun<F, R> {
  let failing = false
  return {
    failed(fields) {
      if (!failing) {
        log.write(events.failed, fields)
      }
      failing = true
    },
    succeeded(fields) {
      if (failing) {
        log.write(events.recovered, fields)
      }
      failing = false
    },
    get failing() {
      return failing
    },
  }
}

/** How a failed key left its run: its work succeeded, or it is no longer owed. */
export type KeyDeparture = 'succeeded' | 'gone'

export interface KeyedFailureRun<F extends EventCode, R extends EventCode> {
  /** Records a key's failure when it starts failing; its later failures are silent. */
  failed(key: string, fields: FieldsOf<F>): void
  /** A failed key's work succeeded, or persisted state shows it is no longer owed. */
  left(key: string, how: KeyDeparture): void
  /** The keys still failing. */
  keys(): string[]
  /**
   * Ends the run once every failed key has left, with one recovery record if any left by
   * succeeding. Work that never ran, such as a paused batch's, keeps its key and the run open.
   */
  endOfPass(fields?: FieldsOf<R>): void
}

/**
 * A failure run over separate pieces of work: one `failed` record per key that starts failing,
 * and one `recovered` record when the last failed key leaves. Another key's success is not
 * recovery.
 */
export function keyedFailureRun<F extends EventCode, R extends EventCode>(
  log: EventLog,
  events: { failed: F; recovered: R },
): KeyedFailureRun<F, R> {
  const failing = new Set<string>()
  let open = false
  let succeeded = false
  return {
    failed(key, fields) {
      if (!failing.has(key)) {
        log.write(events.failed, fields)
        failing.add(key)
      }
      open = true
    },
    left(key, how) {
      if (failing.delete(key) && how === 'succeeded') {
        succeeded = true
      }
    },
    keys() {
      return [...failing]
    },
    endOfPass(fields) {
      if (!open || failing.size > 0) {
        return
      }
      if (succeeded) {
        log.write(events.recovered, fields)
      }
      open = false
      succeeded = false
    },
  }
}
