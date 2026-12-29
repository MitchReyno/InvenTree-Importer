import { attributionJson, strictJson } from '@invimport/contracts/json'
import { holdsValue } from '#/inventory/parameter-values.ts'
import { approvedTagsPresent } from '#/inventory/tags.ts'
import { isRealServerVersion } from './effects-version.ts'
import { responsePk } from '#/execution/response.ts'

/** All trustworthy identities survive malformed or multiple output responses. */
export function attributedPks(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value]
  const pks = new Set<string>()
  for (const item of values) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    try {
      pks.add(responsePk((item as Record<string, unknown>).pk))
    } catch {
      /* An invalid identity cannot discard valid sibling attribution. */
    }
  }
  return [...pks]
}

/**
 * How a create's reply is read. `/1`–`/3` compare sent values exactly. Later ones follow InvenTree
 * 1.5.0 (design D5): a stock create answers a one-element list, a quantity comes back as a number
 * and is compared as a decimal, and a model sent as `part` reads back as `part.part`. It puts an
 * item sent with no location in its Part's default one (`StockList.create`, stock/api.py:1150).
 */
export interface ReplyRules {
  real: boolean
  list: boolean
  /** Sent fields a read of the record isn't compared by. */
  ignored?: ReadonlySet<string>
}

/** An order is known by its supplier, number and date (`orderDifference`); the rest may be edited. */
const ORDER_DETAILS: ReadonlySet<string> = new Set(['tags', 'description', 'order_currency'])

export const EXACT_REPLIES: ReplyRules = { real: false, list: false }

/** One decoder per plan version and kind, shared by a create's confirmation and its verification. */
export function replyRules(version: string, kind: string, verification = false): ReplyRules {
  const real = isRealServerVersion(version)
  // A verification reads the record's detail, which is an object even for stock.
  return {
    real,
    list: real && kind === 'create_stock' && !verification,
    ...(verification && kind === 'create_order' ? { ignored: ORDER_DETAILS } : {}),
  }
}

/** InvenTree's content-type label for each model such a create names. */
const MODEL_LABELS: Record<string, string> = {
  part: 'part.part',
  stockitem: 'stock.stockitem',
  purchaseorder: 'order.purchaseorder',
}

/** What a create asks of InvenTree that no reply or read of its record gives back. */
const NOT_READ_BACK: ReadonlySet<string> = new Set([
  'copy_category_parameters',
  'merge_items',
  'auto_pricing',
  'use_pack_size',
])

/** A plan quantity and a reply's number name the same decimal; anything unclear does not. */
export function sameDecimal(observed: unknown, expected: string) {
  const text =
    typeof observed === 'number' && Number.isFinite(observed) ? String(observed) : observed
  if (typeof text !== 'string' || !/^[0-9]+(\.[0-9]+)?$/.test(text)) {
    return false
  }

  const normal = (value: string) => {
    const [whole, fraction = ''] = value.split('.')
    const digits = whole.replace(/^0+(?=[0-9])/, '')
    const decimals = fraction.replace(/0+$/, '')
    return decimals ? `${digits}.${decimals}` : digits
  }

  return normal(text) === normal(expected)
}

/**
 * InvenTree answers a price as a JSON number (`sequence_stock_create_details.json`), so a long one
 * is compared as the same nearest double; as text it is compared as a decimal.
 */
function samePrice(observed: unknown, expected: string) {
  return typeof observed === 'number'
    ? observed === Number(expected)
    : sameDecimal(observed, expected)
}

type SentFields = Record<string, string | string[] | null | boolean>

export function fieldsMatch(value: unknown, body: SentFields, rules: ReplyRules = EXACT_REPLIES) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  return differingFields(value as Record<string, unknown>, body, rules).length === 0
}

/** The sent fields a record holds another value for, or doesn't have. */
export function differingFields(
  row: Record<string, unknown>,
  body: SentFields,
  rules: ReplyRules = EXACT_REPLIES,
) {
  const matches = ([key, expected]: [string, SentFields[string]]) => {
    if (key === 'tags' && Array.isArray(expected)) {
      return approvedTagsPresent(expected, row.tags)
    }
    if (NOT_READ_BACK.has(key) || rules.ignored?.has(key)) {
      return true
    }
    if (key === 'image' && expected === true) {
      return typeof row.image === 'string' && row.image.length > 0
    }
    if (rules.real && key === 'quantity' && typeof expected === 'string') {
      return sameDecimal(row.quantity, expected)
    }
    if (rules.real && key === 'purchase_price' && typeof expected === 'string') {
      return samePrice(row.purchase_price, expected)
    }
    if (rules.real && key === 'model_type' && typeof expected === 'string') {
      return row.model_type === (MODEL_LABELS[expected] ?? expected)
    }
    if (rules.real && key === 'data' && typeof expected === 'string') {
      return holdsValue(row, expected)
    }
    // Only a stock create sends `location`; a new location's own is `parent`.
    if (rules.real && key === 'location' && expected === null) {
      return 'location' in row
    }
    const observed =
      typeof row[key] === 'number' && Number.isSafeInteger(row[key]) ? String(row[key]) : row[key]
    return observed === expected
  }

  return Object.entries(body).flatMap((field) => (matches(field) ? [] : [field[0]]))
}

export function supportedResponseEvidence(
  status: number,
  bytes: Buffer,
  body: Record<string, string | string[] | null | boolean>,
  successStatus = 201,
  rules: ReplyRules = EXACT_REPLIES,
) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const pks = attributedPks(attributionJson(text))
  let confirmed = false
  try {
    const parsed = strictJson(text)
    // A list reply confirms only as exactly one row; an empty or longer list stays unknown.
    const row = rules.list
      ? Array.isArray(parsed) && parsed.length === 1
        ? parsed[0]
        : null
      : parsed
    confirmed = status === successStatus && pks.length === 1 && fieldsMatch(row, body, rules)
  } catch {
    /* Loose evidence cannot establish complete output certainty. */
  }
  return { pks, confirmed }
}
