import {
  ORDER_NUMBER_MAX_CHARACTERS,
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_CONDITION_STATUS,
  STOCK_PACKAGING_MAX_CHARACTERS,
  priceFits,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { ORDER_NOTE_TITLE } from './note-html.ts'
import { readsAsHtml, storedText } from './stored-text.ts'

// The fixed requests a purchase order takes: what the app may read, and the only bodies it may
// send. Anything else is refused before a request is made.

/** The tag that finds the app's own order again, from the batch's source and its order's draft. */
export function orderTag(originalSourceKey: string, draftId: string) {
  return `bench-order-${sha256(canonical([originalSourceKey, draftId]))
    .toString('hex')
    .slice(0, 24)}`
}

/** The key a lot's line has, from the barcode its stock gets. */
export function orderLineKey(barcode: string) {
  return `bench-line-${sha256(barcode).toString('hex').slice(0, 32)}`
}

const ORDER_TAG = /^bench-order-[0-9a-f]{24}$/
/** A line's `reference`, the same in every round of its lot. */
const LINE_KEY = /^bench-line-[0-9a-f]{32}$/

export const ORDER_DESCRIPTION_MAX_CHARACTERS = 250
/** InvenTree's `decimal(15, 5)`, which rounds a finer quantity (`sequence_order_line_refused`). */
const QUANTITY = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,5})?$/
const PRICE = /^(0|[1-9][0-9]{0,12})(\.[0-9]+)?$/

/** The global settings that change what an order does. */
export const ORDER_SETTINGS = [
  'PURCHASEORDER_AUTO_COMPLETE',
  'PURCHASEORDER_CONVERT_CURRENCY',
  'PURCHASEORDER_REQUIRE_RESPONSIBLE',
  'INVENTREE_DEFAULT_CURRENCY',
] as const
export type OrderSetting = (typeof ORDER_SETTINGS)[number]

interface Page {
  limit: number
  offset: number
}

export type OrderRead =
  | { kind: 'get_order'; pk: string }
  | ({ kind: 'list_tagged_orders'; tag: string } & Page)
  | ({ kind: 'search_supplier_orders'; supplier: string; search: string } & Page)
  | ({ kind: 'list_order_lines'; order: string } & Page)
  | { kind: 'get_order_setting'; setting: OrderSetting }

/** The transport's own checks, which every read shares. */
export interface ReadChecks {
  isPk: (value: unknown) => value is string
  isSearchText: (value: unknown) => value is string
  validPage: (page: Record<string, unknown>) => boolean
}

function refuseRead(): never {
  throw new Error('order_read_refused')
}

function hasOnly(value: object, names: readonly string[]) {
  const held = Object.keys(value)
  return held.length === names.length && names.every((name) => Object.hasOwn(value, name))
}

/**
 * The path of one order read. The lists name no ordering: InvenTree lists orders last number first and
 * lines by primary key (`sequence_order_line_create`), and adds the key to any ordering
 * (`get_ordering`, InvenTree/filters.py).
 */
export function orderReadPath(read: OrderRead, checks: ReadChecks): string {
  const { isPk, isSearchText, validPage } = checks

  const listed = (path: string, names: string[], filters: Record<string, string>) => {
    const page = read as unknown as Record<string, unknown>
    if (!hasOnly(read, ['kind', 'limit', 'offset', ...names]) || !validPage(page)) {
      refuseRead()
    }
    const query = new URLSearchParams(filters)
    query.set('limit', String(page.limit))
    query.set('offset', String(page.offset))
    return `${path}?${query.toString()}`
  }

  switch (read?.kind) {
    case 'get_order':
      return hasOnly(read, ['kind', 'pk']) && isPk(read.pk)
        ? `/api/order/po/${read.pk}/`
        : refuseRead()
    case 'list_tagged_orders':
      return typeof read.tag === 'string' && ORDER_TAG.test(read.tag)
        ? listed('/api/order/po/', ['tag'], { tag_name: read.tag })
        : refuseRead()
    case 'search_supplier_orders':
      return isPk(read.supplier) && isSearchText(read.search)
        ? listed('/api/order/po/', ['supplier', 'search'], {
            supplier: read.supplier,
            search: read.search,
          })
        : refuseRead()
    case 'list_order_lines':
      return isPk(read.order)
        ? listed('/api/order/po-line/', ['order'], { order: read.order })
        : refuseRead()
    case 'get_order_setting':
      return hasOnly(read, ['kind', 'setting']) && ORDER_SETTINGS.includes(read.setting)
        ? `/api/settings/global/${read.setting}/`
        : refuseRead()
    default:
      return refuseRead()
  }
}

type Check = (value: unknown) => boolean
interface Shape {
  required: Record<string, Check>
  optional?: Record<string, Check>
}

const STATUSES: ReadonlySet<unknown> = new Set(
  Object.values(STOCK_CONDITION_STATUS).map(({ code }) => code),
)

const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value)

/** Text InvenTree keeps as sent: within its field, already clean, and not read as HTML. */
const keptText =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value !== '' &&
    [...value].length <= max &&
    storedText(value) === value &&
    !readsAsHtml(value)

