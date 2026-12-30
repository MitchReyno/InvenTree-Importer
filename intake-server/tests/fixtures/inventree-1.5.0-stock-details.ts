import type { Pool } from 'pg'
import { tagKey } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { pageOf } from './inventree-1.5.0-catalogue-fake.ts'
import { byName, found } from './inventree-1.5.0-search.ts'
import { currentLinks } from './inventree-1.7.8-order-links.ts'
import {
  plainText,
  recorded,
  textLength,
  type Answer,
  type Client,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'

// The stock details and tags `/5` sends, as the recorded server stored them. InvenTree 1.7 has no
// `notes` field on stock, and drops one it is sent (`sequence_stock_create_notes_field.json`).

export const STOCK_DETAIL_FIELDS = [
  'status',
  'batch',
  'packaging',
  'purchase_price',
  'purchase_price_currency',
]

/** `stock_status_codes.json`: each code the server names, with its label. */
const STATUS_LABELS = new Map(
  Object.values(
    recorded('stock_status_codes').values as Record<string, { key: number; label: string }>,
  ).map((status) => [status.key, status.label]),
)
/**
 * The codes a write was recorded with (`sequence_stock_status_codes.json`,
 * `sequence_stock_create_details.json`). The server names others, such as 60 "Destroyed", whose
 * effect on an item is unrecorded.
 */
const RECORDED_STATUSES = new Set([10, 50, 55, 75])
const DEFAULT_STATUS = 10

/** Whether the server names this status code. */
export function statusNamed(value: unknown) {
  return STATUS_LABELS.has(value as number)
}

/** `currency_exchange.json` names these; `AUD` and `USD` were accepted, and `XAU`, absent, not. */
const OFFERED_CURRENCIES = new Set(
  Object.keys(recorded('currency_exchange').exchange_rates as object),
)

export function currencyOffered(currency: string) {
  return OFFERED_CURRENCIES.has(currency)
}

/** `sequence_stock_price_without_currency.json`: a price sent alone is in the base currency. */
const DEFAULT_CURRENCY = String(recorded('currency_exchange').base_currency)

/** `stock_create_packaging_too_long.json` and `stock_create_batch_too_long.json`. */
const REFUSED_LENGTHS: Record<string, number> = { packaging: 50, batch: 100 }

type FieldResult = { stored: Json } | { refused: Json } | { unmodelled: string }

function statusFields(value: unknown): FieldResult {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 999) {
    return { unmodelled: 'stock_status' }
  }
  if (STATUS_LABELS.has(value) && !RECORDED_STATUSES.has(value)) {
    return { unmodelled: 'stock_status' }
  }
  // `stock_create_status_invalid.json`: an unknown code is accepted and stored as 10.
  const status = STATUS_LABELS.has(value) ? value : DEFAULT_STATUS
  return {
    stored: { status, status_text: STATUS_LABELS.get(status), status_custom_key: status },
  }
}

function textField(name: string, value: unknown): FieldResult {
  // InvenTree refuses most of these as HTML (`strip_html_tags`), unrecorded.
  const html = typeof value === 'string' && /<[a-z/!?]|&#?[a-z0-9]{2}|\u00a0| {2}\n/i.test(value)
  if (html || !plainText(value) || value.includes('\n')) {
    return { unmodelled: `stock_${name}` }
  }
  const limit = REFUSED_LENGTHS[name]
  if (limit !== undefined && textLength(value) > limit) {
    return { refused: { [name]: [`Ensure this field has no more than ${limit} characters.`] } }
  }
  return { stored: { [name]: value } }
}

/**
 * `stock_create_price_too_precise.json`: a price is rounded to six places and answered as a
 * number. An exact half at the seventh place is unrecorded. So is a price of zero, which is read
 * from 1.5.0's source: `StockItem.purchase_price` takes any price down to an inclusive zero
 * (`MinMoneyValidator(0)`, InvenTree/fields.py), and the reply is `float(val)`
 * (`InvenTreeMoneySerializer.to_representation`, InvenTree/serializers.py).
 */
