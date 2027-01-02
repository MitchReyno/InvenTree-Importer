import type { CaptureEditDto } from './capture.ts'
import { canonicalRecord } from './json.ts'
import type { BatchRecordsDto, RecordConfirmChangeDto, RecordProposedValueDto } from './records.ts'
import { PART_TAGS_MAX } from './records-proposed.ts'

/** The tags a suggestion's own edit gives the Part, or none for another value. */
export function suggestedTagEdit(value: RecordProposedValueDto) {
  const change = value.field === 'tag' ? value.confirm : null
  return change?.kind === 'record' && change.operation.op === 'set_tags'
    ? { ...change, operation: change.operation }
    : undefined
}

/**
 * One edit that adds every suggested tag to those the Part has, when there are several and all fit.
 */
export function addAllTags(values: readonly RecordProposedValueDto[]) {
  const edits = values.flatMap((value) => suggestedTagEdit(value) ?? [])
  const [first] = edits
  const base = first?.operation.base ?? []
  if (!first || edits.length < 2 || base.length + edits.length > PART_TAGS_MAX) {
    return undefined
  }
  const added = values.filter((value) => suggestedTagEdit(value)).map((value) => value.value)
  const change: RecordConfirmChangeDto = {
    ...first,
    operation: { ...first.operation, tags: [...base, ...added] },
  }
  return { change, count: added.length }
}

/** Whether the records still offer exactly this change to confirm what was proposed. */
export function stillOffered(
  { records }: Pick<BatchRecordsDto, 'records'>,
  change: CaptureEditDto['change'],
) {
  const sent = canonicalRecord(change)
  return records.some(({ proposed_values: values = [], confirm_all: all }) =>
    [all, addAllTags(values)?.change, ...values.map(({ confirm }) => confirm)].some(
      (offered) => offered && canonicalRecord(offered) === sent,
    ),
  )
}
