import type { AskingField, BatchRecordDto, RecordOriginDto } from '@invimport/contracts'
import { ROW_OF, type Asked, proposedIdentity } from '#/records/field-rows'
import type { Outcome } from '#/records/outcome-words'
import type { ExamineField, ExamineRecord } from './examine-fields'

type Lot = { record: BatchRecordDto; records: readonly BatchRecordDto[] }

/** The lot's stock item, which carries its outcomes and questions, among the batch's records. */
export function lotOfRecords(
  records: readonly BatchRecordDto[] | undefined,
  lotId: string,
): Lot | undefined {
  const record = records?.find((item) => item.type === 'stock_item' && item.lot_ids.includes(lotId))
  return records && record ? { record, records } : undefined
}

/** The questions asked on a field of Examine's list: a candidate can give both identity fields. */
export function askedBy(field: ExamineField): readonly AskingField[] {
  if (field.kind === 'value' && field.picks) {
    const { picks } = field
    return (['mpn', 'manufacturer'] as const).filter((asks) => picks[asks] !== undefined)
  }
  switch (field.key) {
    case 'mpn':
    case 'manufacturer':
    case 'quantity':
    case 'packaging':
    case 'date_code':
    case 'condition':
      return [field.key]
    default:
      return []
  }
}

const given = (origin: RecordOriginDto) =>
  origin.kind === 'step' || origin.kind === 'estimate' ? origin : undefined

/**
 * How the lot uses one of Examine's values, as its records say: only while that very output gave
 * the value they use, so a value the operator or a later output replaced shows no outcome.
 */
export function outcomeOf(
  lot: Lot | undefined,
  examined: ExamineRecord,
  field: ExamineField,
): Outcome | undefined {
  // A candidate giving both shows its MPN's: the two are used together.
  const [asks] = askedBy(field)
  if (!lot || !asks || examined.stale || field.kind !== 'value') {
    return undefined
  }
  const { record, records } = lot
  if (asks === 'mpn' || asks === 'manufacturer') {
    const proposed = proposedIdentity(record, records)
    const value = asks === 'mpn' ? proposed : proposed?.manufacturer
    // A manufacturer names its stage only, so its name tells whether it is this one.
    const same =
      asks === 'mpn'
        ? proposed?.proposal_id === examined.proposalId
        : proposed?.manufacturer?.step === 'examine'
    return same && value && field.picks?.[asks] === value.value
      ? { used: value.used, reasons: value.reasons, waits_on: value.waits_on, blocks: true }
      : undefined
  }
  const name = ROW_OF[asks]
  const filled = record.fields
    .filter((item) => item.name === name)
    .map((item) => given(item.origin))
    .find((origin) => origin?.proposal_id === examined.proposalId)
  const waiting = record.proposed_values?.find(
    (item) => item.field === name && item.proposal_id === examined.proposalId,
  )
  const source = filled?.used ? filled : waiting
  return source && { used: source.used, reasons: source.reasons, blocks: true }
}

/** The lot's questions on one of Examine's records. */
export const askedOf = (lot: Lot | undefined, kind: ExamineRecord['kind']): Asked[] =>
  (lot?.record.asked ?? []).filter(
    (item) => (item.field === 'mpn' || item.field === 'manufacturer') === (kind === 'identity'),
  )
