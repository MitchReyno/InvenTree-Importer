/** A revision or cursor sequence raised by `by`; both are int64 decimal strings. */
export function raised(value: string, by: number): string {
  return (BigInt(value) + BigInt(by)).toString()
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
