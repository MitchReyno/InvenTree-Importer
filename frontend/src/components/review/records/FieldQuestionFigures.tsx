import type { CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import { QuestionFigures } from '#/components/processing/figures/QuestionFigures'
import { fieldQuestionFigureImage } from '#/media/types'
import { batchHref } from '#/navigation/batch-route'

type Props = {
  batch: CaptureSnapshotDto
  question: FieldQuestionDto
  /** The field asked about, which the larger view names. */
  title: string
}

/** The pictures Examine gave for a field's question, from its published record. */
export function FieldQuestionFigures({ batch, question, title }: Props) {
  const { figures, field, lot_id: lotId } = question
  if (!figures?.length) {
    return null
  }

  return (
    <QuestionFigures
      figures={figures}
      batchId={batch.id}
      src={(index, size) => {
        // A removed picture is left out, so each names its own place in the record.
        const { proposal_id: proposalId, index: place } = figures[index]
        return fieldQuestionFigureImage(batch.id, proposalId, field, place, size)
      }}
      questionTitle={title}
      lot={batch.lots.find((lot) => lot.id === lotId)?.label}
      captureHref={batchHref(batch.id, { tab: 'capture' })}
    />
  )
}
