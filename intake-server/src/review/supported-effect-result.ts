import type { SupportedEffectResultDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { isCompanyPartKind } from '#/execution/effects/existing-part-changes.ts'
import { resumable } from '#/execution/effects/state-rules.ts'
import { stepRecovery, type StepState } from '#/execution/effects/step-recovery.ts'
import {
  STAGE_EFFECT_KINDS,
  type StageEffectKind,
} from '#/execution/effects/stage-effects-scope.ts'

type ResultState = Pick<
  SupportedEffectResultDto,
  | 'recovery_action'
  | 'conflict'
  | 'manual_inspection'
  | 'key_owner'
  | 'existing_record'
  | 'attribution_unreadable'
  | 'target_deleted'
  | 'dependency_conflict'
  | 'parent_deleted'
>

/**
 * What a supported effect offers once its run is inactive: verifying an attributed record, resuming
 * one proven not sent, or nothing. A recorded conflict offers nothing, and neither does an unsent
 * effect that needs a record proven deleted, or a step of its run that conflicted; a `/3` effect
 * left unknown with no attributed record can only be inspected in InvenTree. An unknown link or
 * tags step offers whatever `stepRecovery` decides: a verification, a resend or a link's settle.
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
    | 'dependencyUnconfirmed'
    | 'recordDeleted'
    | 'targetDeleted'
    | 'dependencyConflict'
    | 'parentDeleted'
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
    }
  }
  if (state.targetDeleted) {
    return { recovery_action: null, target_deleted: true }
  }
  if (state.dependencyConflict) {
    return { recovery_action: null, dependency_conflict: true }
  }
  // TODO(#1244): the operator can't settle one of these after inspecting it.
  // TODO(#1251): the other creates don't say which record to look for.
  const unattributedUnknown = state.certainty === 'unknown' && state.remotePks.length === 0
  const inspection =
    unattributedUnknown &&
    (STAGE_EFFECT_KINDS.includes(state.kind as StageEffectKind) ||
      isCompanyPartKind(state.kind) ||
      state.kind === 'stock_attachment' ||
      state.kind === 'manufacturer_datasheet')
      ? { manual_inspection: true as const }
      : {}
  const parent = state.parentDeleted ? { parent_deleted: true as const } : {}
  const unreadable = state.attributionUnreadable ? { attribution_unreadable: true as const } : {}
  if (!run.inactive) {
    return { recovery_action: null, ...inspection, ...parent, ...unreadable }
  }
  const choice = stepRecovery(state, states)
  if (choice) {
    return { recovery_action: choice }
  }
  if (state.certainty !== 'none' && state.remotePks.length === 1) {
    return { recovery_action: 'verify_effect', ...parent }
  }
  // A stock step runs only after its line and link are confirmed, so until then it offers no resume.
  if (resumable(state) && !run.recoveryRequired) {
    return { recovery_action: 'resume_effect', ...unreadable }
  }
  return { recovery_action: null, ...inspection, ...parent, ...unreadable }
}
