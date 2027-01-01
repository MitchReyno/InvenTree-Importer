import type { SupportedState } from './effects-state.service.ts'
import { dependencyMet } from './state-rules.ts'

/** What a tags step's recovery depends on, derived from its journal in insert order. */
export interface TagsFacts {
  /** The `sequence` of the latest update that may have reached InvenTree. */
  latestSend: number | null
  /** The latest read-back receipt. */
  receipt: { sequence: number; outcome: 'matches' | 'missing_or_changed' | 'unavailable' } | null
  /** The step's stock line and link, whose attribution gates a resend here and in apply. */
  dependencies: readonly string[]
}

export type TagsState = Pick<
  SupportedState,
  | 'operationKey'
  | 'kind'
  | 'certainty'
  | 'remotePks'
  | 'conflict'
  | 'tagsFacts'
  | 'verification'
  | 'recordDeleted'
>

export type TagsRecovery = 'resend_tags' | 'verify_effect'

/**
 * The one recovery an unknown tags step offers: a resend once a read-back after its latest update
 * found no tags on the item, else another read-back. An update sets the same tags however often it
 * lands, so resends aren't limited.
 */
export function tagsRecovery(state: TagsState, states: readonly TagsState[]): TagsRecovery | null {
  const facts = state.tagsFacts
  const recoverable =
    state.kind === 'stock_tags' &&
    !state.conflict &&
    state.certainty === 'unknown' &&
    state.remotePks.length === 1
  if (!recoverable || !facts) {
    return null
  }
  const noTags =
    facts.receipt?.outcome === 'missing_or_changed' &&
    facts.receipt.sequence > (facts.latestSend ?? 0)
  const attributed = facts.dependencies.every((key) =>
    dependencyMet(
      state.kind,
      states.find((item) => item.operationKey === key),
    ),
  )
  const otherUnknown = states.some(
    (item) => item.certainty === 'unknown' && item.operationKey !== state.operationKey,
  )
  return noTags && attributed && !otherUnknown ? 'resend_tags' : 'verify_effect'
}
