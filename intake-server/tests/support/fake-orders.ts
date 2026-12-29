import type { OrderRead } from '#/inventory/order-requests.ts'
import { keyHash } from '#/execution/effects/stock-scan.ts'
import { EXISTING_PART } from './effects-run-plan.ts'
import type { Fields, Reply } from './fake-inventory.ts'
import { recordingsOf } from './inventree-recordings.ts'
import { HELD_SUPPLIER_PART, MADE_ORDER, ORDER_SUPPLIER } from './order-plan.ts'

const { sequenceNamed } = recordingsOf('1.7.8')
const recorded = (name: string, step: number) => sequenceNamed(name).steps[step]!.response
/** What a recorded record has besides its ID. */
const fieldsOf = (name: string, step: number) => {
  const { body } = recorded(name, step)
  const { pk: _pk, ...fields } = (Array.isArray(body) ? body[0] : body) as Fields
  return fields
}

const ORDER = fieldsOf('sequence_order_issue', 3)
const LINE = fieldsOf('sequence_receive', 3)
const RECEIVED = fieldsOf('sequence_receive', 2)

const STATUS = {
  Pending: 10,
  Placed: 20,
  'On Hold': 25,
  Complete: 30,
  Cancelled: 40,
} as const
export type OrderStatus = keyof typeof STATUS

/** As the recorded server has them (`sequence_order_settings.json`), but for automatic completion. */
const SETTINGS: Record<string, unknown> = {
  PURCHASEORDER_AUTO_COMPLETE: false,
  PURCHASEORDER_CONVERT_CURRENCY: false,
  PURCHASEORDER_REQUIRE_RESPONSIBLE: false,
  INVENTREE_DEFAULT_CURRENCY: 'AUD',
}

interface Store {
  records: Map<string, Fields>
  store: (family: 'create_order' | 'create_order_line' | 'create_stock', fields: Fields) => Fields
}

/**
 * The purchase orders of `fakeInventory`, answered as 1.7.8 was recorded to, each supplier part's
 * pack being one piece. `tests/fixtures/inventree-1.7.8-orders.ts` has the source of each rule.
 */
