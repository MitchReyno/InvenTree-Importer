import { IntakeRequestError } from '@invimport/contracts/client'
import {
  classifyFailure,
  failureMessage,
  isDefiniteRefusal,
  refusedForAccess,
} from '#/operator/command-failure'

/** Refusals only the field-answer route gives; each applied nothing. */
const ANSWER_REFUSALS: Record<string, string> = {
  invalid_field_answer:
    'That answer can’t be saved for this field. Check it and answer again; nothing was saved.',
  field_answers_unavailable: 'Questions can’t be answered for this batch now; nothing was saved.',
}

/**
 * What a failed capture command means for its kept input: another client saved first, the question
 * it answered moved on, a definite refusal that applied nothing, or an outcome not known.
 */
export function captureCommandRefusal(
  error: unknown,
):
  | { kind: 'conflict' }
  | { kind: 'question_changed' }
  | { kind: 'refused'; message: string }
  | { kind: 'unknown' } {
  if (refusedForAccess(error)) {
    return { kind: 'refused', message: failureMessage(classifyFailure(error)) }
  }
  if (!(error instanceof IntakeRequestError)) {
    return { kind: 'unknown' }
  }
  if (error.status === 412) {
    return { kind: 'conflict' }
  }
  if (error.code === 'field_question_changed') {
    return { kind: 'question_changed' }
  }
  const answer = error.code ? ANSWER_REFUSALS[error.code] : undefined
  if (answer) {
    return { kind: 'refused', message: answer }
  }
  if (error.code && isDefiniteRefusal(error.code)) {
    return { kind: 'refused', message: failureMessage(classifyFailure(error)) }
  }
  return { kind: 'unknown' }
}
