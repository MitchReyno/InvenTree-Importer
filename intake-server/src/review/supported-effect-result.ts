import type { SupportedEffectResultDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.ts'
import {
  STAGE_EFFECT_KINDS,
  type StageEffectKind,
} from '#/execution/effects/stage-effects-scope.ts'

type ResultState = Pick<
  SupportedEffectResultDto,
  'recovery_action' | 'conflict' | 'manual_inspection' | 'key_owner' | 'attribution_unreadable'
>

/**
 * What a supported effect offers once its run is inactive: verifying an attributed record,
 * resuming one proven not sent, or nothing. A recorded conflict offers nothing; a `/3` effect
 * left unknown with no attributed record can only be inspected in InvenTree. A `/4` link whose
 * read-back proved its key unowned offers its one resend.
 */
export function supportedEffectResultState(
  state: Pick<
    SupportedState,
    | 'kind'
    | 'certainty'
    | 'remotePks'
    | 'conflict'
    | 'keyOwner'
    | 'attributionUnreadable'
    | 'verification'
  >,
  run: { inactive: boolean; recoveryRequired: boolean },
): ResultState {
  if (state.conflict) {
    return {
      recovery_action: null,
      conflict: state.conflict,
      ...(state.keyOwner ? { key_owner: state.keyOwner } : {}),
    }
  }
  const unattributedUnknown = state.certainty === 'unknown' && state.remotePks.length === 0
  const inspection =
    unattributedUnknown &&
    (STAGE_EFFECT_KINDS.includes(state.kind as StageEffectKind) ||
      state.kind === 'stock_attachment')
      ? { manual_inspection: true as const }
      : {}
  const unreadable = state.attributionUnreadable ? { attribution_unreadable: true as const } : {}
  if (!run.inactive) {
    return { recovery_action: null, ...inspection, ...unreadable }
  }
  if (
    state.kind === 'link_stock_barcode' &&
    state.certainty === 'unknown' &&
    state.verification === 'missing_or_changed'
  ) {
    return { recovery_action: 'resend_link' }
  }
  if (state.certainty !== 'none' && state.remotePks.length === 1) {
    return { recovery_action: 'verify_effect' }
  }
  if (state.certainty === 'none' && !run.recoveryRequired) {
    return { recovery_action: 'resume_effect', ...unreadable }
  }
  return { recovery_action: null, ...inspection }
}
