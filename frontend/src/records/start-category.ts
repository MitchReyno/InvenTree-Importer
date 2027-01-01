import { isDraftReference, type BatchRecordDto } from '@invimport/contracts'

/** The Part Confirm all would start, which prefills the start form: its name and category. */
export function proposedStart(record: BatchRecordDto) {
  const change = record.confirm_all
  const spec =
    change?.kind === 'start_part'
      ? change.spec
      : change?.kind === 'part' && 'choice' in change && change.choice.mode === 'create'
        ? change.choice.spec
        : undefined
  if (!spec) {
    return undefined
  }
  const category = isDraftReference(spec.category) ? undefined : spec.category.observation_id
  return { name: spec.name, ...(category ? { categoryId: category } : {}) }
}

/** The category the start proposed for the record's lot has, from the Part record offering it. */
export function startCategory(records: readonly BatchRecordDto[], record: BatchRecordDto) {
  const part = records.find(
    (item) =>
      item.type === 'part' &&
      item.confirm_all &&
      (item.part_ids.some((id) => record.part_ids.includes(id)) ||
        item.lot_ids.some((id) => record.lot_ids.includes(id))),
  )
  return part && proposedStart(part)?.categoryId
}
