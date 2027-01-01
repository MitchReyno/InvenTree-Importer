import {
  suggestedTagEdit,
  type CaptureSnapshotDto,
  type CategoryCheckDto,
  type RecordProposedValueDto,
} from '@invimport/contracts'

/** What is said of a suggested tag, by what Research's searches of InvenTree showed. */
const TEXT: Record<CategoryCheckDto, string> = {
  name_exists: 'InvenTree already has this tag.',
  checked: 'New tag: InvenTree doesn’t have it yet.',
  unchecked: 'Not checked against InvenTree, which may already have it.',
}

export function tagCheckText(check: CategoryCheckDto | undefined) {
  return check && TEXT[check]
}

/**
 * Whether the Part's saved tags have moved on from those the suggestion adds to, as they have
 * between saving one tag and reading the records again. The edit would be refused until then.
 */
export function tagsMoved(batch: CaptureSnapshotDto, value: RecordProposedValueDto) {
  const edit = suggestedTagEdit(value)
  const target = edit?.target.kind === 'part' ? edit.target.part_subject_id : undefined
  const choice = batch.parts.find(({ id }) => id === target)?.choice
  return (
    choice?.mode === 'create' &&
    JSON.stringify(choice.spec.tags) !== JSON.stringify(edit?.operation.base)
  )
}
