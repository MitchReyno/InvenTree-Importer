import { eventSpec, type EventCode, type FieldsOf } from './catalogue.ts'
import { log as processLog, type EventLog } from './log.ts'

/**
 * Writes one event to the logger a caller passed, or to the process's logger when it passed none,
 * as a caller that already writes through `log` does.
 */
function writeEvent<E extends EventCode>(
  log: EventLog | undefined,
  event: E,
  fields?: FieldsOf<E>,
) {
  if (log) {
    log.write(event, fields)
  } else {
    processLog[eventSpec(event).level]({ event, ...fields })
  }
}

export interface FailureRun<F extends EventCode, R extends EventCode> {
  /** Records the failure when it starts a run; later failures in the same run are silent. */
  failed(fields: FieldsOf<F>): void
  /** Ends a run with one recovery record. Call it only on evidence the failed work succeeded. */
  succeeded(fields?: FieldsOf<R>): void
  readonly failing: boolean
}

/** One `failed` record when a run of failures starts, and one `recovered` record when it ends. */
export function failureRun<F extends EventCode, R extends EventCode>(
  log: EventLog | undefined,
  events: { failed: F; recovered: R },
): FailureRun<F, R> {
  let failing = false
  return {
    failed(fields) {
      if (!failing) {
        writeEvent(log, events.failed, fields)
      }
      failing = true
    },
    succeeded(fields) {
      if (failing) {
        writeEvent(log, events.recovered, fields)
      }
      failing = false
    },
    get failing() {
      return failing
    },
  }
}

export interface KeyedFailureRun<F extends EventCode, R extends EventCode> {
  /** Records a key's failure when it starts failing; its later failures are silent. */
  failed(key: string, fields: FieldsOf<F>): void
  /** Records the key's recovery if it was failing. Call it only when that key's own work went through. */
  succeeded(key: string, fields?: FieldsOf<R>): void
  /** Forgets a failing key without a record: its work ended for good or is no longer owed. */
  gone(key: string): void
}

/**
 * A failure run per piece of work: one `failed` record when a key starts failing, and one
 * `recovered` record when that same key's work next goes through. Another key's success, or work
 * that only waited, is not recovery.
 */
export function keyedFailureRun<F extends EventCode, R extends EventCode>(
  log: EventLog | undefined,
  events: { failed: F; recovered: R },
): KeyedFailureRun<F, R> {
  const failing = new Set<string>()
  return {
    failed(key, fields) {
      if (!failing.has(key)) {
        writeEvent(log, events.failed, fields)
        failing.add(key)
      }
    },
    succeeded(key, fields) {
      if (failing.delete(key)) {
        writeEvent(log, events.recovered, fields)
      }
    },
    gone(key) {
      failing.delete(key)
    },
  }
}
