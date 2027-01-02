import {
  definiteRefusal,
  classifyFailure,
  failureMessage,
  outcomeUnknown,
  refusedForAccess,
} from '#/operator/command-failure'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  validate,
  type MatchAnswerDto,
  type MatchAnswerRecordDto,
  type MatchQuestionDto,
  type QuestionView,
} from '@invimport/contracts'
import type { QuestionStanding } from './question-standing'
import { stepValue, type StepDraft } from './stepped-answer'
import { partCandidates, partName } from './match-view'

/** A match question read as the stepped form reads a question: its title over its one step. */
export function matchQuestionView(question: MatchQuestionDto): QuestionView {
  return {
    title: question.title,
    // The later lines repeat the candidates, which the card lists in full.
    reason: question.reason.split('\n')[0],
    steps: question.steps.map((step) => ({
      id: step.id,
      prompt: step.prompt,
      assumption: step.assumption,
      answer: step.answer,
    })),
  }
}

/** The answer the form's drafts make, pinned to the question's revision. */
export function matchAnswerInput(
  question: MatchQuestionDto,
  drafts: readonly StepDraft[],
): MatchAnswerDto {
  const input: MatchAnswerDto = {
    expected_question_revision: question.revision,
    steps: question.steps.map((step, index) => ({
      step_id: step.id,
      value: stepValue(drafts[index]),
    })),
  }
  validate('MatchAnswer', input)
  return Object.freeze(input)
}

/**
 * Why a pinned match question can or can't take a new answer, from the latest Match read and the
 * form's own confirmed answer. A newer search replaces the question rather than reopening it.
 */
export function matchStanding(
  pinned: MatchQuestionDto,
  current: MatchQuestionDto | undefined,
  answeredHere: boolean,
): QuestionStanding {
  if (answeredHere) {
    return 'answered_here'
  }
  if (!current) {
    return 'gone'
  }
  if (current.state === 'answered') {
    return 'answered_elsewhere'
  }
  if (current.state === 'superseded') {
    return 'replaced'
  }

  return current.revision === pinned.revision ? 'open' : 'closed'
}

/** Why the server refused a match answer, or null when its outcome is unknown. */
export function matchAnswerRefusal(failure: unknown) {
  if (!(failure instanceof IntakeRequestError)) {
    return definiteRefusal(failure)
  }
  if (failure.status === 409 && failure.code === 'stale_question') {
    return { kind: 'stale' as const }
  }
  // A newer search is pending: the same question may be answered once it settles.
  if (failure.status === 409 && failure.code === 'match_waiting') {
    return {
      kind: 'retry' as const,
      message:
        'Match has to search this lot again before it can take an answer. Send yours once a search finishes.',
    }
  }
  if (failure.status === 422 && failure.code === 'invalid_match_answer') {
    return { kind: 'invalid' as const }
  }

  return definiteRefusal(failure)
}

/** The option the batch answer picks for each question: add stock to its first, exact Part. */
export const BATCH_ADD_STOCK_OPTION = 'add_stock_1'

/**
 * Open questions the batch answer "Add stock to each" can take: each asks about one candidate,
 * an exact Part, and its first option adds stock to it.
 */
export function batchAddStockQuestions(questions: readonly MatchQuestionDto[]) {
  return questions.filter((question) => {
    if (question.state !== 'open' || question.kind !== 'candidates') {
      return false
    }
    const [step] = question.steps
    const first = step?.answer.kind === 'choice' ? step.answer.options[0] : undefined
    // Only a lot whose one candidate is an exact Part: with any other, adding stock to the first
    // would choose between candidates the operator hasn't seen.
    const parts = partCandidates(question.candidates)
    const only = question.candidates.length === 1 && parts.length === 1

    return first?.id === BATCH_ADD_STOCK_OPTION && only && parts[0].verdict === 'exact'
  })
}

/** The exact Part a batch answer adds a question's lot's stock to. */
export function batchTarget(question: MatchQuestionDto) {
  const [part] = partCandidates(question.candidates)

  return part ? partName(part) : undefined
}

/** The option that adds stock to the Part the lot is on in Capture, which no search found. */
const OWN_PART_OPTION = 'add_stock_own'

/** What the operator decided, from Match's record of the answer. */
export function answerWords(question: MatchQuestionDto, answer: MatchAnswerRecordDto) {
  if (answer.text) {
    return `Something else: “${answer.text}”`
  }
  const part = partCandidates(question.candidates).find(
    (candidate) => candidate.part.pk === answer.part_pk,
  )
  const [step] = question.steps
  const options = step?.answer.kind === 'choice' ? step.answer.options : []
  const own = options.find((option) => option.id === OWN_PART_OPTION)
  // Match didn't find the lot's own Part, so only the option's label names it.
  if (answer.decision === 'add_stock' && !part && own) {
    return own.label
  }
  const name = part ? partName(part) : 'the existing Part'
  switch (answer.decision) {
    case 'add_stock':
      return `Add stock to ${name}`
    case 'fill_gaps':
      return `Add stock to ${name}, and fill what’s missing`
    case 'new_part':
      return 'It’s a new Part'
    case 'already_imported':
      return 'Already imported: the lot is left out'
    case undefined:
      return 'Answered'
  }
}

/**
 * What a failed Match command says: why it was refused, or that its outcome is unknown.
 * `unanswered`: an earlier send under the same key got no answer.
 */
export function matchCommandFailure(failure: unknown, unanswered = false) {
  if (refusedForAccess(failure)) {
    return failureMessage(classifyFailure(failure))
  }
  if (failure instanceof IntakeRequestError) {
    switch (failure.code) {
      case 'match_waiting':
        return 'Match can’t do that for this lot yet: it is still searching, waiting for your answer, or couldn’t search InvenTree.'
      case 'subject_retired':
        return 'This lot was split or merged, so its match can’t be changed. Use the lots that replaced it.'
      case 'match_not_searchable':
        return 'Match couldn’t start a search for any lot in this check.'
      case 'stale_question':
        return 'A question was answered or replaced since this page read it, so nothing was saved. Check them again before answering.'
      case 'batch_archived':
        return 'The batch is archived. Resume it to change its matches.'
    }
  }
  if (!outcomeUnknown(failure, unanswered)) {
    return failureMessage(classifyFailure(failure))
  }

  return 'Not confirmed: the server didn’t answer. Check the lots before trying again.'
}
