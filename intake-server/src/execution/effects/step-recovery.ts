import { linkRecovery, type LinkRecovery, type LinkState } from './link-recovery.ts'
import { orderRecovery, type OrderRecovery, type OrderStepState } from './order-recovery.ts'
import { tagsRecovery, type TagsRecovery, type TagsState } from './tags-recovery.ts'

export type StepState = LinkState & TagsState & OrderStepState

/** Recoveries offered by a step's own rule; the rest offer a resume or a verification. */
const STEP_CHOICES = [
  'resend_link',
  'settle_without_link',
  'resend_tags',
  'resend_receive',
  'settle_not_received',
  'resend_order_action',
  'leave_order_as_is',
] as const
export type StepChoice = (typeof STEP_CHOICES)[number]

export function isStepChoice(kind: unknown): kind is StepChoice {
  return (STEP_CHOICES as readonly unknown[]).includes(kind)
}

/**
 * The one recovery an unknown link, tags step, receive, issue or completion offers. Review's offer,
 * recovery selection, the runner and the journal's resend check all ask this.
 */
export function stepRecovery(
  state: StepState,
  states: readonly StepState[],
): LinkRecovery | TagsRecovery | OrderRecovery | null {
  return linkRecovery(state, states) ?? tagsRecovery(state, states) ?? orderRecovery(state, states)
}

/** A recovery as the operator selected it: the effect and what to do with it. */
export interface SelectedKind {
  operationKey: string
  kind: string
}

/** Whether a dispatch selects only step choices; a start selects nothing. */
export function onlyStepChoices(selected: readonly SelectedKind[]) {
  return selected.length > 0 && selected.every(({ kind }) => isStepChoice(kind))
}

/** Judges step choices by the rule that offered them, on the run's current states. */
export function stepChoicesOffered(
  selected: readonly SelectedKind[],
  states: readonly StepState[],
) {
  return selected.every(({ operationKey, kind }) => {
    const state = states.find((item) => item.operationKey === operationKey)
    return state !== undefined && stepRecovery(state, states) === kind
  })
}
