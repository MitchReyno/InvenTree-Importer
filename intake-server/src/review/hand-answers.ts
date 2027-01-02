import type { HandAnswerDto, ManualRunDto, SupportedEffectResultDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { neverMade } from '#/execution/effects/state-rules.ts'
import type { HandRecordRow } from './hand-records.repository.ts'
import type { Again } from './round-outcomes.service.ts'

/** What can be said of a step by hand, or what was. Never both. */
export type HandFacts = Pick<SupportedEffectResultDto, 'hand_answers' | 'hand_record'>

/** A step no round can send (`stuckSteps`). */
export interface StuckStep {
  state: SupportedState
  /** The record in InvenTree it goes on, while that is known (`stepRecords`). */
  goesOn: SupportedEffectResultDto['goes_on']
  way: Again | undefined
  /** A lot that wants it can still go into a round, which then needs what this was to make. */
  isAwaited: boolean
}

/** Kinds Added never says to do in InvenTree instead. */
const NEVER_BY_HAND: ReadonlySet<string> = new Set(['create_order_line', 'issue_order'])

/**
 * Whether it is certain that a step made nothing. One that was sent, and then stopped for what
 * InvenTree had by then, may still land. An order left as it was hadn't moved after either send.
 */
const madeNothing = ({ state, way }: StuckStep) =>
  neverMade(state) ||
  state.conflict === 'order_left_as_is' ||
  // Never sent, and accounted for only because its stock line was never made (`preparedAgain`).
  (way !== undefined && state.certainty === 'none' && !state.conflict && !state.createIntentId)

const isOver = (state: ManualRunDto['state']) =>
  state === 'settled_complete' || state === 'settled_incomplete'

function answersFor({ state, goesOn }: StuckStep): HandAnswerDto[] {
  const canBeDone = goesOn && !goesOn.deleted && !NEVER_BY_HAND.has(state.kind)
  return canBeDone ? ['done', 'nothing_to_do'] : ['nothing_to_do']
}

/**
 * The operator's answer to a step no round can send, while it counts, or what they can answer. One
 * given before a lot chose the step's value again is about the old choice, so it no longer counts.
 */
export function handFacts(
  step: StuckStep,
  roundState: ManualRunDto['state'],
  latest: HandRecordRow | undefined,
  chosenSince: (at: Date) => boolean,
): HandFacts {
  if (!madeNothing(step) || (!step.goesOn && step.isAwaited)) {
    return {}
  }
  if (latest?.answer && !chosenSince(latest.created_at)) {
    return {
      hand_record: { answer: latest.answer, answered_at: latest.created_at.toISOString() },
    }
  }
  if (!isOver(roundState) || step.way?.needs_nobody) {
    return {}
  }
  return { hand_answers: answersFor(step) }
}
