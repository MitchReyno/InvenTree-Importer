import type { Pool } from 'pg'
import { missingPk, relatedPk, type Client, type Json } from './inventree-1.5.0-shared.ts'

// The tables of `/5`'s purchase orders, and how a stock item names an order and a supplier part.

export async function initializeOrders(pool: Pool) {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS fake_order (
       pk bigint GENERATED ALWAYS AS IDENTITY (START WITH 16001) PRIMARY KEY,
       number integer NOT NULL,
       supplier bigint NOT NULL,
       supplier_reference text NOT NULL,
       description text NOT NULL,
       order_currency text,
       tags text[] NOT NULL,
       status integer NOT NULL,
       creation_date text NOT NULL,
       issue_date text,
       complete_date text
     );
     CREATE TABLE IF NOT EXISTS fake_order_line (
       pk bigint GENERATED ALWAYS AS IDENTITY (START WITH 17001) PRIMARY KEY,
       purchase_order bigint NOT NULL REFERENCES fake_order (pk) ON DELETE CASCADE,
       supplier_part bigint NOT NULL,
       reference text NOT NULL,
       quantity numeric(15, 5) NOT NULL,
       received numeric(15, 5) NOT NULL DEFAULT 0,
       purchase_price numeric(19, 6),
       purchase_price_currency text NOT NULL
     );
     CREATE TABLE IF NOT EXISTS fake_order_setting (key text PRIMARY KEY, value jsonb NOT NULL);
     CREATE TABLE IF NOT EXISTS fake_supplier_pack (
       pk bigint PRIMARY KEY,
       pack_quantity integer NOT NULL,
       packaging text
     );
     CREATE TABLE IF NOT EXISTS fake_virtual_part (pk bigint PRIMARY KEY);`,
  )
}

export interface SupplierPartRow {
  pk: string
  part: string
  part_name: string | null
  ipn: string | null
  sku: string
  mpn: string | null
  supplier: string
  /** Pieces in one pack (`SupplierPart.pack_quantity_native`). */
  pack: number
  packaging: string | null
  virtual: boolean
}

export async function supplierPartRow(client: Client, pk: string) {
  const found = await client.query<SupplierPartRow>(
    `SELECT listed.pk, listed.part, part.name AS part_name, part.ipn, listed.sku, maker.mpn,
            listed.supplier, COALESCE(pack.pack_quantity, 1) AS pack, pack.packaging,
            EXISTS (SELECT 1 FROM fake_virtual_part WHERE pk = listed.part) AS virtual
     FROM fake_listed_supplier_part listed
     LEFT JOIN fake_listed_part part ON part.pk = listed.part
     LEFT JOIN fake_listed_manufacturer_part maker ON maker.pk = listed.manufacturer_part
     LEFT JOIN fake_supplier_pack pack ON pack.pk = listed.pk
     WHERE listed.pk = $1`,
    [pk],
  )
  return found.rows[0]
}

export function orderReference(number: number) {
  return `PO-${String(number).padStart(4, '0')}`
}

async function orderNumber(client: Client, pk: unknown) {
  const found = await client.query<{ number: number }>(
    'SELECT number FROM fake_order WHERE pk = $1',
    [pk],
  )
  return found.rows[0]?.number
}

/**
 * An item's stored fields with its order and supplier part as they are now. Deleting either clears
 * the item's link (`on_delete=SET_NULL`, stock/models.py; not recorded).
 */
export async function currentLinks(client: Client, fields: Json): Promise<Json> {
  if (!Object.hasOwn(fields, 'purchase_order')) {
    return fields
  }
  const number = await orderNumber(client, fields.purchase_order)
  const named = fields.supplier_part
  const supplierPart = named ? await supplierPartRow(client, String(named)) : undefined
  return {
    ...fields,
    purchase_order: number === undefined ? null : fields.purchase_order,
    purchase_order_reference: number === undefined ? null : orderReference(number),
    supplier_part: supplierPart ? Number(supplierPart.pk) : null,
    SKU: supplierPart?.sku ?? null,
    MPN: supplierPart?.mpn ?? null,
  }
}

/** The stock create fields that name an order. */
export const ORDER_LINK_FIELDS = ['purchase_order', 'supplier_part', 'use_pack_size']

type Links = { stored: Json } | { refused: Json } | { unmodelled: string }

/**
 * What a stock create's order fields store (`sequence_stock_create_on_order.json`). `StockList.create`
 * (stock/api.py) looks the supplier part up before the serializer looks up the order. No recording
 * names a supplier part of another Part, or sends a pack flag other than `false`.
 */
export async function stockLinks(client: Client, body: Json, part: string): Promise<Links> {
  if (!ORDER_LINK_FIELDS.some((field) => Object.hasOwn(body, field))) {
    return { stored: {} }
  }
  const order = relatedPk(body.purchase_order)
  const named = Object.hasOwn(body, 'supplier_part')
  const supplierPart = named ? relatedPk(body.supplier_part) : null
  const flagged = Object.hasOwn(body, 'use_pack_size')
  if (!order || (named && !supplierPart) || (flagged && body.use_pack_size !== false)) {
    return { unmodelled: 'stock_order_fields' }
  }
  const row = supplierPart ? await supplierPartRow(client, supplierPart) : undefined
  if (supplierPart && !row) {
    // Read from the source, not recorded.
    return { refused: { supplier_part: 'The given supplier part does not exist' } }
  }
  if (row && row.pack !== 1 && !flagged) {
    const message = 'The supplier part has a pack size defined, but flag use_pack_size not set'
    return { refused: { use_pack_size: message } }
  }
  if ((await orderNumber(client, order)) === undefined) {
    return { refused: { purchase_order: [missingPk(order)] } }
  }
  if (row && row.part !== part) {
    return { unmodelled: 'stock_supplier_part_of_another_part' }
  }
  return {
    stored: { purchase_order: Number(order), supplier_part: row ? Number(row.pk) : null },
  }
}
