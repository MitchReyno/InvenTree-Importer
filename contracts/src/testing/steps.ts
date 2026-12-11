const INT64_MAX = 9223372036854775807n

/**
 * A revision or cursor sequence raised by `by`. Both are PostgreSQL `bigint` columns, so a raise
 * past the int64 maximum fails on the server (`db/authority.ts`) and is refused here.
 */
export function raised(value: string, by: number): string {
  const next = BigInt(value) + BigInt(by)
  if (next > INT64_MAX) {
    throw new Error(`step_counter_overflow: ${value} raised by ${by} passes the int64 maximum`)
  }
  return next.toString()
}

/** How many events a step commits; a step that raises a revision commits at least one. */
export function checkEvents(events: number, raisesRevision: boolean): void {
  if (!Number.isInteger(events) || events < 0) {
    throw new Error('step_events_invalid')
  }
  if (raisesRevision && events === 0) {
    throw new Error('step_revision_without_event')
  }
}

export function checkRaise(by: number | undefined): void {
  if (by !== undefined && (!Number.isInteger(by) || by < 1)) {
    throw new Error('step_raise_invalid')
  }
}
