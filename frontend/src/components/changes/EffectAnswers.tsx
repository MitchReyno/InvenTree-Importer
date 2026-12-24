import styled from 'styled-components'
import type {
  EffectAnswerDto,
  EffectAnswersDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import { isPartChange } from '#/changes/existing-part-results'
import type { LostRecord } from '#/changes/lost-records'
import { space } from '#/theme/generated/tokens'
import { LostRecordAnswers } from './LostRecordAnswers'
import { RecordCheck } from './RecordCheck'

interface Props {
  title: string
  kind: SupportedEffectResultDto['kind']
  answers: EffectAnswersDto
  lost?: LostRecord
  locationName?: (pk: string) => string | undefined
  targetUrl: string | null
  busy: boolean
  answer: (answer: EffectAnswerDto) => void
}

/** What the operator can say about an effect whose result nothing else can settle. */
export function EffectAnswers({ title, answers, busy, answer, ...record }: Props) {
  // A changed value is the only record here with nothing to look for: its parameter is known.
  const known = isPartChange(record) ? 'parameter' : 'record'
  return (
    <Answers role="group" aria-label={`What became of ${title}`}>
      {answers.check && (
        <RecordCheck
          check={answers.check}
          noun={record.lost?.noun ?? known}
          busy={busy}
          answer={answer}
        />
      )}
      {answers.lost && (
        <LostRecordAnswers {...record} answers={answers.lost} busy={busy} answer={answer} />
      )}
    </Answers>
  )
}

const Answers = styled.div`
  display: grid;
  gap: ${space[5]};
  justify-items: start;
`
