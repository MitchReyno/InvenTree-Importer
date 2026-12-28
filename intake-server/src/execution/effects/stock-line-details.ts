import {
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_CONDITION_STATUS,
  STOCK_ITEM_NOTES_MAX_CHARACTERS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  canonicalAmount,
  priceFits,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { noteWouldChange } from '#/inventory/note-html.ts'
import { readsAsHtml, storedText } from '#/inventory/stored-text.ts'
import { approvedTagNamesValid } from '#/inventory/tags.ts'
import { planRecord } from './effects-keys.ts'

/**
 * What a `/5` stock line holds besides Part, quantity and location, named as InvenTree names it.
 * The create sends all of it but the notes, which InvenTree 1.7 keeps as a record of their own. Only the details the lot has are present, each as text: plan bytes hold no numbers.
 */
export interface StockLineDetails {
  batch?: string
  packaging?: string
  status?: string
  notes?: string
  purchase_price?: string
  purchase_price_currency?: string
}

/** What a stock create itself may carry. */
export const STOCK_DETAIL_FIELDS = [
  'batch',
  'packaging',
  'status',
  'purchase_price',
  'purchase_price_currency',
] as const satisfies readonly (keyof StockLineDetails)[]

/** The details a stock create sends: every one but the notes, which it would drop unsaid. */
export function sentDetails(details: StockLineDetails | undefined) {
  const { notes: _sentApart, ...sent } = details ?? {}
  return sent
}

const STATUSES: ReadonlySet<unknown> = new Set(
  Object.values(STOCK_CONDITION_STATUS).map(({ code }) => String(code)),
)

function text(value: unknown, max: number) {
  if (!isStored(value, max, false) || readsAsHtml(value)) {
    throw new Error('unsupported_stock_details')
  }
}

/** Notes are sent as HTML, so only text InvenTree removes from HTML would change. */
function notes(value: unknown) {
  if (!isStored(value, STOCK_ITEM_NOTES_MAX_CHARACTERS, true) || noteWouldChange(value)) {
    throw new Error('unsupported_stock_details')
  }
}

function isStored(value: unknown, max: number, multiline: boolean): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    [...value].length <= max &&
    storedText(value, multiline) === value
  )
}

function price(details: Record<string, unknown>) {
  const { purchase_price: amount, purchase_price_currency: currency } = details
  // InvenTree would give a price sent alone its own default currency.
  if (
    typeof amount !== 'string' ||
    !/^(0|[1-9][0-9]{0,12})(\.[0-9]+)?$/.test(amount) ||
    canonicalAmount(amount) !== amount ||
    !priceFits(amount) ||
    typeof currency !== 'string' ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    throw new Error('unsupported_stock_price')
  }
}

/**
 * A stock create's request text: its journalled body, with the status as the number InvenTree
 * requires (`sequence_stock_create_details.json`).
 */
export function stockCreateWire(body: Readonly<Record<string, unknown>>) {
  if (typeof body.status !== 'string') {
    return canonical(body)
  }
  return JSON.stringify({ ...body, status: Number(body.status) })
}

/** Refuses any detail or tag InvenTree would store other than as the plan holds it. */
export function checkStockLineDetails(value: unknown, tags: unknown) {
  const present = [...STOCK_DETAIL_FIELDS, 'notes' as const].filter((field) =>
    Object.hasOwn(value ?? {}, field),
  )
  const details = planRecord(value, present)
  if ('batch' in details) {
    text(details.batch, STOCK_BATCH_MAX_CHARACTERS)
  }
  if ('packaging' in details) {
    text(details.packaging, STOCK_PACKAGING_MAX_CHARACTERS)
  }
  if ('notes' in details) {
    notes(details.notes)
  }
  if ('status' in details && !STATUSES.has(details.status)) {
    throw new Error('unsupported_stock_status')
  }
  if ('purchase_price' in details || 'purchase_price_currency' in details) {
    price(details)
  }
  const named = Array.isArray(tags) && tags.every((tag) => typeof tag === 'string')
  if (!named || !approvedTagNamesValid(tags)) {
    throw new Error('unsupported_stock_tags')
  }
}
