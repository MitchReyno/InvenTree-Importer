import {
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_CONDITION_STATUS,
  STOCK_ITEM_NOTES_MAX_CHARACTERS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  canonicalAmount,
  priceFits,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { approvedTagNamesValid } from '#/inventory/tags.ts'
import { planRecord } from './effects-keys.ts'

/**
 * What a `/5` stock create sends besides Part, quantity and location, named as InvenTree names
 * it. Only the details the lot has are present, each as text: plan bytes hold no numbers.
 */
export interface StockLineDetails {
  batch?: string
  packaging?: string
  status?: string
  notes?: string
  purchase_price?: string
  purchase_price_currency?: string
}

export const STOCK_DETAIL_FIELDS = [
  'batch',
  'packaging',
  'status',
  'notes',
  'purchase_price',
  'purchase_price_currency',
] as const satisfies readonly (keyof StockLineDetails)[]

const STATUSES: ReadonlySet<unknown> = new Set(
  Object.values(STOCK_CONDITION_STATUS).map(({ code }) => String(code)),
)

/**
 * Text as InvenTree 1.5.0 stores it (`CleanMixin.clean_string`, InvenTree/mixins.py): trimmed,
 * without control characters or direction marks. Only notes keep line breaks. A tab becomes
 * spaces, as the server would join the words around it. A no-break space becomes a plain one, and
 * lines lose their trailing spaces, which Markdown reads as a tag: the server refuses both.
 */
export function storedStockText(text: string, multiline = false) {
  const cleaned = text
    .replaceAll('\t', multiline ? '    ' : ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e]/gu, '')
    .replaceAll('\u00a0', ' ')
  return (multiline ? cleaned.replace(/(?<! ) +\n/g, '\n') : cleaned.replaceAll('\n', '')).trim()
}

/** The entities HTML reads without a semicolon, wherever they start: `series&parallel` holds `&para`. */
const BARE_ENTITIES = `
  AElig AMP Aacute Acirc Agrave Aring Atilde Auml COPY Ccedil ETH Eacute Ecirc Egrave Euml
  GT Iacute Icirc Igrave Iuml LT Ntilde Oacute Ocirc Ograve Oslash Otilde Ouml QUOT REG
  THORN Uacute Ucirc Ugrave Uuml Yacute aacute acirc acute aelig agrave amp aring atilde
  auml brvbar ccedil cedil cent copy curren deg divide eacute ecirc egrave eth euml frac12
  frac14 frac34 gt iacute icirc iexcl igrave iquest iuml laquo lt macr micro middot nbsp
  not ntilde oacute ocirc ograve ordf ordm oslash otilde ouml para plusmn pound quot raquo
  reg sect shy sup1 sup2 sup3 szlig thorn times uacute ucirc ugrave uml uuml yacute yen
  yuml
`
  .trim()
  .split(/\s+/)

const BARE_ENTITY = new RegExp(`&(${BARE_ENTITIES.join('|')})`)

/**
 * Whether InvenTree 1.5.0 would take the text for HTML and refuse it (`strip_html_tags`,
 * InvenTree/helpers.py): `<` straight before a letter, `/`, `!` or `?`, or an entity. Any
 * `&name;` counts, known or not.
 */
export function readsAsHtml(text: string) {
  return /<[a-z/!?]|&(#[0-9]|#x[0-9a-f]|[a-z][a-z0-9]+;)/i.test(text) || BARE_ENTITY.test(text)
}

function text(value: unknown, max: number, multiline = false) {
  if (
    typeof value !== 'string' ||
    !value ||
    [...value].length > max ||
    storedStockText(value, multiline) !== value ||
    readsAsHtml(value)
  ) {
    throw new Error('unsupported_stock_details')
  }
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
  const present = STOCK_DETAIL_FIELDS.filter((field) => Object.hasOwn(value ?? {}, field))
  const details = planRecord(value, present)
  if ('batch' in details) {
    text(details.batch, STOCK_BATCH_MAX_CHARACTERS)
  }
  if ('packaging' in details) {
    text(details.packaging, STOCK_PACKAGING_MAX_CHARACTERS)
  }
  if ('notes' in details) {
    text(details.notes, STOCK_ITEM_NOTES_MAX_CHARACTERS, true)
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
