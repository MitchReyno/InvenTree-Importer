import { IntakeRequestError } from '@invimport/contracts/client'
import { definiteRefusal } from '#/operator/command-failure'
import type {
  AnswerEffectDto,
  QuestionStepAnswerDto,
  QuestionStepValueDto,
  SessionAnswerPayloadDto,
  SessionAnswerStepValueDto,
} from '@invimport/contracts'

/** A step as Needs you and the attention read describe it: its kind and how many options. */
type StepKind = { kind: QuestionStepAnswerDto['kind']; options?: number }

/** "3 steps", "choose one of 2", "a number" or "in words", after the question's title. */
export function questionKindLabel(steps: readonly StepKind[]) {
  if (steps.length > 1) {
    return `${steps.length} steps`
  }
  const [step] = steps
  switch (step.kind) {
    case 'choice':
      return `choose one of ${step.options}`
    case 'number':
      return 'a number'
    case 'text':
      return 'in words'
  }
}

export function stepKinds(steps: readonly { answer: QuestionStepAnswerDto }[]): StepKind[] {
  return steps.map(({ answer }) =>
    answer.kind === 'choice' ? { kind: 'choice', options: answer.options.length } : answer,
  )
}

/** The agent's assumptions, one per step. */
export function assumptionLine(assumptions: readonly string[]) {
  return assumptions.join(' · ')
}

type AnswerValue = QuestionStepValueDto | SessionAnswerStepValueDto

/** One step's answer in words, with a choice's label looked up when the value carries none. */
export function stepAnswerText(value: AnswerValue, optionLabel?: (id: string) => string) {
  switch (value.kind) {
    case 'choice':
      if ('option_id' in value) {
        return 'label' in value ? value.label : (optionLabel?.(value.option_id) ?? value.option_id)
      }
      return value.other
    case 'number':
      return `${value.value} ${value.basis}`
    case 'text':
      return value.text
  }
}

/** What an answer said, for the chat: each step's value in order. */
export function answerPayloadText(payload: SessionAnswerPayloadDto) {
  return payload.steps.map((step) => stepAnswerText(step.value)).join(' · ')
}

/** An answer whose request got no response: it may be saved, so only it may be sent again. */
export const ANSWER_NOT_CONFIRMED =
  'Not sent: the server didn’t answer, so it may or may not be saved. Your answer is kept; Try again sends this same answer, and discard clears only the local draft.'

/** The question moved on: closed, saved with another answer, gone, or its saved lot changed. */
const MOVED_ON: Record<string, number> = {
  stale_question: 412,
  revision_conflict: 412,
  payload_conflict: 409,
  question_not_found: 404,
}

export type ConfirmedAnswerRefusal =
  | { kind: 'invalid'; stepId?: string }
  | { kind: 'stale' }
  | NonNullable<ReturnType<typeof definiteRefusal>>

/**
 * Why the server refused a session answer, or null when the outcome is unknown and only the exact
 * answer may be sent again. The server says an answer is invalid or moved on after looking for an
 * earlier send of it, so nothing was saved; `beforeLookup` marks a refusal that came before.
 */
export function confirmedAnswerRefusal(failure: unknown): ConfirmedAnswerRefusal | null {
  if (failure instanceof IntakeRequestError) {
    if (failure.status === 422 && failure.code === 'invalid_answer') {
      return { kind: 'invalid', stepId: failure.stepId }
    }
    if (MOVED_ON[failure.code] === failure.status) {
      return { kind: 'stale' }
    }
  }

  return definiteRefusal(failure)
}

/** What an answer changed, as the history says it: "Lot quantity set to 380 (estimated) · note added". */
export function answerEffectsText(effects: readonly AnswerEffectDto[]) {
  const parts = effects.map((effect) =>
    effect.kind === 'quantity'
      ? `Lot quantity set to ${effect.value} (${effect.basis})`
      : 'note added',
  )
  const text = parts.join(' · ')

  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** What an answer changed, naming the lot: "Packet A's quantity is now 186 (counted)". */
export function answerEffectsSentence(
  effects: readonly AnswerEffectDto[],
  lotLabel: (lotId: string) => string,
) {
  const parts = effects.map((effect) =>
    effect.kind === 'quantity'
      ? `${lotLabel(effect.lot_id)}’s quantity is now ${effect.value} (${effect.basis})`
      : 'a note was added',
  )
  const text = parts.join('; ')

  return text.charAt(0).toUpperCase() + text.slice(1)
}
