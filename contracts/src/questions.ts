import type { ProcessingQuestionDto, QuestionStepAnswerDto } from './processing.ts'
import type { SessionAskArgsV2Dto } from './sessions.ts'

/** One step as every reader shows it. */
export interface QuestionViewStep {
  id: string
  prompt: string
  assumption: string
  answer: QuestionStepAnswerDto
}

export interface QuestionView {
  title: string
  reason: string
  steps: QuestionViewStep[]
}

/** A question's content, from the read model or the stored ask. */
type SteppedQuestion = Pick<SessionAskArgsV2Dto, 'title' | 'reason' | 'steps'>

/** The view of a question that every reader shows, whether it came from the read or the ask. */
export function questionView(question: ProcessingQuestionDto | SessionAskArgsV2Dto): QuestionView {
  const stepped: SteppedQuestion = question
  return {
    // A one-step question is labelled by its prompt; a title labels a stepped question.
    title:
      stepped.steps.length === 1
        ? stepped.steps[0].prompt
        : (stepped.title ?? stepped.steps[0].prompt),
    reason: stepped.reason,
    steps: stepped.steps.map((step) => ({
      id: step.id,
      prompt: step.prompt,
      assumption: step.assumption,
      answer: step.answer,
    })),
  }
}
