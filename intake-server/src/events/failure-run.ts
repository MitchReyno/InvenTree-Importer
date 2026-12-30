import { log } from './log.ts'

/** A record's fields beside its event. */
type Fields = Record<string, unknown>

export interface FailureRun {
  /** Records the failure when it starts a run; later failures in the same run are silent. */
  failed(fields: Fields): void
  /** Ends a run with one recovery record. Call it only on evidence the failed work succeeded. */
  succeeded(fields?: Fields): void
  readonly failing: boolean
}

/**
 * One `failed` record, a warning, when a run of failures starts, and one `recovered` record, at
 * `info`, when it ends.
 */
export function failureRun(events: { failed: string; recovered: string }): FailureRun {
  let failing = false
  return {
    failed(fields) {
      if (!failing) {
        log.warn({ event: events.failed, ...fields })
      }
      failing = true
    },
    succeeded(fields) {
      if (failing) {
        log.info({ event: events.recovered, ...fields })
      }
      failing = false
    },
    get failing() {
      return failing
    },
  }
}

export interface KeyedFailureRun {
  /** Records a key's failure when it starts failing; its later failures are silent. */
  failed(key: string, fields: Fields): void
  /** Records the key's recovery if it was failing. Call it only when that key's own work went through. */
  succeeded(key: string, fields?: Fields): void
  /** Forgets a failing key without a record: its work ended for good or is no longer owed. */
  gone(key: string): void
  /** Forgets, as `gone` does, every failing key but these. */
  keep(keys: Iterable<string>): void
}

/**
 * A failure run per piece of work: one `failed` record when a key starts failing, and one
 * `recovered` record when that same key's work next goes through. Another key's success, or work
 * that only waited, is not recovery.
 */
export function keyedFailureRun(events: { failed: string; recovered: string }): KeyedFailureRun {
  const failing = new Set<string>()
  return {
    failed(key, fields) {
      if (!failing.has(key)) {
        log.warn({ event: events.failed, ...fields })
        failing.add(key)
      }
    },
    succeeded(key, fields) {
      if (failing.delete(key)) {
        log.info({ event: events.recovered, ...fields })
      }
    },
    gone(key) {
      failing.delete(key)
    },
    keep(keys) {
      const kept = new Set(keys)
      for (const key of failing) {
        if (!kept.has(key)) {
          failing.delete(key)
        }
      }
    },
  }
}
