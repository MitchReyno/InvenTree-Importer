import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import {
  barcodeHash,
  detailed,
  insertStock,
  keyOwner,
  lockBarcodes,
  stockRead,
} from './inventree-1.5.0-fake.ts'
import { locationKnown } from './inventree-1.5.0-records.ts'
import {
  hasFields,
  missingPk,
  recordedIn178,
  relatedPk,
  unmodelledAnswer,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'
import { statusNamed, stockDetails, storeStockDetails } from './inventree-1.5.0-stock-details.ts'
import { supplierPartRow, type SupplierPartRow } from './inventree-1.7.8-order-links.ts'
import {
  COMPLETE,
  decimalText,
  lineRow,
  moveOrder,
  orderRow,
  PLACED,
  settingValue,
  ZERO_REFUSED,
  type LineRow,
} from './inventree-1.7.8-orders.ts'

const RACED = recordedIn178('sequence_receive_twice_at_once', 1)

// Receiving one line of an order under `/5` (`PurchaseOrder.receive_line_items`, order/models.py).

interface Item {
  line: string
  location: string
  quantity: string
  barcode: string
  /** The item's stored details, or why one is refused. */
  details: { stored: Json } | { refused: Json }
}

const ITEM_FIELDS = ['line_item', 'quantity', 'location', 'barcode']
const ITEM_DETAILS = ['status', 'batch_code', 'packaging']

/** One item's own fields, or null when the recordings don't say what InvenTree makes of them. */
function itemOf(body: Json): Item | null {
  const [sent, ...others] = Array.isArray(body.items) ? (body.items as Json[]) : []
  if (!sent || others.length > 0 || !hasFields(body, ['items'])) {
    return null
  }
  const [line, location] = [relatedPk(sent.line_item), relatedPk(sent.location)]
  const quantity = decimalText(sent.quantity)
  const { barcode, status, batch_code: batch, packaging } = sent
  const keyed = typeof barcode === 'string' && /^[^\s{][^\s]*$/.test(barcode)
  if (!hasFields(sent, ITEM_FIELDS, ITEM_DETAILS) || !line || !location || !quantity || !keyed) {
    return null
  }
  // A create stores an unknown status as 10; a receipt refuses it (`sequence_receive_refused.json`).
  if (status !== undefined && !statusNamed(status)) {
    const refused = { status: [`"${String(status)}" is not a valid choice.`] }
    return { line, location, quantity, barcode, details: { refused } }
  }
  const details = stockDetails({
    status: status ?? 10,
    ...(batch === undefined ? {} : { batch }),
    ...(packaging === undefined ? {} : { packaging }),
  })
  if ('unmodelled' in details) {
    return null
  }
  if ('refused' in details && Object.hasOwn(details.refused, 'batch')) {
    const refused = { batch_code: details.refused.batch }
    return { line, location, quantity, barcode, details: { refused } }
  }
  return { line, location, quantity, barcode, details }
}

/** A line's price for one piece, to six places, or null when an exact half says nothing. */
function piecePrice(price: string, pack: number): number | null {
  const millionths = BigInt(price.replace('.', ''))
  const [kept, rest] = [millionths / BigInt(pack), millionths % BigInt(pack)]
  const twice = rest * 2n
  if (twice === BigInt(pack)) {
    return null
  }
  return Number(twice > BigInt(pack) ? kept + 1n : kept) / 1_000_000
}

/** What the item costs: nothing if its line has no price, or a price of zero (`sequence_receive_values.json`). */
async function receivedPrice(client: Client, line: LineRow, pack: number): Promise<Json | null> {
  const base = await settingValue(client, 'INVENTREE_DEFAULT_CURRENCY')
  if (line.purchase_price === null || Number(line.purchase_price) === 0) {
    return { purchase_price: null, purchase_price_currency: base }
  }
  const currency = line.purchase_price_currency
  const converts = await settingValue(client, 'PURCHASEORDER_CONVERT_CURRENCY')
  const price = piecePrice(line.purchase_price, pack)
  // The one conversion recorded gives no rate to work out another by.
  if (price === null || (converts && currency !== base)) {
    return null
  }
  return { purchase_price: price, purchase_price_currency: currency }
}

/**
 * Receives one line (`sequence_receive.json`, `sequence_receive_values.json`). A line takes more
 * than was ordered. What makes a repeat harmless is the barcode: one any item holds is refused. A
 * quantity is in the supplier part's packs, and the item's in pieces.
 *
 * `order_receive_raced` words that refusal as InvenTree does when the first receipt lands between its
 * two checks (`sequence_receive_twice_at_once.json`), which requests taking turns can't show. It
 * loaded the order before that receipt, so one that completed the order isn't seen, and a virtual
 * part's barcode is never stored (`receive_line_items`, order/models.py; neither is recorded).
 */
export async function receiveOrder({
  client,
  pk,
  body,
  requestId,
  fault,
}: ReceiveTurn): Promise<Answer> {
  const item = itemOf(body)
  if (!item) {
    return unmodelledAnswer('receive_body')
  }
  const order = await orderRow(client, pk)
  if (!order) {
    // `PurchaseOrderViewSet.get_order` (order/api.py; not recorded).
    return { status: 404, body: { detail: 'Purchase order not found' } }
  }
  await lockBarcodes(client)
  const hash = barcodeHash(item.barcode)
  const line = await lineRow(client, item.line)
  const taken = Boolean(await keyOwner(client, hash))
  const raced = taken && fault === 'order_receive_raced'
  const refused: Json = {
    ...(line ? {} : { line_item: [missingPk(item.line)] }),
    ...((await locationKnown(client, item.location))
      ? {}
      : { location: [missingPk(item.location)] }),
    ...(Number(item.quantity) > 0 ? {} : { quantity: ZERO_REFUSED }),
    ...(taken && !raced ? { barcode: ['Barcode is already in use'] } : {}),
    ...('refused' in item.details ? item.details.refused : {}),
  }
  if (Object.keys(refused).length > 1) {
    return unmodelledAnswer('refused_together')
  }
  if (!line || 'refused' in item.details || Object.keys(refused).length === 1) {
    return { status: 400, body: { items: { 0: refused } } }
  }
  if (order.status !== PLACED && !(raced && order.status === COMPLETE)) {
    const reason = "Lines can only be received against an order marked as 'PLACED'"
    return { status: 400, body: { non_field_errors: [reason] } }
  }
  const part = await supplierPartRow(client, line.supplier_part)
  if (line.purchase_order !== order.pk || !part) {
    return unmodelledAnswer('receive_line')
  }
  if (raced && !part.virtual) {
    return { status: 400, body: RACED }
  }
  const price = await receivedPrice(client, line, part.pack)
  if (!price) {
    return unmodelledAnswer('receive_price')
  }
  await client.query('UPDATE fake_order_line SET received = received + $2 WHERE pk = $1', [
    line.pk,
    item.quantity,
  ])
  const made = part.virtual
    ? []
    : [await receivedItem(client, { item, part, order: pk, price, hash, requestId })]
  const { line_items: lines, completed_lines: complete } = (await orderRow(client, pk))!
  if (complete === lines && (await settingValue(client, 'PURCHASEORDER_AUTO_COMPLETE'))) {
    await moveOrder(client, pk, 'complete')
  }
  return { status: 201, body: made, stored: 'order_receive' }
}

type ReceiveTurn = Pick<Turn, 'client' | 'pk' | 'body' | 'fault'> & { requestId: string | null }

export interface HandReceipt {
  order: string
  line: string
  location: string
  quantity: string
  barcode: string
}

/** Someone receives some of a line in InvenTree. Throws for a receipt InvenTree would refuse. */
export async function receiveByHand(pool: Pool, { order, line, ...receipt }: HandReceipt) {
  await transaction(pool, async (client) => {
    const body = { items: [{ line_item: line, ...receipt }] }
    const answer = await receiveOrder({ client, pk: order, body, fault: '', requestId: null })
    if (answer.status !== 201) {
      throw new Error(`fake_receipt_refused:${JSON.stringify(answer.body)}`)
    }
  })
}

interface Receipt {
  item: Item
  part: SupplierPartRow
  order: string
  price: Json
  hash: string
  requestId: string | null
}

/** Stores the received item and answers it as a plain read of it does (`sequence_receive.json`). */
async function receivedItem(
  client: Client,
  { item, part, order, price, hash, requestId }: Receipt,
): Promise<Json> {
  const pieces = await client.query<{ quantity: string }>(
    'SELECT trim_scale($1::numeric * $2)::text AS quantity',
    [item.quantity, part.pack],
  )
  const { quantity } = pieces.rows[0]!
  const row = await insertStock(client, requestId, part.part, item.location, quantity)
  await client.query('UPDATE fake_stock SET barcode_hash = $2 WHERE pk = $1', [row.pk, hash])
  const fields = {
    // A packaging the receipt leaves out is the supplier part's own.
    packaging: part.packaging,
    ...('stored' in item.details ? item.details.stored : {}),
    ...price,
    // A created item's is null (`sequence_stock_create_on_order.json`).
    serial: '',
    purchase_order: Number(order),
    supplier_part: Number(part.pk),
  }
  await storeStockDetails(client, row.pk, fields, false)
  return stockRead(await detailed(client, { ...row, barcode_hash: hash }, true), null)
}