export function fakeOrders({ records, store }: Store) {
  const settings = { ...SETTINGS }
  const held = (family: string, pk: unknown) => records.get(`${family}:${String(pk)}`)
  const gone = (model: string): Reply => ({
    status: 404,
    body: { detail: `No ${model} matches the given query.` },
  })
  /** InvenTree sends IDs as numbers. */
  const shown = (row: Fields) => ({ ...row, pk: Number(row.pk) })
  const page = (rows: Fields[]): Reply => ({
    status: 200,
    body: { count: rows.length, next: null, previous: null, results: rows.map(shown) },
  })
  const rowsOf = (family: string) =>
    [...records].filter(([key]) => key.startsWith(`${family}:`)).map(([, row]) => row)
  const statusFields = (status: OrderStatus) => ({ status: STATUS[status], status_text: status })

  const addOrder = (fields: Fields) => {
    const { supplier, ...rest } = fields
    const numbered = {
      supplier: Number(supplier),
      supplier_reference: '',
      creation_date: '2026-12-30',
    }
    return store('create_order', {
      ...ORDER,
      ...statusFields('Pending'),
      ...numbered,
      tags: [],
      ...rest,
    })
  }
  const addLine = ({ order, part, quantity, purchase_price: price = null, ...rest }: Fields) =>
    store('create_order_line', {
      ...LINE,
      ...rest,
      order: Number(order),
      part: Number(part),
      quantity: Number(quantity),
      received: 0,
      purchase_price: price === null ? null : Number(price),
    })
  /** The Part of a supplier part InvenTree had, or one the run made. */
  const partOf = (supplierPart: unknown) =>
    String(supplierPart) === HELD_SUPPLIER_PART ? EXISTING_PART : held('other', supplierPart)!.part

  const usual = {
    readOrders: (asked: OrderRead): Reply => {
      switch (asked.kind) {
        case 'get_order': {
          const row = held('create_order', asked.pk)
          // A plain read has no tags (`sequence_order_create.json`).
          return row
            ? { status: 200, body: shown({ ...row, tags: undefined }) }
            : gone('PurchaseOrder')
        }
        case 'get_order_setting':
          return { status: 200, body: { key: asked.setting, value: settings[asked.setting] } }
        case 'list_tagged_orders':
          return page(
            rowsOf('create_order').filter(({ tags }) => (tags as string[]).includes(asked.tag)),
          )
        case 'list_order_lines':
          return held('create_order', asked.order)
            ? page(rowsOf('create_order_line').filter(({ order }) => String(order) === asked.order))
            : recorded('sequence_order_deleted', 2)
        default:
          throw new Error(`fake_orders_unmodelled:${asked.kind}`)
      }
    },
    sendOrderAction: (action: 'issue' | 'complete', pk: string): Reply => {
      const row = held('create_order', pk)
      if (!row) {
        return gone('PurchaseOrder')
      }
      const issue = action === 'issue'
      const lines = rowsOf('create_order_line').filter((line) => String(line.order) === pk)
      if (row.status_text !== (issue ? 'Pending' : 'Placed')) {
        return issue ? recorded('sequence_order_issue', 5) : recorded('sequence_order_complete', 5)
      }
      if (!issue && lines.some((line) => Number(line.received) < Number(line.quantity))) {
        return recorded('sequence_order_complete', 0)
      }
      Object.assign(row, statusFields(issue ? 'Placed' : 'Complete'))
      return issue ? { status: 201, body: shown(row) } : recorded('sequence_order_complete', 3)
    },
    sendReceive: (pk: string, sent: string): Reply => {
      const [item] = (JSON.parse(sent) as { items: Fields[] }).items
      const {
        line_item: line,
        quantity,
        location,
        barcode,
        status,
        batch_code: batch,
        packaging,
      } = item!
      const order = held('create_order', pk)!
      if (order.status_text !== 'Placed') {
        return recorded('sequence_order_issue', 0)
      }
      const barcode_hash = keyHash(String(barcode))
      if ([...records.values()].some((row) => row.barcode_hash === barcode_hash)) {
        return recorded('sequence_receive', 6)
      }
      const row = held('create_order_line', line)!
      row.received = Number(row.received) + Number(quantity)
      const made = store('create_stock', {
        ...RECEIVED,
        part: Number(partOf(row.part)),
        quantity: Number(quantity),
        location: Number(location),
        purchase_order: Number(pk),
        supplier_part: row.part,
        batch: batch ?? '',
        packaging: packaging ?? null,
        status: status ?? 10,
        purchase_price: row.purchase_price,
        purchase_price_currency: row.purchase_price_currency,
        barcode_hash,
      })
      return { status: 201, body: [shown(made)] }
    },
  }

  return {
    usual,
    sendOrderRecord: (kind: string, body: Fields): Reply => ({
      status: 201,
      body: shown(kind === 'create_order' ? addOrder(body) : addLine(body)),
    }),
    /** What someone does in InvenTree, or did before the run. */
    byHand: {
      addOrder,
      addLine,
      /** The order an earlier round made, which `MADE_ORDER` names. */
      addMade: (status: OrderStatus = 'Placed') => {
        const made = {
          ...ORDER,
          ...statusFields(status),
          pk: MADE_ORDER.pk,
          supplier: Number(ORDER_SUPPLIER),
        }
        records.set(`create_order:${MADE_ORDER.pk}`, made)
      },
      move: (pk: string, status: OrderStatus) =>
        Object.assign(held('create_order', pk)!, statusFields(status)),
      change: (
        family: 'create_order' | 'create_order_line' | 'create_part',
        pk: string,
        fields: Fields,
      ) => Object.assign(held(family, pk)!, fields),
      remove: (family: 'create_order' | 'create_order_line', pk: string) =>
        records.delete(`${family}:${pk}`),
      set: (setting: string, value: unknown) => {
        settings[setting] = value
      },
    },
  }
}
