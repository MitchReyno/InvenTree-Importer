import { useState } from 'react'
import styled from 'styled-components'
import {
  ANSWERED_FIELDS,
  type BatchRecordDto,
  type FieldAnswerDto,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { Input, Label } from '#/forms'
import { useBatchCommands } from '#/context'
import { space } from '#/theme/generated/tokens'

type Asked = NonNullable<BatchRecordDto['asked']>[number]
type Answered = FieldAnswerDto['field']

const FIELD_NAMES: Record<Asked['field'], string> = {
  mpn: 'MPN',
  manufacturer: 'Manufacturer',
  quantity: 'Quantity',
  packaging: 'Packaging',
  date_code: 'Date code',
  condition: 'Condition',
}

/** What waiting on the answer holds, as the line under the question says it. */
const HOLDS: Record<Asked['line'], string | undefined> = {
  question: undefined,
  holds_stages: 'Research and Images wait for this answer.',
  holds_approval: 'Approval waits for this answer.',
}

const answered = (field: Asked['field']): field is Answered =>
  (ANSWERED_FIELDS as readonly string[]).includes(field)

type Props = {
  record: BatchRecordDto
  /** The lot's field questions as Processing serves them; absent until read. */
  questions: readonly FieldQuestionDto[] | undefined
  disabled: boolean
}

/** A `/7` lot's open field questions, each with what it holds and, where it can, Answer. */
export function FieldQuestionLines({ record, questions, disabled }: Props) {
  if (!record.asked) {
    return null
  }
  return (
    <List aria-label="Open questions">
      {record.asked.map((item) => {
        const question = questions?.find(
          (entry) => entry.field === item.field && record.lot_ids.includes(entry.lot_id),
        )
        return (
          <li key={item.field}>
            <Small>
              <strong>{FIELD_NAMES[item.field]}</strong>:{' '}
              <span>{question?.prompt ?? 'A question about this value is open.'}</span>
            </Small>
            {HOLDS[item.line] && <Small>{HOLDS[item.line]}</Small>}
            {question?.read_as && <Small>Read as {question.read_as.join(', ')}.</Small>}
            {question && answered(item.field) ? (
              <AnswerForm question={question} field={item.field} disabled={disabled} />
            ) : (
              !answered(item.field) && (
                <Small>Answer it by setting the {FIELD_NAMES[item.field]} in Review.</Small>
              )
            )}
          </li>
        )
      })}
    </List>
  )
}

function AnswerForm({
  question,
  field,
  disabled,
}: {
  question: FieldQuestionDto
  field: Answered
  disabled: boolean
}) {
  const { answerField } = useBatchCommands()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const step = question.step

  const send = async (answer: FieldAnswerDto['answer']) => {
    setBusy(true)
    try {
      await answerField({ lot_id: question.lot_id, field, basis: question.basis, answer })
    } finally {
      setBusy(false)
    }
  }

  const off = disabled || busy

  // A typed quantity is a number, and any other typed field is text, whatever the step shows.
  const typedAnswer = (): FieldAnswerDto['answer'] =>
    field === 'quantity'
      ? { kind: 'number', value: typed.trim() }
      : { kind: 'text', text: typed.trim() }

  const canType = step.answer.kind !== 'choice' || step.answer.other

  return (
    <Form aria-label={`Answer: ${FIELD_NAMES[field]}`}>
      {step.answer.kind === 'choice' &&
        step.answer.options.map((option) => (
          <Button
            key={option.id}
            disabled={off}
            onClick={() => void send({ kind: 'choice', option_id: option.id })}
          >
            {option.label}
          </Button>
        ))}
      {canType && (
        <>
          <Label>
            {step.answer.kind === 'choice' ? 'Something else' : 'Your answer'}
            <Input
              value={typed}
              inputMode={field === 'quantity' ? 'decimal' : undefined}
              disabled={off}
              onChange={(event) => setTyped(event.target.value)}
            />
          </Label>
          <Button disabled={off || !typed.trim()} onClick={() => void send(typedAnswer())}>
            Answer
          </Button>
        </>
      )}
      <Small>{step.assumption}</Small>
    </Form>
  )
}

const List = styled.ul`
  display: grid;
  gap: ${space[3]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Form = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[2]};
`
