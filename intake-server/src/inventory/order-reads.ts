import { LIST_BODY_MAX_BYTES, type MatchListResult, type MatchTarget } from './match-reads.ts'
import { isCurrency, realDay, type OrderRead, type OrderSetting } from './order-requests.ts'
import {
  DETAIL_BODY_MAX_BYTES,
  blankAsNull,
  cancelBody,
  flag,
  jsonBody,
  malformed,
  nullablePk,
  object,
  pk,
  quantity,
  requiredText,
  unavailable,
  type MatchRecordResult,
} from './read-replies.ts'
import { LIST_MAX_TIMEOUT_MS, type MatchListOperation, type ReadOperation } from './transport.ts'

// What preparation reads of a purchase order, checked before anything in it is used.

/** InvenTree's own statuses (`PurchaseOrderStatus`, order/status_codes.py). */
const STATUSES: Record<number, HeldOrderStatus> = {
  10: 'pending',
  20: 'placed',
  25: 'on_hold',
  30: 'complete',
  40: 'cancelled',
  50: 'lost',
  60: 'returned',
}
export type HeldOrderStatus =
  'pending' | 'placed' | 'on_hold' | 'complete' | 'cancelled' | 'lost' | 'returned'

export interface HeldOrder {
  pk: string
  /** InvenTree's own number for it, such as PO-0012. */
  reference: string
  status: HeldOrderStatus
  /** Null once its supplier was deleted. */
  supplier: string | null
  number: string | null
  date: string | null
}

export interface HeldLine {
  pk: string
  reference: string | null
  /** The supplier part it is of, and that one's number; null once it was deleted. */
  supplierPart: string | null
  sku: string | null
  quantity: string
  received: string
  price: string | null
  currency: string | null
}

export interface HeldSupplierPart {
  pk: string
  sku: string
  /** Pieces in one pack. */
  pack: string
  packaging: string | null
}

export interface OrderSettings {
  autoComplete: boolean
  convertsCurrency: boolean
  needsResponsible: boolean
  defaultCurrency: string
}

export interface OrderPartFlags {
  pk: string
  purchaseable: boolean
  virtual: boolean
}

type OrderListRead = Extract<OrderRead, { kind: 'list_tagged_orders' | 'search_supplier_orders' }>
type LineListRead = Extract<OrderRead, { kind: 'list_order_lines' }>
type SupplierPartListRead = Extract<MatchListOperation, { kind: 'list_supplier_parts' }>

export interface OrderReader {
  setting(name: OrderSetting, timeoutMs?: number): Promise<MatchRecordResult<SettingValue>>
  order(pk: string, timeoutMs?: number): Promise<MatchRecordResult<HeldOrder>>
  orders(read: OrderListRead, timeoutMs?: number): Promise<MatchListResult<HeldOrder>>
  lines(read: LineListRead, timeoutMs?: number): Promise<MatchListResult<HeldLine>>
  supplierParts(
    read: SupplierPartListRead,
    timeoutMs?: number,
  ): Promise<MatchListResult<HeldSupplierPart>>
  part(pk: string): Promise<MatchRecordResult<OrderPartFlags>>
}

export interface SettingValue {
  setting: OrderSetting
  value: boolean | string
}

export interface OrderReadTarget extends Pick<MatchTarget, 'matchList' | 'read'> {
  readOrders: (operation: OrderRead, timeoutMs: number) => Promise<Response>
}

export function projectSetting(value: unknown, setting: OrderSetting): SettingValue {
  const row = object(value)
  if (row.key !== setting) {
    malformed()
  }
  if (setting !== 'INVENTREE_DEFAULT_CURRENCY') {
    return { setting, value: flag(row.value) }
  }
  return isCurrency(row.value) ? { setting, value: row.value as string } : malformed()
}

export function projectOrder(value: unknown): HeldOrder {
  const row = object(value)
  const status = typeof row.status === 'number' ? STATUSES[row.status] : undefined
  const date = blankAsNull(row.creation_date)
  if (!status || (date !== null && !realDay(date))) {
    malformed()
  }
  return {
    pk: pk(row.pk),
    reference: requiredText(row.reference),
    status,
    supplier: nullablePk(row.supplier),
    number: blankAsNull(row.supplier_reference),
    date,
  }
}

function amount(value: unknown) {
  const text = quantity(value)
  return text.startsWith('-') ? malformed() : text
}

