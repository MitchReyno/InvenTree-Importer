import styled from 'styled-components'
import type { HandAnswerDto, SupportedEffectResultDto } from '@invimport/contracts'
import { EventTime, Small } from '#/components/ui'
import { space } from '#/theme/generated/tokens'
import { CommandButton } from './CommandButton'

const ACTIONS: Record<HandAnswerDto, string> = {
  done: 'Done in InvenTree',
  nothing_to_do: 'Nothing to do',
}

/** The operator's own word, so it never reads as something a round sent or checked. */
const SAID: Record<HandAnswerDto, string> = {
  done: 'You said this was done in InvenTree',
  nothing_to_do: 'You said there is nothing to do',
}

interface Props {
  title: string
  step: Pick<SupportedEffectResultDto, 'hand_answers' | 'hand_record'>
  busy: boolean
  /** Null takes the answer back. */
  answer: (answer: HandAnswerDto | null) => void
}

/** What the operator can say of a step no round can send, or what they said of it. */
export function HandAnswers({ title, step, busy, answer }: Props) {
  const { hand_answers: offered, hand_record: said } = step
  if (said) {
    return (
      <>
        <Small>
          {SAID[said.answer]} <EventTime at={said.answered_at} />
        </Small>
        <CommandButton disabled={busy} onClick={() => answer(null)}>
          Take back your answer: {title}
        </CommandButton>
      </>
    )
  }
  if (!offered) {
    return null
  }
  return (
    <Answers role="group" aria-label={`Your answer for ${title}`}>
      {offered.map((each) => (
        <CommandButton key={each} disabled={busy} onClick={() => answer(each)}>
          {ACTIONS[each]}: {title}
        </CommandButton>
      ))}
    </Answers>
  )
}

const Answers = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[5]};
`
