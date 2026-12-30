import { useEffect, useId, useState } from 'react'
import styled from 'styled-components'
import type {
  AskingField,
  CaptureSnapshotDto,
  FieldAnswerDto,
  FieldQuestionDto,
} from '@invimport/contracts'
import { QuestionLine } from '#/components/operator/QuestionLine'
import { Button, Small } from '#/components/ui'
import { Input, Label } from '#/forms'
import { useBatchCommands } from '#/context'
import { useReportDirty } from '#/navigation/useReportDirty'
import type { AnsweredField, Asked } from '#/records/field-rows'
import { space } from '#/theme/generated/tokens'
import { useDraft } from './draft'
import { FieldQuestionFigures } from './FieldQuestionFigures'
import { QuestionChanged, QuestionEnded } from './QuestionChanged'
import { QuestionOption } from './QuestionOption'

const FIELD_NAMES: Record<AskingField, string> = {
  mpn: 'MPN',
  manufacturer: 'Manufacturer',
  quantity: 'Quantity',
  packaging: 'Packaging',
  date_code: 'Date code',
  condition: 'Condition',
}

type Props = {
  batch: CaptureSnapshotDto
  field: AnsweredField
  /** Set while the field is asked about. */
  asked?: Asked
  /** The question as Processing serves it; absent until read. */
  question?: FieldQuestionDto
  /** Under a table row, where the whole line opens the question. */
  compact?: boolean
  disabled: boolean
  report: (dirty: boolean) => void
  /** Told while an answer is unsaved, so its row stays when the question closes. */
  onKept: (field: AskingField, kept: boolean) => void
}

/**
 * A quantity or stock-field question under its field's row, opened in place. The form stays while
 * an answer is unsaved, whatever happens to the question, so a refresh never drops it.
 */
export function FieldQuestion({
  batch,
  field,
  asked,
  question,
  compact,
  disabled,
  report,
  onKept,
}: Props) {
  const { answerField } = useBatchCommands()
  const [open, setOpen] = useState(false)
  const [typed, setTyped, dirty, reset] = useDraft('', report)
  // The question the typed text answers: a live refresh can replace or close it meanwhile.
  const [typedFor, setTypedFor] = useState<FieldQuestionDto | null>(null)
  const [busy, setBusy] = useState(false)
  const panel = useId()
  const shown = question ?? (dirty ? typedFor : null)
  const changed = question !== undefined && typedFor !== null && typedFor.basis !== question.basis
  const expanded = shown !== null && (open || dirty)

  useEffect(() => onKept(field, dirty), [field, dirty, onKept])
  // A choice being saved has nothing typed, but the save reloads Processing, so other answers wait.
  const pending = busy || dirty
  useEffect(() => report(pending), [pending, report])
  useReportDirty(pending, report)

  const type = (text: string) => {
    setTyped(text)
    setTypedFor((held) => (text ? (held ?? shown) : null))
  }

  const clear = () => {
    reset()
    setTypedFor(null)
    setOpen(false)
  }

  const send = async (lotId: string, answer: FieldAnswerDto['answer'], basis: string) => {
    setBusy(true)
    try {
      if (await answerField({ lot_id: lotId, field, basis, answer })) {
        clear()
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

  if (!asked && !shown) {
    return null
  }

  const step = shown?.step
  // A question that stops taking typed answers still shows the one being typed.
  const canType = dirty || step?.answer.kind !== 'choice' || step.answer.other

  return (
    <Block>
      {asked && (
        <QuestionLine
          line={asked.line}
          field={FIELD_NAMES[field]}
          prompt={question?.prompt}
          open={expanded}
          // An unsaved answer keeps the question open.
          onToggle={shown && !dirty ? () => setOpen(!open) : undefined}
          controls={panel}
          compact={compact}
        />
      )}
      {shown && step && expanded && (
        <Panel id={panel} role="group" aria-label={`Answer: ${FIELD_NAMES[field]}`}>
          {!asked && <Small>{shown.prompt}</Small>}
          {shown.read_as && <Small>Read as {shown.read_as.join(', ')}.</Small>}
          <FieldQuestionFigures batch={batch} question={shown} title={FIELD_NAMES[field]} />
          <Choices>
            {question &&
              step.answer.kind === 'choice' &&
              step.answer.options.map((option) => (
                <QuestionOption
                  key={option.id}
                  option={option}
                  disabled={off}
                  onChoose={() =>
                    void send(
                      shown.lot_id,
                      { kind: 'choice', option_id: option.id },
                      question.basis,
                    )
                  }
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
                  onClick={() => typedFor && void send(shown.lot_id, typedAnswer(), typedFor.basis)}
                >
                  Save answer
                </Button>
              </>
            )}
          </Choices>
          {changed && <QuestionChanged disabled={off} onCheck={() => setTypedFor(question)} />}
          {!question && !busy && <QuestionEnded onDiscard={clear} />}
          {/* With the field locked, as in an archived batch, typing can't clear the answer. */}
          {question && dirty && disabled && !busy && (
            <Button size="sm" variant="ghost" onClick={clear}>
              Discard my answer
            </Button>
          )}
          <Small>{step.assumption}</Small>
        </Panel>
      )}
    </Block>
  )
}

const Block = styled.div`
  display: grid;
  min-width: 0;
  gap: ${space[3]};
  padding-bottom: ${space[3]};
`

const Panel = styled.div`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  padding: ${space[2]} ${space[4]} ${space[3]};
`

const Choices = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: ${space[3]};
`
