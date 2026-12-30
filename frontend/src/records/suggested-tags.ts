import type {
  CaptureSnapshotDto,
  CategoryCheckDto,
  RecordConfirmChangeDto,
  RecordProposedValueDto,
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

/** The tags a suggestion's own edit gives the Part, or none for another value. */
function tagEdit(value: RecordProposedValueDto) {
  const change = value.field === 'tag' ? value.confirm : null
  return change?.kind === 'record' && change.operation.op === 'set_tags'
    ? { ...change, operation: change.operation }
    : undefined
}

/**
 * Whether the Part's saved tags have moved on from those the suggestion adds to, as they have
 * between saving one tag and reading the records again. The edit would be refused until then.
 */
export function tagsMoved(batch: CaptureSnapshotDto, value: RecordProposedValueDto) {
  const edit = tagEdit(value)
  const target = edit?.target.kind === 'part' ? edit.target.part_subject_id : undefined
  const choice = batch.parts.find(({ id }) => id === target)?.choice
  return (
    choice?.mode === 'create' &&
    JSON.stringify(choice.spec.tags) !== JSON.stringify(edit?.operation.base)
  )
}

/**
 * One edit that adds every suggested tag to those the Part has, when there are several and all fit.
 */
export function addAllTags(values: readonly RecordProposedValueDto[], max: number) {
  const edits = values.flatMap((value) => tagEdit(value) ?? [])
  const [first] = edits
  const base = first?.operation.base ?? []
  if (!first || edits.length < 2 || base.length + edits.length > max) {
    return undefined
  }
  const added = values.filter((value) => tagEdit(value)).map((value) => value.value)
  const change: RecordConfirmChangeDto = {
    ...first,
    operation: { ...first.operation, tags: [...base, ...added] },
  }
  return { change, count: added.length }
}
