import {
  MAX_MATCHING_STOCK,
  type EffectAnswersDto,
  type SupportedEffectResultDto,
} from '@invimport/contracts'
import {
  answerOffered,
  notMadeFrom,
  recordLost,
  type AnswerFacts,
  type AnswerState,
} from '#/execution/effects/create-answers.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { isCheckable } from '#/execution/effects/order-recovery.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { stepRecovery, type StepState } from '#/execution/effects/step-recovery.ts'
import type { SupportedConflictReason } from '#/execution/schema.ts'
import { clock } from '#/time/clock.ts'

type ResultState = Pick<
  SupportedEffectResultDto,
  | 'recovery_action'
  | 'conflict'
  | 'effect_answers'
  | 'effect_answered_at'
  | 'key_owner'
  | 'existing_record'
  | 'attribution_unreadable'
  | 'target_deleted'
  | 'not_sent_because'
  | 'parent_deleted'
  | 'moved_to_part'
>

/**
 * What a supported effect offers once its run is inactive: verifying an attributed record,
 * resuming one proven not sent, or nothing. A recorded conflict offers nothing, and neither does
 * an unsent effect that needs a record deleted, never made or kept as found. An unknown link, tags
 * step, issue, completion or lost receive offers whatever `stepRecovery` decides: a verification, a
 * resend or a settle. Any other
 * unknown effect also says which answers the operator can give (`answerOffered`).
 */
export function supportedEffectResultState(
  state: Pick<
    SupportedState,
    | 'kind'
    | 'certainty'
    | 'remotePks'
    | 'conflict'
    | 'keyOwner'
    | 'existingRecord'
    | 'attributionUnreadable'
    | 'verification'
    | 'operationKey'
    | 'linkFacts'
    | 'tagsFacts'
    | 'orderFacts'
    | 'dependencyUnconfirmed'
    | 'recordDeleted'
    | 'targetDeleted'
    | 'parentDeleted'
    | 'movedToPart'
    | 'rejected'
    | 'ruledOutBy'
    | 'conflictAt'
    | 'answerFacts'
  >,
  run: { inactive: boolean; recoveryRequired: boolean },
  /** Every effect of the run: a resend is offered only while nothing else is unknown. */
  states: readonly StepState[],
): ResultState {
  if (state.conflict) {
    return {
      recovery_action: null,
      conflict: state.conflict,
      ...(state.keyOwner ? { key_owner: state.keyOwner } : {}),
      ...(state.existingRecord ? { existing_record: state.existingRecord } : {}),
      ...(ANSWERED.has(state.conflict) && state.conflictAt
        ? { effect_answered_at: state.conflictAt.toISOString() }
        : {}),
    }
  }
  if (state.targetDeleted) {
    return { recovery_action: null, target_deleted: true }
  }
  if (state.ruledOutBy) {
    return { recovery_action: null, not_sent_because: state.ruledOutBy }
  }
  const moved = state.movedToPart ? { moved_to_part: state.movedToPart } : {}
  const parent = state.parentDeleted ? { parent_deleted: true as const, ...moved } : {}
  const unreadable = state.attributionUnreadable ? { attribution_unreadable: true as const } : {}
  if (!run.inactive) {
    return { recovery_action: null, ...parent, ...unreadable }
  }
  const answers = state.answerFacts
    ? { effect_answers: effectAnswers(state, state.answerFacts, clock.wallNow()) }
    : {}
  const choice = stepRecovery(state, states)
  if (choice) {
    return { recovery_action: choice }
  }
  if (isCheckable(state)) {
    return { recovery_action: 'verify_effect', ...answers, ...parent }
  }
  // A stock step runs only after its line and link are confirmed, so until then it offers no resume.
  if (resumable(state) && !run.recoveryRequired) {
    return { recovery_action: 'resume_effect', ...unreadable }
  }
  return { recovery_action: null, ...answers, ...parent, ...unreadable }
}

/** The conflicts that are the operator's own answer. */
const ANSWERED: ReadonlySet<SupportedConflictReason> = new Set([
  'create_not_made',
  'record_kept_as_found',
])
/** The most fields `EffectRecordCheck.fields` holds. */
const MAX_FIELDS = 8

function effectAnswers(state: AnswerState, facts: AnswerFacts, now: Date): EffectAnswersDto {
  const { check } = facts
  return {
    lost: recordLost(state)
      ? {
          not_made_from: notMadeFrom(facts).toISOString(),
          not_made_ready: answerOffered(state, 'settle_not_made', now),
          matching_stock: facts.matchingStock.slice(0, MAX_MATCHING_STOCK).map((item) => ({
            pk: item.pk,
            quantity: item.quantity,
            location_pk: item.location,
            batch: item.batch,
            inventree_created: item.created,
          })),
          stock_unread: facts.stockUnread,
        }
      : null,
    check: check && {
      remote_pk: check.remotePk,
      found: check.found,
      fields: check.fields.slice(0, MAX_FIELDS),
      keepable: answerOffered(state, 'keep_as_found', now),
    },
  }
}
