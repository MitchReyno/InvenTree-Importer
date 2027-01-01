import {
  STOCK_CONDITION_LABELS,
  STOCK_CONDITION_STATUS,
  type LotStockField,
  type PreparationNodeDto,
} from '@invimport/contracts'

type StockDetails = NonNullable<PreparationNodeDto['stock_details']>

const FIELD_LABELS: Record<LotStockField, string> = {
  batch: 'Stock batch',
  tags: 'Tags',
  packaging: 'Packaging',
  condition: 'Condition',
  notes: 'Stock notes',
  price: 'Unit price',
  approximate: 'Approximate quantity',
}

/** The condition with the InvenTree status it is added as, where that reads differently. */
function conditionText(condition: NonNullable<StockDetails['condition']>) {
  const label = STOCK_CONDITION_LABELS[condition]
  const status = STOCK_CONDITION_STATUS[condition].label
  return label === status ? label : `${label} (InvenTree status ${status})`
}

/** Quoted when it holds a comma, so one tag never reads as two. */
function tagText(tag: string) {
  return tag.includes(',') ? `“${tag}”` : tag
}

/**
 * What a stock item is added with, one line each and never shortened: approval covers all of it.
 * Undecided details, which write nothing, share a line. Notes come last, as they can hold several.
 */
export function stockDetailLines(details: StockDetails | undefined) {
  if (!details) {
    return []
  }
  const { batch, packaging, condition, price, tags, notes, not_set: undecided } = details

  const line = (field: LotStockField, value: string | undefined) =>
    value ? [`${FIELD_LABELS[field]} · ${value}`] : []

  return [
    ...line('batch', batch),
    ...line('packaging', packaging),
    ...line('condition', condition && conditionText(condition)),
    ...line('price', price && `${price.amount} ${price.currency}`),
    ...line('tags', tags?.map(tagText).join(', ')),
    ...(undecided?.length
      ? [`Not set · ${undecided.map((field) => FIELD_LABELS[field]).join(', ')}`]
      : []),
    ...line('notes', notes),
  ]
}
