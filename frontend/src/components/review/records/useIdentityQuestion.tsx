import { useId, useState } from 'react'
import type { AskingField, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { QuestionLine } from '#/components/operator/QuestionLine'
import type { Asked } from '#/records/field-rows'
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
  const [open, setOpen] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const panel = useId()

  const askedOn = (field: IdentityField) => asked.find((item) => item.field === field)

  // Both while either is asked: the record and the questions are read apart, and one form answers.
  const own =
    askedOn('mpn') || askedOn('manufacturer') ? questions.filter((item) => item.field in NAMES) : []
  const expanded = open || unsaved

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
          onToggle={own.length && !unsaved ? () => setOpen(!open) : undefined}
          controls={panel}
          compact={compact}
        />
      )
    )
  }

  const form = lotId && (askedOn('mpn') || askedOn('manufacturer') || unsaved) && (
    <div id={panel} hidden={!expanded}>
      <IdentityAnswer
        batch={batch}
        lotId={lotId}
        questions={own}
        proposedCategoryId={proposedCategoryId}
        save={save}
        disabled={disabled}
        report={report}
        onUnsaved={(value) => {
          setUnsaved(value)
          onKept('mpn', value)
          onKept('manufacturer', value)
        }}
        onAnswered={() => setOpen(false)}
      />
    </div>
  )

  return { line, form }
}
