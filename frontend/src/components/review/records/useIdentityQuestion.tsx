import { useEffect, useId, useState } from 'react'
import type { AskingField, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { QuestionLine } from '#/components/operator/QuestionLine'
import type { Asked } from '#/records/field-rows'
import { forgetRefused, refusedKey, useRefusedAnswer } from '#/records/refused-answers'
import type { Save } from './draft'
import { IdentityAnswer } from './IdentityAnswer'

const NAMES = { mpn: 'MPN', manufacturer: 'Manufacturer' }

type IdentityField = keyof typeof NAMES

type Props = {
  batch: CaptureSnapshotDto
  lotId: string | undefined
  /** Every field of the lot that is asked about. */
  asked: readonly Asked[]
  /** The lot's questions as Processing serves them. */
  questions: readonly FieldQuestionDto[]
  proposedCategoryId?: string
  /** Under a table row, where a whole line opens the question. */
  compact?: boolean
  save: Save
  disabled: boolean
  report: (dirty: boolean) => void
  /** Told while an answer is unsaved, so its rows stay when the questions close. */
  onKept: (field: AskingField, kept: boolean) => void
}

/**
 * A lot's MPN and manufacturer questions: a line for each, to go under its own row, and the one
 * form that answers both, which either line opens. The form is rendered while either is asked or
 * an answer is unsaved, so a refresh never drops one.
 */
export function useIdentityQuestion({
  batch,
  lotId,
  asked,
  questions,
  proposedCategoryId,
  compact,
  save,
  disabled,
  report,
  onKept,
}: Props) {
  // The line that opened the form: the form stays under it until it closes.
  const [opened, setOpened] = useState<IdentityField>()
  const [unsaved, setUnsaved] = useState(false)
  const panel = useId()
  const key = refusedKey(batch.id, lotId)
  const refused = useRefusedAnswer(key) !== undefined

  const askedOn = (field: IdentityField) => asked.find((item) => item.field === field)

  // Both while either is asked: the record and the questions are read apart, and one form answers.
  const own =
    askedOn('mpn') || askedOn('manufacturer') ? questions.filter((item) => item.field in NAMES) : []
  // Whatever holds an answer not yet saved keeps its rows and form, open, asked or not.
  const held = unsaved || refused
  const expanded = opened !== undefined || held
  const under =
    opened && (askedOn(opened) || held) ? opened : askedOn('mpn') ? 'mpn' : 'manufacturer'
  // Moving the form would remount it and lose the answer, so it is pinned while it holds one.
  if (held && !opened) {
    setOpened(under)
  }
  useEffect(() => {
    onKept('mpn', held)
    onKept('manufacturer', held)
  }, [held, onKept])

  function toggle(field: IdentityField) {
    setOpened(expanded ? undefined : field)
    forgetRefused(key)
  }

  function line(field: IdentityField) {
    const item = askedOn(field)
    return (
      item && (
        <QuestionLine
          line={item.line}
          field={NAMES[field]}
          prompt={own.find((question) => question.field === field)?.prompt}
          open={expanded}
          // An unsaved answer keeps the question open.
          onToggle={own.length && !unsaved ? () => toggle(field) : undefined}
          controls={panel}
          compact={compact}
        />
      )
    )
  }

  const form = lotId && (askedOn('mpn') || askedOn('manufacturer') || held) && (
    <div id={panel} hidden={!expanded}>
      <IdentityAnswer
        batch={batch}
        lotId={lotId}
        questions={own}
        proposedCategoryId={proposedCategoryId}
        save={save}
        disabled={disabled}
        report={report}
        onUnsaved={setUnsaved}
        onAnswered={() => setOpened(undefined)}
      />
    </div>
  )

  return { line, form, under }
}