function roundedPrice(value: unknown): number | null {
  const parts = typeof value === 'string' && /^([0-9]{1,9})(?:\.([0-9]{1,18}))?$/.exec(value)
  if (!parts) {
    return null
  }
  const fraction = parts[2] ?? ''
  const rest = fraction.slice(6)
  if (/^50*$/.test(rest)) {
    return null
  }
  const kept = BigInt(`${parts[1]}${fraction.slice(0, 6).padEnd(6, '0')}`)
  const millionths = /^[5-9]/.test(rest) ? kept + 1n : kept
  return Number(millionths) / 1_000_000
}

function priceFields(body: Json): FieldResult {
  const price = roundedPrice(body.purchase_price)
  if (price === null) {
    return { unmodelled: 'stock_purchase_price' }
  }
  // A null currency isn't one left out: InvenTree's answer to it is unrecorded.
  const currency =
    'purchase_price_currency' in body ? body.purchase_price_currency : DEFAULT_CURRENCY
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    return { unmodelled: 'stock_purchase_price_currency' }
  }
  if (!currencyOffered(currency)) {
    // `stock_create_currency_unsupported.json`.
    return { refused: { purchase_price_currency: [`"${currency}" is not a valid choice.`] } }
  }
  return { stored: { purchase_price: price, purchase_price_currency: currency } }
}

/**
 * A create's details (`sequence_stock_create_details.json`): what the item stores, in the reply's
 * own fields, or the recorded refusal. More than one refused field at once is unrecorded.
 */
export function stockDetails(body: Json): FieldResult {
  const results: FieldResult[] = []
  if ('status' in body) {
    results.push(statusFields(body.status))
  }
  for (const name of ['batch', 'packaging']) {
    if (name in body) {
      results.push(textField(name, body[name]))
    }
  }
  if ('purchase_price' in body || 'purchase_price_currency' in body) {
    results.push(priceFields(body))
  }
  const unmodelled = results.find((result) => 'unmodelled' in result)
  if (unmodelled) {
    return unmodelled
  }
  const refused = results.filter((result) => 'refused' in result)
  if (refused.length > 0) {
    return refused.length === 1 ? refused[0]! : { unmodelled: 'stock_details_refused' }
  }
  const stored = results.map((result) => ('stored' in result ? result.stored : {}))
  return { stored: Object.assign({}, ...stored) as Json }
}

/**
 * A detail `PATCH`. Only `sequence_stock_patch_details.json`'s was recorded, which sent every
 * field with values the server keeps as sent, so anything a create would alter or refuse isn't
 * modelled here.
 */
export function patchedStockDetails(body: Json): Json | null {
  const complete =
    Object.keys(body).length === STOCK_DETAIL_FIELDS.length &&
    STOCK_DETAIL_FIELDS.every((name) => name in body)
  const result = complete ? stockDetails(body) : null
  if (!result || !('stored' in result)) {
    return null
  }
  const keptAsSent =
    result.stored.status === body.status &&
    /^[0-9]+(\.[0-9]{1,6})?$/.test(String(body.purchase_price))
  return keptAsSent ? result.stored : null
}

