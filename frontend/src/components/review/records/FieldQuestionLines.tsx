import { useState } from 'react'
import styled from 'styled-components'
import {
  ANSWERED_FIELDS,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type FieldAnswerDto,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { Button, Small } from '#/components/ui'
import { Input, Label } from '#/forms'
import { useBatchCommands } from '#/context'
import { space } from '#/theme/generated/tokens'
import { useDraft, type Save } from './draft'
import { IdentityAnswer } from './IdentityAnswer'
import { QuestionChanged } from './QuestionChanged'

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
  batch: CaptureSnapshotDto
  record: BatchRecordDto
  /** The lot's field questions as Processing serves them; absent until read. */
  questions: readonly FieldQuestionDto[] | undefined
  /** The category Research proposes for the lot's new Part, which prefills its start. */
  proposedCategoryId?: string
  save: Save
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

/** A `/7` lot's open field questions, each with what it holds and, where it can, Answer. */
export function FieldQuestionLines({
  batch,
  record,
  questions,
  proposedCategoryId,
  save,
  disabled,
  reportFor,
}: Props) {
  if (!record.asked) {
    return null
  }
  const lotId = record.lot_ids[0]
  const identity = (questions ?? []).filter(
    (entry) =>
      record.lot_ids.includes(entry.lot_id) &&
      (entry.field === 'mpn' || entry.field === 'manufacturer'),
  )
  // MPN and manufacturer are answered together, once, under the first of them.
  const identityAt = record.asked.find((item) => !answered(item.field))?.field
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
            {question && answered(item.field) && (
              <AnswerForm
                question={question}
                field={item.field}
                disabled={disabled}
                report={reportFor(`question:${item.field}`)}
              />
            )}
            {item.field === identityAt && identity.length > 0 && lotId && (
              <IdentityAnswer
                batch={batch}
                lotId={lotId}
                questions={identity}
                proposedCategoryId={proposedCategoryId}
                save={save}
                disabled={disabled}
                report={reportFor('question:identity')}
              />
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
  report,
}: {
  question: FieldQuestionDto
  field: Answered
  disabled: boolean
  report: (dirty: boolean) => void
}) {
  const { answerField } = useBatchCommands()
  const [typed, setTyped, , reset] = useDraft('', report)
  // The question the typed text answers: a live refresh can replace the one shown meanwhile.
  const [typedFor, setTypedFor] = useState<string | null>(null)
  const changed = typedFor !== null && typedFor !== question.basis
  const [busy, setBusy] = useState(false)
  const step = question.step

  const type = (text: string) => {
    setTyped(text)
    setTypedFor((held) => (text.trim() ? (held ?? question.basis) : null))
  }

  const send = async (answer: FieldAnswerDto['answer'], basis = question.basis) => {
    setBusy(true)
    try {
      if (await answerField({ lot_id: question.lot_id, field, basis, answer })) {
        reset()
        setTypedFor(null)
      }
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
    <Form role="group" aria-label={`Answer: ${FIELD_NAMES[field]}`}>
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
              onChange={(event) => type(event.target.value)}
            />
          </Label>
          <Button
            disabled={off || typedFor === null || changed}
            onClick={() => void send(typedAnswer(), typedFor ?? undefined)}
          >
            Answer
          </Button>
          {changed && (
            <QuestionChanged disabled={off} onCheck={() => setTypedFor(question.basis)} />
          )}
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
