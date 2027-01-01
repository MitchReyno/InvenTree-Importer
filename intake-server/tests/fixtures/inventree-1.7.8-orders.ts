import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { companyChoice, companyWithRole, pageOf } from './inventree-1.5.0-catalogue-fake.ts'
import { found } from './inventree-1.5.0-search.ts'
import {
  hasFields,
  INVALID_CHOICE,
  missingPk,
  notFoundAnswer,
  plainName,
  recordedIn178,
  relatedPk,
  textLength,
  unmodelledAnswer,
  without,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'
import { currencyOffered, sentTags, spelledTags, stockDetails } from './inventree-1.5.0-stock-details.ts'
import { orderReference, supplierPartRow } from './inventree-1.7.8-order-links.ts'

// Purchase orders and their lines under `/5`, as the recorded 1.7.8 server answered them.

/** What the fake leaves out rather than work out: a total in one currency, and a time. */
const OMITTED_FROM_ORDER = ['total_price', 'updated_at', 'supplier_detail']
const OMITTED_FROM_LINE = ['total_price', 'order_detail']

const CREATED = without(recordedIn178('sequence_order_create', 1), OMITTED_FROM_ORDER)
const READ = without(recordedIn178('sequence_order_create', 5), OMITTED_FROM_ORDER)
const ACTED = without(recordedIn178('sequence_order_issue', 3), OMITTED_FROM_ORDER)
const LINE_CREATED = without(recordedIn178('sequence_order_line_create', 0), OMITTED_FROM_LINE)
const [LINE_READ] = (
  recordedIn178('sequence_order_line_create', 3) as { results: Json[] }
).results.map((line) => without(line, OMITTED_FROM_LINE))

export const PENDING = 10
export const PLACED = 20
const ON_HOLD = 25
export const COMPLETE = 30
const CANCELLED = 40
const STATUS_TEXT: Record<number, string> = {
  [PENDING]: 'Pending',
  [PLACED]: 'Placed',
  [ON_HOLD]: 'On Hold',
  [COMPLETE]: 'Complete',
  [CANCELLED]: 'Cancelled',
}

/** `order.models.PurchaseOrder`'s and `PurchaseOrderLineItem`'s own field lengths. */
const MAX_SUPPLIER_REFERENCE = 64
const MAX_DESCRIPTION = 250
const MAX_LINE_REFERENCE = 100

/**
 * The settings an order reads, with InvenTree's own defaults (common/setting/system.py). The
 * recorded server had automatic completion off.
 */
const SETTINGS = {
  PURCHASEORDER_AUTO_COMPLETE: true,
  PURCHASEORDER_CONVERT_CURRENCY: false,
  PURCHASEORDER_REQUIRE_RESPONSIBLE: false,
  INVENTREE_DEFAULT_CURRENCY: 'USD',
} as const
export type FakeOrderSetting = keyof typeof SETTINGS

export async function settingValue(client: Client, key: FakeOrderSetting) {
  const stored = await client.query<{ value: unknown }>(
    'SELECT value FROM fake_order_setting WHERE key = $1',
    [key],
  )
  return stored.rows[0]?.value ?? SETTINGS[key]
}

/** `sequence_order_settings.json`. */
export async function settingDetail({ client, request }: Turn): Promise<Answer> {
  const key = /\/([A-Z_]+)\/$/.exec(request.url!)![1]!
  if (!Object.hasOwn(SETTINGS, key)) {
    return unmodelledAnswer('setting')
  }
  return { status: 200, body: { key, value: await settingValue(client, key as FakeOrderSetting) } }
}

interface OrderRow {
  pk: string
  number: number
  supplier: string | null
  supplier_name: string | null
  supplier_reference: string
  description: string
  order_currency: string | null
  tags: string[]
  status: number
  creation_date: string
  issue_date: string | null
  complete_date: string | null
  line_items: number
  completed_lines: number
}

/**
 * Orders by number, last first (`PurchaseOrderViewSet.ordering`; `sequence_order_lookup.json`). A
 * tag matches whole and in any case (the same recording). A deleted supplier leaves its orders
 * with none (`on_delete=SET_NULL`, order/models.py; not recorded).
 */
async function orderRows(
  client: Client,
  {
    pk = null,
    tag = null,
    supplier = null,
  }: Partial<Record<'pk' | 'tag' | 'supplier', string | null>>,
) {
  const listed = await client.query<OrderRow>(
    `SELECT held.pk, held.number, company.pk AS supplier, company.name AS supplier_name,
            held.supplier_reference, held.description, held.order_currency, held.tags, held.status,
            held.creation_date, held.issue_date, held.complete_date,
            (SELECT count(*)::int FROM fake_order_line WHERE purchase_order = held.pk)
              AS line_items,
            (SELECT count(*)::int FROM fake_order_line
             WHERE purchase_order = held.pk AND received >= quantity) AS completed_lines
     FROM fake_order held LEFT JOIN fake_known_company company ON company.pk = held.supplier
     WHERE ($1::bigint IS NULL OR held.pk = $1)
       AND ($2::text IS NULL OR EXISTS (
         SELECT 1 FROM unnest(held.tags) AS name WHERE upper(name) = upper($2)))
       AND ($3::bigint IS NULL OR held.supplier = $3)
     ORDER BY held.number DESC, held.pk DESC`,
    [pk, tag, supplier],
  )
  return listed.rows
}

export async function orderRow(client: Client, pk: string) {
  return (await orderRows(client, { pk }))[0]
}

/** The fields an order sets in every reply. */
function orderFields(row: OrderRow): Json {
  return {
    pk: Number(row.pk),
    reference: orderReference(row.number),
    supplier: row.supplier && Number(row.supplier),
    supplier_name: row.supplier_name,
    supplier_reference: row.supplier_reference,
    description: row.description,
    order_currency: row.order_currency,
    status: row.status,
    status_text: STATUS_TEXT[row.status],
    creation_date: row.creation_date,
    issue_date: row.issue_date,
    complete_date: row.complete_date,
  }
}

function orderCounts({ line_items, completed_lines }: OrderRow) {
  return { line_items, completed_lines }
}

const orderRead = (row: OrderRow): Json => ({
  ...READ,
  ...orderFields(row),
  ...orderCounts(row),
})

/** An order has its tags only when they are asked for (`sequence_order_create.json`). */
export async function orderDetail({ client, pk, query }: Turn): Promise<Answer> {
  const row = await orderRow(client, pk)
  if (!row) {
    return notFoundAnswer('PurchaseOrder')
  }
  const tags = query.has('tags') ? { tags: row.tags } : {}
  return { status: 200, body: { ...orderRead(row), ...tags } }
}

/** The fields of `PurchaseOrderViewSet.search_fields` (order/api.py) an order here can have. */
const SEARCHED = ['reference', 'supplier_name', 'supplier_reference', 'description']

/** `sequence_order_lookup.json`: by the app's tag, or one supplier's by a search. */
export async function orderList(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const rows = await orderRows(client, {
    tag: query.get('tag_name'),
    supplier: query.get('supplier'),
  })
  return pageOf(turn, found(rows.map(orderRead), SEARCHED, query.get('search')))
}

const HTML_REFUSED = ['Remove HTML tags from this value']

type TextCheck = 'kept' | 'refused' | 'unrecorded'

/**
 * What an order's text field does with marks (`sequence_order_create.json`,
 * `sequence_order_create_refused.json`): an `&` or `<` that starts no tag or entity is kept.
 */
function markedText(value: string): TextCheck {
  if (/<[a-z/!?]|&#?[a-z0-9]+;|\u00a0/i.test(value)) {
    return 'refused'
  }
  // Python also reads some entities without their semicolon, which nobody recorded.
  return /&(#|[a-z]{2})/i.test(value) ? 'unrecorded' : 'kept'
}

/** An order's text: null if kept, its refusal, or undefined when InvenTree's answer is unrecorded. */
function textRefusal(value: unknown, max: number): string[] | null | undefined {
  if (value === '') {
    return null
  }
  const plain = typeof value === 'string' && value === value.trim() && !/\p{Cc}|\p{Cs}/u.test(value)
  const check = plain ? markedText(value) : 'unrecorded'
  if (check === 'unrecorded') {
    return undefined
  }
  const marked = check === 'refused' ? HTML_REFUSED : null
  if (textLength(value as string) <= max) {
    return marked
  }
  return marked ? undefined : [`Ensure this field has no more than ${max} characters.`]
}

function isDay(value: unknown): value is string {
  const day = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
  return day !== null && new Date(`${day}T00:00:00Z`).toJSON()?.slice(0, 10) === day
}

/** InvenTree's own date, here UTC. */
function today() {
  return new Date().toISOString().slice(0, 10)
}

/** The refusals of one request, or a 501 for more than one at once, which nobody recorded. */
function refusal(refused: Json): Answer | null {
  const count = Object.keys(refused).length
  if (count === 0) {
    return null
  }
  return count === 1 ? { status: 400, body: refused } : unmodelledAnswer('refused_together')
}

/**
 * An order create (`sequence_order_create.json`, `sequence_order_create_refused.json`). InvenTree
 * numbers it one past the highest number it holds (`get_next_reference`, InvenTree/models.py).
 * Nothing here is unique: the same create sent twice makes two orders.
 */
export async function createOrder({ client, body }: Made): Promise<Answer> {
  const optional = ['supplier_reference', 'creation_date', 'order_currency', 'description', 'tags']
  const supplier = relatedPk(body.supplier)
  const { supplier_reference: number = '', description = '', order_currency: currency } = body
  const { creation_date: created = today(), tags = [] } = body
  const sent = Array.isArray(tags) && tags.length === 0 ? [] : sentTags(tags)
  if (!hasFields(body, ['supplier'], optional) || !supplier || !sent || !isDay(created)) {
    return unmodelledAnswer('order_create_values')
  }
  if (currency !== undefined && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))) {
    return unmodelledAnswer('order_currency')
  }
  const texts = {
    supplier_reference: textRefusal(number, MAX_SUPPLIER_REFERENCE),
    description: textRefusal(description, MAX_DESCRIPTION),
  }
  if (Object.values(texts).includes(undefined)) {
    return unmodelledAnswer('order_text')
  }
  const known = await companyChoice(client, supplier, 'supplier')
  const responsible = await settingValue(client, 'PURCHASEORDER_REQUIRE_RESPONSIBLE')
  const refused = refusal({
    ...Object.fromEntries(Object.entries(texts).filter(([, reason]) => reason)),
    ...(known ? {} : { supplier: [missingPk(supplier)] }),
    ...(currency === undefined || currencyOffered(currency as string)
      ? {}
      : { order_currency: [`"${currency as string}" is not a valid choice.`] }),
    ...(responsible ? { responsible: ['Responsible user or group must be specified'] } : {}),
  })
  if (refused) {
    return refused
  }
  if (!(await companyWithRole(client, supplier, 'supplier'))) {
    return unmodelledAnswer('order_supplier_unseeded')
  }
  // An order shares the tags of every other record.
  const spelled = await spelledTags(client, sent)
  if (!spelled) {
    return unmodelledAnswer('order_tag_spelling')
  }
  const made = await client.query<{ pk: string }>(
    `INSERT INTO fake_order
       (number, supplier, supplier_reference, description, order_currency, tags, status,
        creation_date)
     SELECT COALESCE(max(number), 0) + 1, $1::bigint, $2::text, $3::text, $4::text, $5::text[],
            $6::integer, $7::text
     FROM fake_order
     RETURNING pk`,
    [supplier, number, description, currency ?? null, spelled, PENDING, created],
  )
  const row = (await orderRow(client, made.rows[0]!.pk))!
  return {
    status: 201,
    body: { ...CREATED, ...orderFields(row), tags: row.tags },
    stored: 'order_create',
  }
}

