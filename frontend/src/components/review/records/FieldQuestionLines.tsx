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
import { QuestionChanged, QuestionEnded } from './QuestionChanged'
import { QuestionOption } from './QuestionOption'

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

/**
 * A `/7` lot's open field questions, each with what it holds and, where it can, Answer. Each form
 * keeps its place whichever questions are open, so a refresh never drops an unsaved answer.
 */
export function FieldQuestionLines({
  batch,
  record,
  questions = [],
  proposedCategoryId,
  save,
  disabled,
  reportFor,
}: Props) {
  const asked = record.asked ?? []
  const lotId = record.lot_ids[0]

  const questionOf = (field: Asked['field']) =>
    asked.some((item) => item.field === field)
      ? questions.find((entry) => entry.field === field && record.lot_ids.includes(entry.lot_id))
      : undefined

  // MPN and manufacturer are answered together, once, below both.
  const identity = asked.filter((item) => !answered(item.field))
  return (
    <List aria-label="Open questions">
      {identity.map((item) => (
        <li key={item.field}>
          <QuestionText field={item.field} item={item} question={questionOf(item.field)} />
        </li>
      ))}
      {lotId && (
        <IdentityAnswer
          batch={batch}
          lotId={lotId}
          questions={identity.length ? identityQuestions(questions, record) : []}
          proposedCategoryId={proposedCategoryId}
          save={save}
          disabled={disabled}
          report={reportFor('question:identity')}
        />
      )}
      {ANSWERED_FIELDS.map((field) => (
        <AnswerRow
          key={field}
          field={field}
          item={asked.find((item) => item.field === field)}
          question={questionOf(field)}
          disabled={disabled}
          report={reportFor(`question:${field}`)}
        />
      ))}
    </List>
  )
}

const identityQuestions = (questions: readonly FieldQuestionDto[], record: BatchRecordDto) =>
  questions.filter((entry) => record.lot_ids.includes(entry.lot_id) && !answered(entry.field))

function QuestionText({
  field,
  item,
  question,
}: {
  field: Asked['field']
  item?: Asked
  question?: FieldQuestionDto
}) {
  return (
    <>
      <Small>
        <strong>{FIELD_NAMES[field]}</strong>:{' '}
        <span>{question?.prompt ?? 'A question about this value is open.'}</span>
      </Small>
      {item && HOLDS[item.line] && <Small>{HOLDS[item.line]}</Small>}
      {question?.read_as && <Small>Read as {question.read_as.join(', ')}.</Small>}
    </>
  )
}

/** A quantity or stock-field question with its answer form, kept while an answer is unsaved. */
function AnswerRow({
  field,
  item,
  question,
  disabled,
  report,
}: {
  field: Answered
  item?: Asked
  question?: FieldQuestionDto
  disabled: boolean
  report: (dirty: boolean) => void
}) {
  const { answerField } = useBatchCommands()
  const [typed, setTyped, dirty, reset] = useDraft('', report)
  // The question the typed text answers: a live refresh can replace or close it meanwhile.
  const [typedFor, setTypedFor] = useState<FieldQuestionDto | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = question ?? (dirty ? typedFor : null)
  const changed = question !== undefined && typedFor !== null && typedFor.basis !== question.basis

  if (!shown) {
    return item ? (
      <li>
        <QuestionText field={field} item={item} />
      </li>
    ) : null
  }

  const type = (text: string) => {
    setTyped(text)
    setTypedFor((held) => (text ? (held ?? shown) : null))
  }

  const clear = () => {
    reset()
    setTypedFor(null)
  }

  const send = async (answer: FieldAnswerDto['answer'], basis: string) => {
    setBusy(true)
    try {
      if (await answerField({ lot_id: shown.lot_id, field, basis, answer })) {
        clear()
      }
    } finally {
      setBusy(false)
    }
  }

  const { step } = shown
  const off = disabled || busy

  // A typed quantity is a number, and any other typed field is text, whatever the step shows.
  const typedAnswer = (): FieldAnswerDto['answer'] =>
    field === 'quantity'
      ? { kind: 'number', value: typed.trim() }
      : { kind: 'text', text: typed.trim() }

  // A question that stops taking typed answers still shows the one being typed.
  const canType = dirty || step.answer.kind !== 'choice' || step.answer.other

  return (
    <li>
      <QuestionText field={field} item={item} question={shown} />
      <Form role="group" aria-label={`Answer: ${FIELD_NAMES[field]}`}>
        {question &&
          step.answer.kind === 'choice' &&
          step.answer.options.map((option) => (
            <QuestionOption
              key={option.id}
              option={option}
              disabled={off}
              onChoose={() => void send({ kind: 'choice', option_id: option.id }, question.basis)}
            />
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
              disabled={off || !question || !typedFor || !typed.trim() || changed}
              onClick={() => typedFor && void send(typedAnswer(), typedFor.basis)}
            >
              Answer
            </Button>
          </>
        )}
        {changed && <QuestionChanged disabled={off} onCheck={() => setTypedFor(question)} />}
        {!question && !busy && <QuestionEnded disabled={off} onDiscard={clear} />}
        <Small>{step.assumption}</Small>
      </Form>
    </li>
  )
}

const List = styled.ul`
  &:empty {
    display: none;
  }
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