/** A number a line can hold as given, in packs. */
export const isLineQuantity: Check = (value) => matches(QUANTITY)(value) && Number(value) > 0

/** A price a line can hold as given, for each pack. */
export const isLinePrice: Check = (value) => matches(PRICE)(value) && priceFits(value as string)

export const isOrderNumber = keptText(ORDER_NUMBER_MAX_CHARACTERS)
export const isOrderDescription = keptText(ORDER_DESCRIPTION_MAX_CHARACTERS)

export const isCurrency = matches(/^[A-Z]{3}$/)

/** InvenTree's dates have no year 0. */
export function realDay(value: unknown) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value)
}

function shaped(value: unknown, { required, optional = {} }: Shape) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const known: Record<string, Check> = { ...required, ...optional }
  return (
    Object.keys(required).every((name) => Object.hasOwn(value, name)) &&
    Object.entries(value).every(
      ([name, field]) => Object.hasOwn(known, name) && known[name]!(field),
    )
  )
}

function parsed(bytes: string): unknown {
  try {
    return JSON.parse(bytes)
  } catch {
    return undefined
  }
}

/** One order, carrying only the app's own tag. InvenTree gives its number. */
function isOrder(body: unknown, { isPk }: ReadChecks) {
  return shaped(body, {
    required: {
      supplier: isPk,
      description: isOrderDescription,
      tags: (tags) => Array.isArray(tags) && tags.length === 1 && matches(ORDER_TAG)(tags[0]),
    },
    optional: {
      supplier_reference: isOrderNumber,
      creation_date: realDay,
      order_currency: isCurrency,
    },
  })
}

/** One line, never merged into another and never priced by InvenTree. */
function isLine(body: unknown, { isPk }: ReadChecks) {
  const priced = (body as Record<string, unknown> | undefined) ?? {}
  return (
    shaped(body, {
      required: {
        order: isPk,
        part: isPk,
        quantity: isLineQuantity,
        reference: matches(LINE_KEY),
        merge_items: (value) => value === false,
        auto_pricing: (value) => value === false,
      },
      optional: { purchase_price: isLinePrice, purchase_price_currency: isCurrency },
    }) &&
    // InvenTree would give a price sent alone its own default currency.
    Object.hasOwn(priced, 'purchase_price') === Object.hasOwn(priced, 'purchase_price_currency')
  )
}

/** The order's one note: its title and the order's primary key as a number, as a stock note's. */
function isOrderNote(body: unknown, { isPk }: ReadChecks) {
  return shaped(body, {
    required: {
      model_type: (value) => value === 'purchaseorder',
      model_id: (value) => Number.isSafeInteger(value) && isPk(String(value)),
      title: (value) => value === ORDER_NOTE_TITLE,
      content: (value) => typeof value === 'string' && value !== '',
    },
  })
}

const CREATES = {
  create_order: isOrder,
  create_order_line: isLine,
  order_note: isOrderNote,
} as const
export type OrderCreateKind = keyof typeof CREATES

export function isOrderCreate(kind: string): kind is OrderCreateKind {
  return Object.hasOwn(CREATES, kind)
}

export function requireOrderCreate(kind: OrderCreateKind, bytes: string, checks: ReadChecks) {
  if (!CREATES[kind](parsed(bytes), checks)) {
    throw new Error('order_send_refused')
  }
}

/** One line received under the lot's own key, which is what makes a repeat harmless. */
export function requireReceive(
  bytes: string,
  checks: ReadChecks,
  isOwnKey: (value: unknown) => boolean,
) {
  const item: Shape = {
    required: {
      line_item: checks.isPk,
      quantity: isLineQuantity,
      location: checks.isPk,
      barcode: isOwnKey,
    },
    optional: {
      status: (value) => STATUSES.has(value),
      batch_code: keptText(STOCK_BATCH_MAX_CHARACTERS),
      packaging: keptText(STOCK_PACKAGING_MAX_CHARACTERS),
    },
  }
  const one: Shape = {
    required: {
      items: (items) => Array.isArray(items) && items.length === 1 && shaped(items[0], item),
    },
  }
  if (!shaped(parsed(bytes), one)) {
    throw new Error('order_send_refused')
  }
}

/** What a stock create adds to name its order; its quantity is then always in pieces. */
export const ORDER_STOCK_FIELDS = ['purchase_order', 'supplier_part', 'use_pack_size'] as const

export function requireLinkedStock(body: Record<string, unknown>, { isPk }: ReadChecks) {
  const named = ORDER_STOCK_FIELDS.filter((field) => Object.hasOwn(body, field))
  if (!named.length) {
    return
  }
  const withPart = Object.hasOwn(body, 'supplier_part')
  const packs = withPart ? body.use_pack_size === false : !Object.hasOwn(body, 'use_pack_size')
  if (!isPk(body.purchase_order) || (withPart && !isPk(body.supplier_part)) || !packs) {
    throw new Error('stock_create_fields_refused')
  }
}
