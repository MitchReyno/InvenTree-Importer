import { Type, type Static } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import { Id, Revision } from './scalars.ts'

/** An import round of the batch, by its number and its run. */
export const RoundRef = object({
  round_number: Revision,
  /** Null for a run the reader may not open. */
  run_id: Type.Union([Id, Type.Null()]),
})
export type RoundRefDto = Static<typeof RoundRef>
