import {
  ANSWERED_FIELDS,
  type AskingField,
  type BatchRecordDto,
  type RecordFieldDto,
  type RecordProposedValueDto,
} from '@invimport/contracts'

export const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  category: 'Category',
  tags: 'Tags',
  company: 'Company',
  mpn: 'MPN',
  sku: 'SKU',
  value: 'Value',
  quantity: 'Quantity',
  parameter: 'Parameter',
  manufacturer: 'Manufacturer',
  supplier: 'Supplier',
  units: 'Units',
  path: 'Path',
  batch: 'Stock batch',
  packaging: 'Packaging',
  condition: 'Condition',
  status: 'Status',
  notes: 'Stock notes',
  unit_price: 'Unit price',
  approximate: 'Approximate quantity',
}

export type Asked = NonNullable<BatchRecordDto['asked']>[number]
export type AnsweredField = (typeof ANSWERED_FIELDS)[number]

/** The record field an asked field's row shows. */
export const ROW_OF: Record<AskingField, string> = {
  mpn: 'mpn',
  manufacturer: 'manufacturer',
  quantity: 'quantity',
  packaging: 'packaging',
  date_code: 'batch',
  condition: 'condition',
}

/** An agent's value that doesn't fill its record's field, shown there until it is settled. */
export type WaitingValue = Pick<
  RecordProposedValueDto,
  'value' | 'step' | 'confidence' | 'sources' | 'used' | 'reasons'
>

export type FieldRow = {
  /** The record field's name, which keeps the row through a refresh. */
  id: string
  label: string
  /** The saved or filled field; absent for a row its question alone brings. */
  field?: RecordFieldDto
  waiting?: WaitingValue
  /** The field to ask about, whether or not it is asked now. */
  asks?: AskingField
  asked?: Asked
}

const overlaps = (left: readonly string[], right: readonly string[]) =>
  left.some((id) => right.includes(id))

/** The MPN proposed for a lot, with its manufacturer, from the record of the lot's Part. */
export function proposedIdentity(record: BatchRecordDto, records: readonly BatchRecordDto[]) {
  return records
    .filter(
      (item) =>
        item.type === 'part' &&
        (overlaps(item.part_ids, record.part_ids) || overlaps(item.lot_ids, record.lot_ids)),
    )
    .flatMap((item) => item.proposed_values ?? [])
    .find((value) => value.field === 'mpn')
}

function identityWaiting(proposed: RecordProposedValueDto | undefined): {
  mpn?: WaitingValue
  manufacturer?: WaitingValue
} {
  if (!proposed) {
    return {}
  }
  const { used, reasons, manufacturer } = proposed
  return {
    mpn: proposed,
    ...(manufacturer ? { manufacturer: { ...manufacturer, used, reasons } } : {}),
  }
}

/**
 * A record's fields as rows, with each question on the row of its field. A held value fills no
 * field, so it shows in its row as waiting; a lot's MPN and manufacturer, which its Part holds,
 * get rows while either is asked. `kept` keeps the row of a field with an unsaved answer.
 */
export function fieldRows(
  record: BatchRecordDto,
  records: readonly BatchRecordDto[],
  kept: ReadonlySet<AskingField>,
): FieldRow[] {
  const askedOn = (field: AskingField) => record.asked?.find((item) => item.field === field)

  const needed = (field: AskingField) => askedOn(field) !== undefined || kept.has(field)

  const rowOf = (id: string, field?: RecordFieldDto): FieldRow => {
    const asks = ANSWERED_FIELDS.find((item) => ROW_OF[item] === id)
    const held = record.proposed_values?.find(
      (value) => value.field === id && value.state === 'proposed' && value.used === 'held',
    )
    return {
      id,
      label: FIELD_LABELS[id] ?? id,
      ...(field ? { field } : {}),
      ...(held && (field?.value ?? null) === null ? { waiting: held } : {}),
      ...(asks && record.type === 'stock_item' ? { asks, asked: askedOn(asks) } : {}),
    }
  }

  const rows = record.fields.map((field) => rowOf(field.name, field))
  if (record.type !== 'stock_item') {
    return rows
  }
  for (const field of ANSWERED_FIELDS) {
    if (needed(field) && !rows.some((row) => row.id === ROW_OF[field])) {
      rows.push(rowOf(ROW_OF[field]))
    }
  }
  if (!needed('mpn') && !needed('manufacturer')) {
    return rows
  }
  const waiting = identityWaiting(proposedIdentity(record, records))
  const identity = (['mpn', 'manufacturer'] as const).map((field) => ({
    id: field,
    label: FIELD_LABELS[field],
    asks: field,
    asked: askedOn(field),
    ...(waiting[field] ? { waiting: waiting[field] } : {}),
  }))
  return [...identity, ...rows]
}