export interface LineRow {
  pk: string
  purchase_order: string
  supplier_part: string
  reference: string
  quantity: string
  received: string
  purchase_price: string | null
  purchase_price_currency: string
}

async function lineReply(client: Client, row: LineRow, shape: Json): Promise<Json> {
  // A deleted supplier part leaves its lines without one (`on_delete=SET_NULL`, order/models.py).
  const part = await supplierPartRow(client, row.supplier_part)
  return {
    ...shape,
    pk: Number(row.pk),
    order: Number(row.purchase_order),
    part: part ? Number(part.pk) : null,
    sku: part?.sku ?? null,
    mpn: part?.mpn ?? null,
    ipn: part?.ipn ?? null,
    internal_part: part ? Number(part.part) : null,
    internal_part_name: part?.part_name ?? null,
    reference: row.reference,
    quantity: Number(row.quantity),
    received: Number(row.received),
    purchase_price: row.purchase_price === null ? null : Number(row.purchase_price),
    purchase_price_currency: row.purchase_price_currency,
  }
}

export async function lineRow(client: Client, pk: string) {
  const held = await client.query<LineRow>('SELECT * FROM fake_order_line WHERE pk = $1', [pk])
  return held.rows[0]
}

/** `sequence_receive.json`: a read answers what a list row does. */
export async function lineDetail({ client, pk }: Turn): Promise<Answer> {
  const row = await lineRow(client, pk)
  return row
    ? { status: 200, body: await lineReply(client, row, LINE_READ!) }
    : notFoundAnswer('PurchaseOrderLineItem')
}