/** Tables only the `/5` behaviour has; a deleted item takes its details and tags with it. */
export async function initializeStockDetails(pool: Pool) {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS fake_stock_detail (
       item bigint PRIMARY KEY REFERENCES fake_stock (pk) ON DELETE CASCADE,
       fields jsonb NOT NULL DEFAULT '{}',
       edited boolean NOT NULL DEFAULT false
     );
     CREATE TABLE IF NOT EXISTS fake_stock_tag (
       item bigint NOT NULL REFERENCES fake_stock (pk) ON DELETE CASCADE,
       name text NOT NULL,
       PRIMARY KEY (item, name)
     );
     CREATE TABLE IF NOT EXISTS fake_tag (
       name text PRIMARY KEY,
       held_elsewhere boolean NOT NULL DEFAULT false
     );
     CREATE TABLE IF NOT EXISTS fake_deferred_tags (
       id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       item bigint NOT NULL,
       tags text[] NOT NULL
     );`,
  )
}

export async function storeStockDetails(
  client: Client,
  item: string,
  fields: Json,
  edited: boolean,
) {
  await client.query(
    `INSERT INTO fake_stock_detail (item, fields, edited) VALUES ($1, $2, $3)
     ON CONFLICT (item) DO UPDATE
     SET fields = fake_stock_detail.fields || excluded.fields,
         edited = fake_stock_detail.edited OR excluded.edited`,
    [item, fields, edited],
  )
}

export async function storedStockDetails(client: Client, item: string) {
  const result = await client.query(
    'SELECT fields, edited FROM fake_stock_detail WHERE item = $1',
    [item],
  )
  const row = result.rows[0] as { fields: Json; edited: boolean } | undefined
  return {
    details: await currentLinks(client, row?.fields ?? {}),
    edited: row?.edited ?? false,
  }
}

/**
 * The reads in `sequence_stock_tag_writes.json` and `sequence_stock_tags_replace.json` listed one
 * pair of tags, `NOS` first however they were sent. Ordering by name reproduces that pair and is
 * no evidence of the server's rule, so tests compare longer lists as sets.
 */
export async function stockTags(client: Client, item: string) {
  const result = await client.query(
    'SELECT name FROM fake_stock_tag WHERE item = $1 ORDER BY name COLLATE "C"',
    [item],
  )
  return result.rows.map((row) => row.name as string)
}

/** The tags of a `PATCH`, or null when the recordings don't say how they would be stored. */
export function sentTags(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const tags = value.filter((tag) => plainText(tag) && !/[,\n]/.test(tag) && textLength(tag) <= 100)
  const distinct = new Set(tags.map((tag) => tagKey(tag as string)))
  return distinct.size === value.length ? (tags as string[]) : null
}

/** Every tag the server has, and whether a record that isn't a Part is known to hold it. */
const KNOWN_TAGS = `
  SELECT name, held_elsewhere AS held FROM fake_tag
  UNION ALL SELECT name, true FROM fake_stock_tag
  UNION ALL SELECT unnest(tags), true FROM fake_match_stock
  UNION ALL SELECT unnest(tags), true FROM fake_order
  UNION ALL SELECT jsonb_array_elements_text(body->'tags'), false
    FROM fake_part WHERE jsonb_typeof(body->'tags') = 'array'`

/**
 * `GET /api/tag/`: every tag, or those a search finds, by name (`TagList` and `TagSerializer`,
 * common/api.py and common/serializers.py). Read from the source, not recorded, as are the PKs,
 * which are only a place in this list.
 */
export async function tagList(turn: Turn): Promise<Answer> {
  const { rows } = await turn.client.query<{ name: string }>(
    `SELECT DISTINCT name FROM (${KNOWN_TAGS}) known ORDER BY name`,
  )
  const tags = rows.map(({ name }, index) => ({ pk: index + 1, name, slug: `tag-${index + 1}` }))
  return pageOf(turn, found(tags, ['name'], turn.query.get('search')).sort(byName))
}

/**
 * How the server would spell a tag. `sequence_stock_tags_replace.json`: a tag another item holds
 * in another case keeps that spelling, compared in upper case (`tagKey`, contracts). Null when it is unrecorded: the other spelling is only on a
 * Part, or was only on an item that no longer has it.
 */
async function tagSpelling(client: Client, tag: string): Promise<string | null> {
  const result = await client.query(
    `SELECT name, bool_or(held) AS held
     FROM (${KNOWN_TAGS}) known
     WHERE upper(name) = upper($1)
     GROUP BY name`,
    [tag],
  )
  const known = result.rows as { name: string; held: boolean }[]
  if (known.length === 0 || (known.length === 1 && known[0]!.name === tag)) {
    return tag
  }
  return known.length === 1 && known[0]!.held ? known[0]!.name : null
}

/** The tags as the server would spell them, in the order sent. */
export async function spelledTags(client: Client, tags: string[]): Promise<string[] | null> {
  const spelled: string[] = []
  for (const tag of tags) {
    const name = await tagSpelling(client, tag)
    if (name === null) {
      return null
    }
    spelled.push(name)
  }
  return spelled
}

/** A tags `PATCH` replaces the item's whole set (`sequence_stock_tags_replace.json`). */
async function replaceTags(client: Client, item: string, tags: string[]) {
  await client.query('DELETE FROM fake_stock_tag WHERE item = $1', [item])
  await client.query(
    'INSERT INTO fake_stock_tag (item, name) SELECT $1, name FROM unnest($2::text[]) AS name',
    [item, tags],
  )
  await client.query(
    'INSERT INTO fake_tag (name) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING',
    [tags],
  )
  await storeStockDetails(client, item, {}, true)
}

/**
 * Stores a tags `PATCH`, or holds it back when `deferred`. Returns the tags as the server spells
 * them, or null when their spelling is unrecorded and nothing was stored.
 */
export async function patchStockTags(
  client: Client,
  item: string,
  tags: string[],
  deferred: boolean,
) {
  const spelled = await spelledTags(client, tags)
  if (spelled && deferred) {
    await client.query('INSERT INTO fake_deferred_tags (item, tags) VALUES ($1, $2)', [item, tags])
  } else if (spelled) {
    await replaceTags(client, item, spelled)
  }
  return spelled
}

/**
 * Commits each `stock_tags_deferred` update as InvenTree would have on arrival. An item deleted
 * meanwhile takes nothing. Returns the updates committed.
 */
export async function commitDeferredTags(pool: Pool) {
  return transaction(pool, async (client) => {
    const pending = await client.query('SELECT item, tags FROM fake_deferred_tags ORDER BY id')
    await client.query('DELETE FROM fake_deferred_tags')
    let committed = 0
    for (const update of pending.rows as { item: string; tags: string[] }[]) {
      const found = await client.query('SELECT 1 FROM fake_stock WHERE pk = $1', [update.item])
      if (found.rowCount) {
        const spelled = await spelledTags(client, update.tags)
        if (!spelled) {
          throw new Error('fake_unmodelled_tag_spelling')
        }
        await replaceTags(client, update.item, spelled)
        committed += 1
      }
    }
    return committed
  })
}

/** Drops each held-back update, as a request lost on the way changes nothing. */
export async function dropDeferredTags(pool: Pool) {
  return (await pool.query('DELETE FROM fake_deferred_tags')).rowCount ?? 0
}

/** Someone else's update, stored as a `PATCH` stores it. A deleted item takes nothing. */
export async function tagItem(pool: Pool, item: string, tags: string[]) {
  return transaction(pool, async (client) => {
    const found = await client.query('SELECT 1 FROM fake_stock WHERE pk = $1', [item])
    if (!found.rowCount) {
      return false
    }
    if (!(await patchStockTags(client, item, tags, false))) {
      throw new Error('fake_unmodelled_tag_spelling')
    }
    return true
  })
}

/** An item's stored tags; none once it is deleted. */
export async function itemTags(pool: Pool, item: string) {
  return transaction(pool, (client) => stockTags(client, item))
}

/** Another record on the server holds this tag, in this spelling. */
export async function holdTag(pool: Pool, name: string) {
  await pool.query(
    `INSERT INTO fake_tag (name, held_elsewhere) VALUES ($1, true)
     ON CONFLICT (name) DO UPDATE SET held_elsewhere = true`,
    [name],
  )
}
