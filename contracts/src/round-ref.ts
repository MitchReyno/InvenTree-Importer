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

/**
 * What a round needs of the operator (`roundNeed`): to queue it, to recover it, to find out what
 * became of a write, or to settle what it never made.
 */
export const RoundNeed = Type.Union([
  Type.Literal('queue'),
  Type.Literal('recover'),
  Type.Literal('check'),
  Type.Literal('not_made'),
])
export type RoundNeedDto = Static<typeof RoundNeed>
