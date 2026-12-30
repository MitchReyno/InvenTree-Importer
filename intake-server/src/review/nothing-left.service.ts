import type { SupportedState } from '#/execution/effects/effects-state.service.ts'

/** A lot of the round that a step could be for, as the batch has it now. */
export interface StepLot {
  retired: boolean
  excluded: boolean
  /** A round has it, this one or a later one. */
  held: boolean
}

/** A step its round never made. */
export interface UnmadeStep {
  ruledOutBy: SupportedState['ruledOutBy']
  /** Every lot that could be who it was for. */
  lots: readonly StepLot[]
  /** What it was for was made by this round, so no later one can send it. */
  onlyByHand: boolean
}

/**
 * Whether nobody has anything left to do about a step no later round took up: it needed a record the
 * operator kept, or every lot it could be for is left out. Anything else still asks, since this
 * doesn't know which lot asked for a step or whether the change is still wanted.
 */
// TODO(#1505): a change that was cleared, or that a later round left out, still asks.
export function nothingLeft({ ruledOutBy, lots, onlyByHand }: UnmadeStep) {
  // Keeping a record says at once that nothing which needs it is sent.
  if (ruledOutBy === 'kept_as_found') {
    return lots.every((lot) => lot.retired || lot.excluded || lot.held)
  }
  return !onlyByHand && lots.length > 0 && lots.every((lot) => lot.excluded && !lot.held)
}
