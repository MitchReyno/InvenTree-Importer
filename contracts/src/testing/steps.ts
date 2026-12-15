import { Type } from '@sinclair/typebox'

import { CaptureSnapshot } from '../capture.ts'
import { Id } from '../scalars.ts'

const INT64_MAX = 9223372036854775807n

/** A revision raise names an ID and rises by a positive whole number. */
const Raise = Type.Integer({ minimum: 1 })
// Written out, as TypeBox's `Record` drops the key's pattern; every key must be an ID.
const Raises = Type.Unsafe<Readonly<Record<string, number>>>({
  type: 'object',
  patternProperties: { [Id.pattern!]: Raise },
  additionalProperties: false,
})
const Events = Type.Integer({ minimum: 0 })

/** The step a caller describes, checked whole so `null`, an empty ID or a stray key is refused. */
export const CaptureStepInput = Type.Object(
  {
    events: Events,
    batch: Type.Optional(Raise),
    lots: Type.Optional(Raises),
    parts: Type.Optional(Raises),
  },
  { additionalProperties: false },
)

export const ProcessingStepInput = Type.Object(
  { events: Events, jobs: Type.Optional(Raises), capture: Type.Optional(CaptureSnapshot) },
  { additionalProperties: false },
)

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

/** A step that raises a revision commits at least one event. */
export function checkEvents(events: number, raisesRevision: boolean): void {
  if (raisesRevision && events === 0) {
    throw new Error('step_revision_without_event')
  }
}