export function projectLine(value: unknown, order: string): HeldLine {
  const row = object(value)
  if (pk(row.order) !== order) {
    malformed()
  }
  const price = row.purchase_price === null ? null : amount(row.purchase_price)
  return {
    pk: pk(row.pk),
    reference: blankAsNull(row.reference),
    supplierPart: nullablePk(row.part),
    sku: blankAsNull(row.sku),
    quantity: amount(row.quantity),
    received: amount(row.received),
    price,
    // InvenTree gives a line with no price its default currency, which says nothing.
    currency: price === null ? null : requiredText(row.purchase_price_currency),
  }
}

function projectSupplierPart(
  value: unknown,
  { part, supplier }: SupplierPartListRead,
): HeldSupplierPart {
  const row = object(value)
  if (pk(row.part) !== part || pk(row.supplier) !== supplier) {
    malformed()
  }
  const pack = amount(row.pack_quantity_native)
  return {
    pk: pk(row.pk),
    sku: requiredText(row.SKU),
    pack: Number(pack) > 0 ? pack : malformed(),
    packaging: blankAsNull(row.packaging),
  }
}

export function projectPart(value: unknown): OrderPartFlags {
  const row = object(value)
  return { pk: pk(row.pk), purchaseable: flag(row.purchaseable), virtual: flag(row.virtual) }
}

/** One page's rows, or a refusal of a page that isn't one InvenTree gives. */
export function pageOf<Row>(body: unknown, limit: number, project: (value: unknown) => Row) {
  const { count, results } = object(body)
  const whole = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
  if (!whole || !Array.isArray(results) || results.length > Math.min(limit, count)) {
    malformed()
  }
  return { count, rows: results.map(project) }
}

/** Reads for one order. A reply that can't be used is a result saying why, never an error. */
export function orderReader(target: OrderReadTarget): OrderReader {
  async function list<Row>(
    limit: number,
    send: () => Promise<Response>,
    timeoutMs: number,
    project: (value: unknown) => Row,
  ): Promise<MatchListResult<Row>> {
    try {
      const body = await jsonBody(await send(), LIST_BODY_MAX_BYTES, timeoutMs)
      return { kind: 'found', ...pageOf(body, limit, project) }
    } catch (error) {
      return unavailable(error)
    }
  }

  async function record<Value>(
    send: () => Promise<Response>,
    timeoutMs: number,
    project: (value: unknown) => Value,
  ): Promise<MatchRecordResult<Value>> {
    try {
      const response = await send()
      if (response.status === 404) {
        await cancelBody(response)
        return { kind: 'not_found' }
      }
      const value = project(await jsonBody(response, DETAIL_BODY_MAX_BYTES, timeoutMs))
      return { kind: 'found', value }
    } catch (error) {
      return unavailable(error)
    }
  }

  /** Another record's answer is malformed, never this record's absence. */
  const asked =
    <Value extends { pk: string }>(wanted: string, project: (value: unknown) => Value) =>
    (value: unknown) => {
      const read = project(value)
      return read.pk === wanted ? read : malformed()
    }

  return {
    setting: (setting, timeoutMs = LIST_MAX_TIMEOUT_MS) =>
      record(
        () => target.readOrders({ kind: 'get_order_setting', setting }, timeoutMs),
        timeoutMs,
        (value) => projectSetting(value, setting),
      ),
    order: (wanted, timeoutMs = LIST_MAX_TIMEOUT_MS) =>
      record(
        () => target.readOrders({ kind: 'get_order', pk: wanted }, timeoutMs),
        timeoutMs,
        asked(wanted, projectOrder),
      ),
    orders: (read, timeoutMs = LIST_MAX_TIMEOUT_MS) =>
      list(
        read.limit,
        () => target.readOrders(read, timeoutMs),
        timeoutMs,
        (value) => {
          const order = projectOrder(value)
          const filtered = read.kind === 'list_tagged_orders' || order.supplier === read.supplier
          return filtered ? order : malformed()
        },
      ),
    lines: (read, timeoutMs = LIST_MAX_TIMEOUT_MS) =>
      list(
        read.limit,
        () => target.readOrders(read, timeoutMs),
        timeoutMs,
        (value) => projectLine(value, read.order),
      ),
    supplierParts: (read, timeoutMs = LIST_MAX_TIMEOUT_MS) =>
      list(
        read.limit,
        () => target.matchList(read, timeoutMs),
        timeoutMs,
        (value) => projectSupplierPart(value, read),
      ),
    part: (wanted) =>
      record(
        () => target.read({ kind: 'get_part', pk: wanted } satisfies ReadOperation),
        LIST_MAX_TIMEOUT_MS,
        asked(wanted, projectPart),
      ),
  }
}
