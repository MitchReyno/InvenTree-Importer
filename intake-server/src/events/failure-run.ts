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
