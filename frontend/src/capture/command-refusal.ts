import { IntakeRequestError } from '@invimport/contracts/client'
import { classifyFailure, failureMessage } from '#/operator/command-failure'

/** Asks which company a name means, naming each. */
export const severalCompanies = (companies: readonly { pk: string; name: string }[]) =>
  `This batch has read more than one company by that name: ${companies
    .map(({ pk, name }) => `${name} (#${pk})`)
    .join(', ')}. Choose which one it is, then confirm again.`

/** Refusals only the field-answer route gives; each applied nothing. */
const ANSWER_REFUSALS: Record<string, string> = {
  invalid_field_answer:
    'That answer can’t be saved for this field. Check it and answer again; nothing was saved.',
  field_answers_unavailable: 'Questions can’t be answered for this batch now; nothing was saved.',
}

/**
 * What a failed capture command means for its kept input: another client saved first, the question
 * it answered moved on, a region isn't as it was shown, a proposed value is no longer offered, a company's name is several companies', a
 * definite refusal that applied nothing, or an outcome not known.
 */
export function captureCommandRefusal(
  error: unknown,
):
  | { kind: 'conflict' }
  | { kind: 'question_changed' }
  | { kind: 'region_changed'; message: string }
  | { kind: 'not_offered'; message: string }
  | { kind: 'company_ambiguous'; message: string }
  | { kind: 'refused'; message: string }
  | { kind: 'unknown' } {
  const failure = classifyFailure(error)
  if (failure.kind === 'conflict') {
    return { kind: 'conflict' }
  }
  if (failure.kind !== 'rejected') {
    return { kind: 'unknown' }
  }
  if (failure.code === 'field_question_changed') {
    return { kind: 'question_changed' }
  }
  if (failure.code === 'region_changed') {
    return { kind: 'region_changed', message: failureMessage(failure) }
  }
  if (failure.code === 'proposal_changed' || failure.code === 'proposed_values_unavailable') {
    return { kind: 'not_offered', message: failureMessage(failure) }
  }
  if (failure.code === 'company_ambiguous' && error instanceof IntakeRequestError) {
    return {
      kind: 'company_ambiguous',
      message: severalCompanies(error.companies ?? []),
    }
  }

  return {
    kind: 'refused',
    message: (failure.code && ANSWER_REFUSALS[failure.code]) || failureMessage(failure),
  }
}
