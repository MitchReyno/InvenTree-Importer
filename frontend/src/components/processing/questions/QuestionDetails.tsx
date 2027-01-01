import type { SessionHistoryDetailsDto } from '@invimport/contracts'
import { DetailLabel, Muted } from '#/components/processing/history-styles'
import { closureWords } from '#/processing/question-closure'

type Details = Extract<SessionHistoryDetailsDto, { kind: 'question' }>

const STATE = { open: 'Open', answered: 'Answered', superseded: 'Superseded' }

/** A question's state and each step's prompt with the assumption the agent works on meanwhile. */
export function QuestionDetails({ details }: { details: Details }) {
  const steps = details.question.steps
  return (
    <>
      <DetailLabel>{STATE[details.state]}</DetailLabel>
      {details.closure && <p>{closureWords(details.closure)}</p>}
      <ol>
        {steps.map((step) => (
          <li key={step.id}>
            {step.prompt} <Muted>Assuming {step.assumption} until you answer.</Muted>
          </li>
        ))}
      </ol>
    </>
  )
}