/** An order's lines by PK (`sequence_order_line_create.json`; `sequence_order_deleted.json`). */
export async function lineList(turn: Turn): Promise<Answer> {
  const { client, query } = turn
  const order = query.get('order')!
  if (!(await orderRow(client, order))) {
    return { status: 400, body: { order: [INVALID_CHOICE] } }
  }
  const lines = await client.query<LineRow>(
    'SELECT * FROM fake_order_line WHERE purchase_order = $1 ORDER BY pk',
    [order],
  )
  const rows: Json[] = []
  for (const line of lines.rows) {
    rows.push(await lineReply(turn.client, line, LINE_READ!))
  }
  return pageOf(turn, rows)
}

/**
 * A decimal within `decimal(15, 5)`, as a number or its text. InvenTree rounds a finer one
 * (`sequence_order_line_refused.json`), which the app never sends.
 */
export function decimalText(value: unknown): string | null {
  const text = typeof value === 'number' ? String(value) : value
  return typeof text === 'string' && /^[0-9]{1,10}(\.[0-9]{1,5})?$/.test(text) ? text : null
}

export const ZERO_REFUSED = ['Quantity must be greater than zero']

/**
 * A line create (`sequence_order_line_create.json`, `sequence_order_line_refused.json`). Its
 * reference isn't unique, so the same create sent twice makes two lines. A merge or InvenTree's own
 * pricing isn't modelled. A cancelled order still takes a line (`sequence_order_hold_and_cancel.json`)
 * and a complete one doesn't (`sequence_order_complete.json`), unless a setting nobody recorded is on.
 */
