import { Type, type Static } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import { StepOutcome } from './round-steps.ts'
import { Id, IsoTime, PositivePk } from './scalars.ts'

/** InvenTree's statuses of an order, and `deleted` for one that is no longer there. */
export const ORDER_STATUSES = [
  'pending',
  'placed',
  'on_hold',
  'complete',
  'cancelled',
  'lost',
  'returned',
  'deleted',
] as const

/** A round's order, as the round's own journal has it. */
export const RoundOrder = object({
  /** Which order of the batch it is, as in the batch's settings. */
  draft_id: Id,
  /** Null until InvenTree is known to have it. */
  pk: Type.Union([PositivePk, Type.Null()]),
  /** InvenTree's own number for it, such as PO-0012; null while it was never read. */
  number: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
  /** What became of the order in the round that makes it; absent from one that adds to it. */
  made: Type.Optional(StepOutcome),
  /** What the round's last look found, which someone may have changed since. */
  last_read: Type.Union([
    object({
      status: Type.Union(ORDER_STATUSES.map((status) => Type.Literal(status))),
      read_at: IsoTime,
    }),
    Type.Null(),
  ]),
})

export type RoundOrderDto = Static<typeof RoundOrder>
export type OrderStatus = (typeof ORDER_STATUSES)[number]