export async function createOrderLine({ client, body }: Made): Promise<Answer> {
  const required = ['order', 'part', 'quantity', 'reference', 'merge_items', 'auto_pricing']
  const priced = Object.hasOwn(body, 'purchase_price')
  const quantity = decimalText(body.quantity)
  const [order, part] = [relatedPk(body.order), relatedPk(body.part)]
  const { reference } = body
  const fields = hasFields(body, required, ['purchase_price', 'purchase_price_currency'])
  if (!fields || body.merge_items !== false || body.auto_pricing !== false) {
    return unmodelledAnswer('order_line_fields')
  }
  if (!order || !part || !quantity || !plainName(reference, MAX_LINE_REFERENCE)) {
    return unmodelledAnswer('order_line_values')
  }
  if (priced !== Object.hasOwn(body, 'purchase_price_currency')) {
    return unmodelledAnswer('order_line_price')
  }
  const { purchase_price, purchase_price_currency } = body
  const price = stockDetails(priced ? { purchase_price, purchase_price_currency } : {})
  if ('unmodelled' in price) {
    return unmodelledAnswer('order_line_price')
  }
  const held = await orderRow(client, order)
  const supplierPart = await supplierPartRow(client, part)
  const refused = refusal({
    ...(held ? {} : { order: [missingPk(order)] }),
    ...(supplierPart ? {} : { part: [missingPk(part)] }),
    ...(Number(quantity) > 0 ? {} : { quantity: ZERO_REFUSED }),
    ...('refused' in price ? price.refused : {}),
  })
  if (refused) {
    return refused
  }
  if (supplierPart!.supplier !== held!.supplier) {
    const body = {
      part: ['Supplier must match purchase order'],
      order: ['Purchase order must match supplier'],
    }
    return { status: 400, body }
  }
  if (held!.status === COMPLETE) {
    const locked = ['The order is locked and cannot be modified']
    return { status: 400, body: { non_field_errors: locked } }
  }
  const stored = 'stored' in price ? price.stored : {}
  const made = await client.query<LineRow>(
    `INSERT INTO fake_order_line
       (purchase_order, supplier_part, reference, quantity, purchase_price, purchase_price_currency)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      order,
      part,
      reference,
      quantity,
      stored.purchase_price ?? null,
      stored.purchase_price_currency ?? (await settingValue(client, 'INVENTREE_DEFAULT_CURRENCY')),
    ],
  )
  const line = await lineReply(client, made.rows[0]!, LINE_CREATED)
  return { status: 201, body: line, stored: 'order_line_create' }
}

/** An order's actions and the statuses each starts from (`inventree_transition`, order/models.py). */
const ACTIONS = {
  issue: { method: 'place_order', from: [PENDING, ON_HOLD], to: PLACED },
  complete: { method: 'complete_order', from: [PLACED], to: COMPLETE },
  hold: { method: 'hold_order', from: [PENDING, PLACED], to: ON_HOLD },
  cancel: { method: 'cancel_order', from: [PENDING, ON_HOLD, PLACED], to: CANCELLED },
} as const
export type OrderAction = keyof typeof ACTIONS

/** Moves an order, dating it as InvenTree does. */
export async function moveOrder(client: Client, pk: string, action: OrderAction) {
  await client.query(
    `UPDATE fake_order SET status = $2,
       issue_date = CASE WHEN $3 = 'issue' THEN $4 ELSE issue_date END,
       complete_date = CASE WHEN $3 = 'complete' THEN $4 ELSE complete_date END
     WHERE pk = $1`,
    [pk, ACTIONS[action].to, action, today()],
  )
}

/** `sequence_order_issue.json`, `sequence_order_complete.json`: a move the status doesn't allow. */
function moveRefused(action: OrderAction, status: number): Answer | null {
  const { method, from, to } = ACTIONS[action]
  if ((from as readonly number[]).includes(status)) {
    return null
  }
  const detail =
    status === to
      ? `Purchase Order is already ${STATUS_TEXT[to]}`
      : `Transition '${method}' is not available from state '${status}'.`
  const body = { detail, transition: method, state: status, blocking_reason: null }
  return { status: 400, body }
}

/**
 * Issues or completes an order. A complete is refused for its unreceived lines before its status is
 * looked at (`sequence_order_issue.json`), and its reply holds nothing of the order. A missing order
 * gets the 404 a read does (`get_object`; not recorded).
 */
export function orderAction(action: 'issue' | 'complete') {
  return async ({ client, pk, body }: Turn): Promise<Answer> => {
    if (Object.keys(body).length > 0) {
      return unmodelledAnswer('order_action_body')
    }
    const row = await orderRow(client, pk)
    if (!row) {
      return notFoundAnswer('PurchaseOrder')
    }
    if (action === 'complete' && row.completed_lines < row.line_items) {
      const body = { accept_incomplete: ['Order has incomplete line items'] }
      return { status: 400, body }
    }
    const refused = moveRefused(action, row.status)
    if (refused) {
      return refused
    }
    await moveOrder(client, pk, action)
    const moved = (await orderRow(client, pk))!
    const whole = { ...ACTED, ...orderFields(moved), ...orderCounts(moved), tags: moved.tags }
    return {
      status: 201,
      body: action === 'issue' ? whole : { accept_incomplete: false },
      stored: `order_${action}`,
    }
  }
}

/** Every order as InvenTree would list it, with its tags and lines, oldest first. */
export async function storedOrders(client: Client) {
  const orders: Json[] = []
  for (const row of (await orderRows(client, {})).reverse()) {
    const lines = await client.query<LineRow>(
      'SELECT * FROM fake_order_line WHERE purchase_order = $1 ORDER BY pk',
      [row.pk],
    )
    orders.push({
      ...orderFields(row),
      tags: row.tags,
      lines: lines.rows.map((line) => ({
        pk: Number(line.pk),
        part: Number(line.supplier_part),
        reference: line.reference,
        quantity: Number(line.quantity),
        received: Number(line.received),
        purchase_price: line.purchase_price === null ? null : Number(line.purchase_price),
        purchase_price_currency: line.purchase_price_currency,
      })),
    })
  }
  return orders
}

/** Someone moves an order in InvenTree. Throws for a move InvenTree would refuse. */
export async function changeOrder(pool: Pool, pk: string, action: OrderAction) {
  await transaction(pool, async (client) => {
    const row = await orderRow(client, pk)
    if (!row || moveRefused(action, row.status)) {
      throw new Error(`fake_order_action_refused:${action}`)
    }
    await moveOrder(client, pk, action)
  })
}

/**
 * Someone deletes an order: its lines go with it (`on_delete=CASCADE`), as its files and notes do
 * (`InvenTreeAttachmentMixin.delete` and `InvenTreeNoteMixin.delete`, InvenTree/models.py). Only
 * the order and its lines are recorded (`sequence_order_deleted.json`). Its stock stays
 * (`currentLinks`).
 */
export async function deleteOrder(pool: Pool, pk: string) {
  await transaction(pool, async (client) => {
    await client.query(
      "DELETE FROM fake_part_attachment WHERE model_type = 'purchaseorder' AND part = $1",
      [pk],
    )
    await client.query("DELETE FROM fake_note WHERE model = 'purchaseorder' AND item = $1", [pk])
    await client.query('DELETE FROM fake_order WHERE pk = $1', [pk])
  })
}

/** What a create needs of its request, which one made by hand has too. */
type Made = Pick<Turn, 'client' | 'body'>

/** Someone adds an order, or a line to one. Throws for one InvenTree would refuse. */
export async function addToOrders(pool: Pool, kind: 'order' | 'line', body: Json) {
  return transaction(pool, async (client) => {
    const answer = await (kind === 'order' ? createOrder : createOrderLine)({ client, body })
    if (answer.status !== 201) {
      throw new Error(`fake_${kind}_refused:${JSON.stringify(answer.body)}`)
    }
    return String((answer.body as Json).pk)
  })
}

/** Someone deletes a line of an order, as its page lets them. */
export async function deleteOrderLine(pool: Pool, pk: string) {
  await pool.query('DELETE FROM fake_order_line WHERE pk = $1', [pk])
}

/** Someone changes how many packs a line is for. */
export async function editOrderLine(pool: Pool, pk: string, quantity: string) {
  await pool.query('UPDATE fake_order_line SET quantity = $2 WHERE pk = $1', [pk, quantity])
}

/** Someone gives an order another supplier reference. */
export async function renameOrder(pool: Pool, pk: string, reference: string) {
  await pool.query('UPDATE fake_order SET supplier_reference = $2 WHERE pk = $1', [pk, reference])
}

export async function setOrderSetting(pool: Pool, key: FakeOrderSetting, value: boolean | string) {
  await pool.query(
    `INSERT INTO fake_order_setting (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)],
  )
}

/** Someone says how many pieces a supplier part's pack holds, and how it is packed. */
export async function packSupplierPart(
  pool: Pool,
  pk: string,
  pack: number,
  packaging: string | null,
) {
  await pool.query(
    `INSERT INTO fake_supplier_pack (pk, pack_quantity, packaging) VALUES ($1, $2, $3)
     ON CONFLICT (pk) DO UPDATE
     SET pack_quantity = EXCLUDED.pack_quantity, packaging = EXCLUDED.packaging`,
    [pk, pack, packaging],
  )
}

/** Someone marks a Part virtual, so receiving it makes no stock. */
export async function makeVirtual(pool: Pool, part: string) {
  await pool.query('INSERT INTO fake_virtual_part (pk) VALUES ($1) ON CONFLICT DO NOTHING', [part])
}
