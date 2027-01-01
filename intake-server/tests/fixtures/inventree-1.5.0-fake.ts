import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { sequenceNamed } from '../support/inventree-recordings.ts'
import { pickerRead } from './inventree-1.5.0-pickers.ts'
import { locationKnown } from './inventree-1.5.0-records.ts'
import {
  answer,
  INVALID_CHOICE,
  notFound,
  locationDeleted,
  missingPk,
  objectBody,
  partDeleted,
  pageLinks,
  partMissing,
  recorded,
  recordedIn178,
  RECORD_REFUSED,
  recordedRow,
  relatedPk,
  reply,
  unmodelled,
  unmodelledAnswer,
  without,
  type Answer,
  type Client,
  type Json,
} from './inventree-1.5.0-shared.ts'
import {
  sentTags,
  STOCK_DETAIL_FIELDS,
  stockDetails,
  stockTags,
  storedStockDetails,
  storeStockDetails,
} from './inventree-1.5.0-stock-details.ts'
import {
  FIFTH_ATTACHMENT_FILE,
  FIFTH_IMAGE_FILE,
  fifthUpload,
  fifthUploadRefusal,
  storedFilename,
} from './inventree-1.5.0-uploads.ts'
import { deleteItemNotes } from './inventree-1.7.8-notes.ts'
import { ORDER_LINK_FIELDS, stockLinks } from './inventree-1.7.8-order-links.ts'
import { parseAttachmentMultipart } from './part-attachment-fake.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from './inventree-1.5.0-tokens.ts'

/** `sequence_invalid_token.json`: an unknown token gets this 401 on every identity read. */
const INVALID_TOKEN = recorded('sequence_invalid_token', 0)
const API_ROOT = recorded('api_root')
const USERS = new Map([
  [
    FAKE_WRITER_TOKEN,
    { writer: true, me: recorded('user_me_writer'), roles: recorded('user_me_roles_writer') },
  ],
  [
    FAKE_READER_TOKEN,
    { writer: false, me: recorded('user_me_reader'), roles: recorded('user_me_roles_reader') },
  ],
])

/**
 * Stock reply keys that describe the Part and location records. The fake holds no such records
 * for created stock, so it leaves these keys out rather than inventing them.
 */
const OMITTED_STOCK_KEYS = [
  'part_detail',
  'location_detail',
  'location_path',
  'supplier_part_detail',
]
const STOCK_CREATE_ROW = without(recordedRow('stock_create_plain'), OMITTED_STOCK_KEYS)
const STOCK_READ = without(recorded('stock_read'), OMITTED_STOCK_KEYS)
/** The stock create fields the recordings sent; the fake models no others. */
const STOCK_CREATE_FIELDS = new Set(['part', 'quantity', 'location', 'barcode', 'tags'])

const SCAN_MISS = recorded('barcode_scan_miss')
const SCAN_HIT = recorded('barcode_scan_hit')
/**
 * A barcode reply's item: `barcode_scan_hit.json` and `barcode_link_taken.json` serialise it
 * without the counts a detail read annotates (`allocated`, `tracking_items` and the like are null).
 */
const BARCODE_INSTANCE = without((SCAN_HIT.stockitem as Json).instance as Json, OMITTED_STOCK_KEYS)
const LINK_TAKEN = recorded('barcode_link_taken')
const LINK_FREE = recorded('barcode_link_free')
const UNLINK = recorded('barcode_unlink')

const ATTACHMENT_UPLOAD = recorded('stock_attachment_upload')
const ATTACHMENT_READ = recorded('stock_attachment_read')
const DOTTED_MODEL_TYPE = recorded('dotted_model_type_attachment')
const OVER_UPLOAD_LIMIT = recorded('attachment_over_upload_limit')
const LEGACY_ROUTE = recorded('legacy_stock_attachment_route')
/**
 * `attachment_over_upload_limit.json`: 10 MiB + 1 byte was refused. A file of exactly 10 MiB is
 * unrecorded; the fake accepts it, as design D6's "over 10 MiB" assumes.
 */
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
/** Attachment model types the `/4` sends name; other valid InvenTree types are not modelled. */
const ATTACHMENT_MODELS = new Set(['part', 'stockitem'])

/** A key taken by someone else (`key_taken` fault) is put on a new item of this existing Part. */
const FOREIGN_ITEM_PART = '29'

/** An attachment's file, under the name the app's multipart framing gives it. */
const ATTACHMENT_FILE =
  /^\/media\/attachments\/(part|stockitem)\/([1-9][0-9]*)\/(bench-[a-f0-9-]+\.(?:pdf|png|jpg))$/

/** A Part image, under the name the effects fake gives it. */
const PART_IMAGE_FILE = /^\/media\/part_images\/[a-z0-9-]+\.png$/

/**
 * The stack's media proxy (`tooling/inventree-dev/proxy/Caddyfile`), as task 7 recorded it: any
 * valid token gets the file with `Content-Disposition: attachment`; no token or an unknown one
 * gets InvenTree's `/auth/` 401; a missing file gets Caddy's empty 404.
 */
const MEDIA_DOWNLOAD = sequenceNamed('sequence_media_proxy_download').steps
const MEDIA_SERVED = MEDIA_DOWNLOAD[1]!.response
const MEDIA_REFUSED = MEDIA_DOWNLOAD[3]!.response
const MEDIA_MISSING = sequenceNamed('sequence_deleted_attachment_file').steps[1]!.response

interface Route {
  method: 'GET' | 'POST' | 'PATCH'
  path: RegExp
}

/** The routes this behaviour answers itself, each from its recording. */
const RECORDED_ROUTES: Route[] = [
  { method: 'GET', path: /^\/api\/$/ },
  { method: 'GET', path: /^\/api\/user\/me\/(roles\/)?$/ },
  { method: 'POST', path: /^\/api\/stock\/$/ },
  { method: 'GET', path: /^\/api\/stock\/[1-9][0-9]*\/$/ },
  { method: 'POST', path: /^\/api\/barcode\/((un)?link\/)?$/ },
  { method: 'POST', path: /^\/api\/stock\/attachment\/$/ },
  { method: 'POST', path: /^\/api\/attachment\/$/ },
  { method: 'GET', path: /^\/api\/attachment\/[1-9][0-9]*\/$/ },
  // Through the media proxy (`sequence_media_proxy_download.json`).
  { method: 'GET', path: ATTACHMENT_FILE },
  // `sequence_part_image_proxy_download.json`.
  { method: 'GET', path: PART_IMAGE_FILE },
]

/** What Capture's pickers read, recorded too. `/5` answers these from its own table. */
const PICKER_ROUTES: Route[] = [
  { method: 'GET', path: /^\/api\/(stock\/location|company)\/([1-9][0-9]*\/)?$/ },
  { method: 'GET', path: /^\/api\/part\/category\/$/ },
]

/**
 * The routes `/4` needs beyond those, unchanged by its own new effects. Each keeps the owned
 * fake's answer (Match, effects and record fakes) and is unrecorded unless its note says so.
 */
const OWNED_FAKE_ROUTES: Route[] = [
  // Match's list reads and the connection probe (`/api/part/?limit=1`): owned-fake list shapes.
  {
    method: 'GET',
    path: /^\/api\/(part|company\/part\/manufacturer|company\/part|stock|parameter|attachment|part\/category\/parameters)\/$/,
  },
  // Part and catalogue record reads: owned-fake shapes, a subset of InvenTree's fields.
  {
    method: 'GET',
    path: /^\/api\/(part|part\/category|parameter\/template|part\/category\/parameters|parameter|company\/part\/manufacturer|company\/part)\/[1-9][0-9]*\/$/,
  },
  // Part create stores tags as `sequence_part_tag_writes.json` records; the reply is a subset.
  { method: 'POST', path: /^\/api\/part\/$/ },
  // Parameter create: `parameter_create.json`'s dotted label; the reply is a subset of its fields.
  { method: 'POST', path: /^\/api\/parameter\/$/ },
  // Manufacturer and supplier Part, location and company creates: owned-fake replies.
  {
    method: 'POST',
    path: /^\/api\/(company\/part\/manufacturer|company\/part|stock\/location|company)\/$/,
  },
  // Part image PATCH (`part_image_patch.json` returns the whole Part; the fake a subset) and
  // parameter fill PATCH (`sequence_parameter_update.json` adds `data_numeric`, `updated_by`).
  { method: 'PATCH', path: /^\/api\/(part|parameter)\/[1-9][0-9]*\/$/ },
]

function routed(routes: Route[], method: string | undefined, path: string) {
  return routes.some((route) => route.method === method && route.path.test(path))
}

/** InvenTree stores a barcode as the MD5 of its data (`barcode_scan_miss.json`'s `barcode_hash`). */
export function barcodeHash(data: string) {
  return createHash('md5').update(data).digest('hex')
}

export async function initializeInventreeFake(pool: Pool) {
  await pool.query(
    `ALTER TABLE fake_stock ADD COLUMN IF NOT EXISTS barcode_hash text NOT NULL DEFAULT '';
     -- \`creation_date\` can be null (stock/models.py:1315), though a create always sets it.
     ALTER TABLE fake_stock ADD COLUMN IF NOT EXISTS created timestamptz DEFAULT now();
     -- An item someone adds by hand (addItem) answers no request of the app's.
     ALTER TABLE fake_stock ALTER COLUMN request_id DROP NOT NULL;
     CREATE TABLE IF NOT EXISTS fake_deferred_link (
       id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       item text NOT NULL,
       hash text NOT NULL
     );`,
  )
}

function mediaReply(response: ServerResponse, recording: typeof MEDIA_SERVED, bytes?: Buffer) {
  const headers = { ...recording.headers }
  delete headers['content-length']
  delete headers.server
  delete headers.via
  response
    .writeHead(recording.status, headers)
    .end(bytes ?? Buffer.from(recording.bytes_base64 ?? '', 'base64'))
}

/**
 * Commits each `link_deferred` link as InvenTree would have on arrival: a key no item holds is
 * put on the item (replacing its key, as `sequence_link_replaces_key.json` recorded); a key any
 * item holds is refused, as `barcode_link_taken.json`. Returns the links committed.
 */
export async function commitDeferredLinks(pool: Pool) {
  return transaction(pool, async (client) => {
    await lockBarcodes(client)
    const pending = await client.query('SELECT item, hash FROM fake_deferred_link ORDER BY id')
    await client.query('DELETE FROM fake_deferred_link')
    let committed = 0
    for (const link of pending.rows as { item: string; hash: string }[]) {
      if (!(await keyOwner(client, link.hash))) {
        // A link to an item deleted meanwhile changes nothing, as InvenTree refuses it.
        const stored = await client.query('UPDATE fake_stock SET barcode_hash = $2 WHERE pk = $1', [
          link.item,
          link.hash,
        ])
        committed += stored.rowCount ?? 0
      }
    }
    return committed
  })
}

/**
 * Drops each held-back `link_deferred` link, as a request lost on the way never reaches InvenTree
 * and changes nothing. Returns how many were dropped.
 */
export async function dropDeferredLinks(pool: Pool) {
  return (await pool.query('DELETE FROM fake_deferred_link')).rowCount ?? 0
}

/** Someone takes stock from an item, so its quantity no longer matches the create. */
export async function takeFromItem(pool: Pool, item: string) {
  await pool.query('UPDATE fake_stock SET quantity = (quantity::numeric + 1)::text WHERE pk = $1', [
    item,
  ])
}

/** Someone gives a Part a default location, where a create that names none then puts its item. */
export async function setDefaultLocation(pool: Pool, part: string, location: string) {
  await pool.query(
    `INSERT INTO fake_part_default (part, location) VALUES ($1, $2)
     ON CONFLICT (part) DO UPDATE SET location = EXCLUDED.location`,
    [part, location],
  )
}

/** Someone adds an item in InvenTree, now unless `created` says when. Returns its PK. */
export async function addItem(
  pool: Pool,
  /** A null `created` is an item with no creation date, as the field allows. */
  item: { part: string; location: string | null; quantity: string; created?: Date | null },
) {
  const stored = await pool.query<{ pk: string }>(
    `INSERT INTO fake_stock (part, location, quantity, barcode, created)
     VALUES ($1, $2, $3, '', CASE WHEN $5 THEN now() ELSE $4 END) RETURNING pk`,
    [item.part, item.location, item.quantity, item.created ?? null, item.created === undefined],
  )
  return stored.rows[0]!.pk
}

/**
 * Someone deletes an item, so reads of it answer 404 and its barcode is gone. InvenTree 1.5.0
 * deletes a record's attachments first (`InvenTreeAttachmentMixin.delete`, InvenTree/models.py).
 */
export async function deleteItem(pool: Pool, item: string) {
  await transaction(pool, async (client) => {
    await deleteAttachments(client, 'stockitem', item)
    await deleteItemNotes(client, [item])
    await client.query('DELETE FROM fake_stock WHERE pk = $1', [item])
  })
}

/**
 * Someone deletes a Part (deactivated first, as `Part.delete` requires, part/models.py), so reads
 * and updates of it answer 404. As 1.5.0's code does, its attachments go first (`deleteItem`) with
 * its parameters (`InvenTreeParameterMixin.delete`, InvenTree/models.py), and its stock items and
 * manufacturer and supplier Parts cascade (`on_delete=CASCADE`, stock/models.py and
 * company/models.py). A cascade skips `StockItem.delete`, so those items' attachments remain, as
 * rows on no record. So does an attachment or parameter whose create arrives after this, since
 * neither serializer's `save` looks its Part up (common/serializers.py). Both are read from the
 * source, not recorded. A Part already deleted can't be deleted again, so those rows stay.
 */
export async function deletePart(pool: Pool, part: string) {
  await transaction(pool, async (client) => {
    if (await partDeleted(client, part)) {
      return
    }
    await deleteAttachments(client, 'part', part)
    for (const table of ['fake_match_attachment', 'fake_match_parameter']) {
      await client.query(
        `DELETE FROM ${table} WHERE model_type IN ('part', 'part.part') AND model_id = $1`,
        [part],
      )
    }
    await client.query(
      `DELETE FROM fake_supported
       WHERE (family = 'parameter' AND body->>'model_id' = $1)
          OR (family IN ('manufacturer', 'supplier') AND body->>'part' = $1)`,
      [part],
    )
    const stock = await client.query<{ pk: string }>('SELECT pk FROM fake_stock WHERE part = $1', [
      part,
    ])
    const items = stock.rows.map((row) => row.pk)
    await deleteItemNotes(client, items)
    for (const table of [
      'fake_match_manufacturer_part',
      'fake_match_supplier_part',
      'fake_match_stock',
      'fake_stock',
    ]) {
      await client.query(`DELETE FROM ${table} WHERE part = $1`, [part])
    }
    await client.query('DELETE FROM fake_match_part WHERE pk = $1', [part])
    await client.query('INSERT INTO fake_deleted_part (pk) VALUES ($1) ON CONFLICT DO NOTHING', [
      part,
    ])
  })
}

async function deleteAttachments(
  client: { query: Pool['query'] },
  modelType: 'part' | 'stockitem' | 'manufacturerpart',
  modelId: string,
) {
  if ((await client.query("SELECT to_regclass('fake_part_attachment') AS t")).rows[0].t) {
    await client.query('DELETE FROM fake_part_attachment WHERE model_type = $1 AND part = $2', [
      modelType,
      modelId,
    ])
  }
}

/** A record a run can make other than a Part or stock item, which `deletePart` and `deleteItem` take. */
export type OwnRecordModel =
  'attachment' | 'parameter' | 'manufacturer' | 'supplier' | 'location' | 'company'

/**
 * Someone deletes one record in InvenTree, leaving the Part or stock item it is on. Read from the
 * source, not recorded: a manufacturer Part takes its supplier Parts
 * (`SupplierPart.manufacturer_part`, `on_delete=CASCADE`, company/models.py), and a location's items
 * and sub-locations move to its parent (`StockLocation.delete`, stock/models.py; `handle_tree_delete`,
 * InvenTree/models.py).
 */
export async function deleteOwnRecord(pool: Pool, model: OwnRecordModel, pk: string) {
  if (model === 'attachment') {
    await pool.query('DELETE FROM fake_part_attachment WHERE pk = $1', [pk])
    return
  }
  if (model === 'location' || model === 'company') {
    const deleted = await pool.query<{ parent: string | number | null }>(
      "DELETE FROM fake_record WHERE pk = $1 AND family = $2 RETURNING body->'parent' AS parent",
      [pk, model],
    )
    const parent = deleted.rows[0]?.parent ?? null
    if (model === 'location') {
      await pool.query(
        'INSERT INTO fake_deleted_location (pk) VALUES ($1) ON CONFLICT DO NOTHING',
        [pk],
      )
      await pool.query('UPDATE fake_stock SET location = $2 WHERE location = $1', [
        pk,
        parent === null ? null : String(parent),
      ])
      // `on_delete=SET_NULL` (Part.default_location, part/models.py:1198).
      await pool.query('DELETE FROM fake_part_default WHERE location = $1', [pk])
      // `/5` keeps a parent's PK as a number, and earlier behaviours as the text that was sent.
      await pool.query(
        `UPDATE fake_record SET body = jsonb_set(body, '{parent}', $2::jsonb)
         WHERE family = 'location' AND body->>'parent' = $1`,
        [pk, JSON.stringify(parent)],
      )
    }
    return
  }
  if (model === 'parameter') {
    await pool.query('DELETE FROM fake_match_parameter WHERE pk = $1', [pk])
  }
  await pool.query('DELETE FROM fake_supported WHERE pk = $1 AND family = $2', [pk, model])
  if (model === 'supplier') {
    await pool.query('DELETE FROM fake_match_supplier_part WHERE pk = $1', [pk])
  }
  if (model === 'manufacturer') {
    // Its own files go first (`InvenTreeAttachmentMixin.delete`), though a cascade leaves them.
    await deleteAttachments(pool, 'manufacturerpart', pk)
    await pool.query(
      "DELETE FROM fake_match_attachment WHERE model_type = 'manufacturerpart' AND model_id = $1",
      [pk],
    )
    await pool.query('DELETE FROM fake_match_manufacturer_part WHERE pk = $1', [pk])
    await pool.query(
      "DELETE FROM fake_supported WHERE family = 'supplier' AND body->>'manufacturer_part' = $1",
      [pk],
    )
  }
}

/** Someone edits an attachment's comment or a parameter's value, on a deleted record too. */
export async function changeOwnRecord(pool: Pool, model: 'attachment' | 'parameter', pk: string) {
  if (model === 'attachment') {
    await pool.query("UPDATE fake_part_attachment SET comment = 'edited' WHERE pk = $1", [pk])
    return
  }
  await pool.query("UPDATE fake_match_parameter SET data = 'edited' WHERE pk = $1", [pk])
  await pool.query(
    `UPDATE fake_supported SET body = body || '{"data":"edited"}'
     WHERE pk = $1 AND family = 'parameter'`,
    [pk],
  )
}

/** Whether InvenTree still holds a record, on a Part or stock item or on none. */
export async function ownRecordExists(pool: Pool, model: OwnRecordModel, pk: string) {
  const found =
    model === 'attachment'
      ? await pool.query('SELECT 1 FROM fake_part_attachment WHERE pk = $1', [pk])
      : await pool.query(
          `SELECT 1 FROM fake_match_parameter WHERE pk = $1 AND $2 = 'parameter'
           UNION ALL SELECT 1 FROM fake_supported WHERE pk = $1 AND family = $2
           UNION ALL SELECT 1 FROM fake_record WHERE pk = $1 AND family = $2`,
          [pk, model],
        )
  return (found.rowCount ?? 0) > 0
}

/** Another writer links its own barcode to an item, as a person scanning a label would. */
export async function keyItem(pool: Pool, item: string, data: string) {
  await pool.query('UPDATE fake_stock SET barcode_hash = $2 WHERE pk = $1', [
    item,
    barcodeHash(data),
  ])
}

/**
 * A stored item's own columns. InvenTree answers a creation time to the minute in its own zone
 * (InvenTree/settings.py:514 and 735), here UTC.
 */
const STOCK_COLUMNS = `pk, part, location, quantity, barcode_hash,
  to_char(created AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS creation_date`

interface StockRow {
  pk: string
  part: string
  location: string | null
  quantity: string
  barcode_hash: string
  creation_date: string | null
  /** `/5` only: the details a create or `PATCH` stored, in the reply's own fields. */
  details?: Json
  /** `/5` only: whether a `PATCH` changed the item. */
  edited?: boolean
}

/**
 * `stock_read.json` / `stock_read_tags.json`: a create stores no tags, so a read shows none until
 * a `/5` tags `PATCH`.
 */
export function stockRead(row: StockRow, tags: string[] | null): Json {
  return {
    ...answered(row, STOCK_READ),
    ...stockFields(row),
    ...(tags ? { tags } : {}),
  }
}

/**
 * A `PATCH`'s reply: a read's, with the `tests` a write's reply also holds, as a create's does
 * (`is_field_included`, InvenTree/serializers.py; not recorded). The run's items have none.
 */
export function stockPatched(row: StockRow, tags: string[]): Json {
  return { ...stockRead(row, tags), tests: STOCK_CREATE_ROW.tests }
}

/** The item with its stored `/5` details; `/4` stores none. */
export async function detailed(client: Client, row: StockRow, fifth: boolean): Promise<StockRow> {
  return fifth ? { ...row, ...(await storedStockDetails(client, row.pk)) } : row
}

/** What 1.7.8 no longer answers of an item (`stock_read.json`), which `/5`'s own have none of. */
function answered(row: StockRow, recordedItem: Json) {
  return row.details ? without(recordedItem, ['notes', 'tracking_items']) : recordedItem
}

function barcodeInstance(row: StockRow): Json {
  return { ...answered(row, BARCODE_INSTANCE), ...stockFields(row) }
}

/**
 * The fields a stored item sets in every stock reply. Whether an item whose status isn't 10 counts
 * as in stock is unrecorded, so its replies leave `in_stock` out.
 */
function stockFields(row: StockRow) {
  const status = row.details?.status ?? STOCK_READ.status
  return {
    ...row.details,
    ...(status === STOCK_READ.status ? {} : { in_stock: undefined }),
    pk: Number(row.pk),
    part: Number(row.part),
    quantity: Number(row.quantity),
    location: row.location === null ? null : Number(row.location),
    barcode_hash: row.barcode_hash,
    creation_date: row.creation_date,
  }
}

/** The numbers InvenTree holds as floats (`InvenTreeMoneySerializer` answers `float(val)`). */
const FLOAT_FIELDS = new Set(['quantity', 'purchase_price'])

/**
 * `barcode_link_taken.json`: the refusal spells every field of the owner as Python's `str()`
 * would, so `null` is "None", booleans are "True"/"False" and a quantity or price is a float ("7.0").
 */
function pythonText(value: unknown, key = ''): unknown {
  if (value === null) {
    return 'None'
  }
  if (typeof value === 'boolean') {
    return value ? 'True' : 'False'
  }
  if (typeof value === 'number') {
    return FLOAT_FIELDS.has(key) && Number.isInteger(value) ? value.toFixed(1) : String(value)
  }
  if (Array.isArray(value)) {
    return value.map((each) => pythonText(each))
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Json).map(([name, each]) => [name, pythonText(each, name)]),
    )
  }
  return value
}

export async function stockRow(client: Client, pk: string): Promise<StockRow | undefined> {
  const result = await client.query(`SELECT ${STOCK_COLUMNS} FROM fake_stock WHERE pk = $1`, [pk])
  return result.rows[0] as StockRow | undefined
}

/**
 * Faults for the `/4` steps:
 * - `drop_response`: the create is stored and its reply lost;
 * - `hold_response`: the create is stored and its reply waits until the fault is cleared;
 * - `stock_two_rows`: the create stores two items and lists both, as no `/4` create should;
 * - `scan_unreadable`: a scan answers 503;
 * - `scan_lost`: a scan's reply is lost;
 * - `key_taken`: before a scan or link of a free key, another item takes the key;
 * - `link_lost`: the link is stored and its reply lost;
 * - `link_deferred`: the link's reply is lost and it commits only when a test commits it;
 * - `attachment_drop`: the upload is stored and its reply lost;
 * - `attachment_wrong_bytes`: a download serves other bytes than were uploaded;
 * - `attachment_redirect`: a download answers a redirect to another host;
 * - `attachment_large_404`: a download answers 404 with a page over 64 KiB. Not recorded, and not
 *   InvenTree's or its media proxy's answer: it stands for another proxy's own error page;
 * - `part_image_wrong_content`: a Part image download serves other bytes, as the effects fake's;
 * - `read_unavailable`: a read answers 503;
 * - `stock_list_unavailable`: a Part's newest stock answers 503;
 * - `endpoint_not_found`: a stock item or Part read answers the unknown-route 404
 *   (`detailReadFault` answers the Part's, with the `part_read_*` faults);
 * - `malformed`: a stock create is stored and its reply names the item and nothing else.
 *
 * Under `/5` it answers the routes `/4` has recordings for, once the front door has admitted the
 * request, with more faults for one model's uploads, and `stock_tags_partial`, where a tags read
 * leaves out the last tag:
 * - `attachment_drop_<model_type>`: as `attachment_drop`;
 * - `attachment_refused_<model_type>`: a validation plugin refuses the upload before it is stored;
 * - `attachment_refused_kept_<model_type>`: it refuses the second save `Attachment.save` makes to
 *   record the file's size (common/models.py), which leaves the row and file of the first.
 */
export async function inventreeFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
  fifth = false,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'http://inventree-fake.invalid')
  const path = url.pathname
  const recordedRoute = routed(RECORDED_ROUTES, request.method, path)
  const fourthRoute = routed([...PICKER_ROUTES, ...OWNED_FAKE_ROUTES], request.method, path)
  if (!fifth && !recordedRoute && !fourthRoute) {
    unmodelled(response, 'route')
    return true
  }
  const token = /^Token (\S+)$/.exec(String(request.headers.authorization ?? ''))?.[1]
  if (path.startsWith('/media/') && (token === undefined || !USERS.has(token))) {
    mediaReply(response, MEDIA_REFUSED)
    return true
  }
  if (token === undefined) {
    unmodelled(response, 'no_token_header')
    return true
  }
  const user = USERS.get(token)
  if (!user) {
    // `sequence_invalid_token.json` records this on the root and identity reads. Every modelled
    // API route is a DRF view: `APIView.initial` runs `perform_authentication` before permissions
    // and the handler (rest_framework/views.py). InvenTree's first authenticator,
    // `ApiTokenAuthentication` (users/authentication.py, first in settings.py's
    // DEFAULT_AUTHENTICATION_CLASSES), inherits TokenAuthentication's "Invalid token." and its
    // `Token` authenticate header, which `handle_exception` needs to answer 401 rather than 403.
    if (path.startsWith('/api/')) {
      response.setHeader('www-authenticate', 'Token')
      reply(response, 401, INVALID_TOKEN)
    } else {
      unmodelled(response, 'unknown_token_outside_api')
    }
    return true
  }
  if (request.method === 'GET' && fault === 'read_unavailable' && ownedRead(path)) {
    reply(response, 503, {})
    return true
  }
  if (request.method === 'GET' && request.url === '/api/') {
    // `api_root.json`, trimmed to the version fields as recorded.
    reply(response, 200, fifth ? recordedIn178('api_root') : API_ROOT)
    return true
  }
  if (request.method === 'GET' && request.url === '/api/user/me/') {
    reply(response, 200, user.me) // `user_me_writer.json`, `user_me_reader.json`
    return true
  }
  if (request.method === 'GET' && request.url === '/api/user/me/roles/') {
    reply(response, 200, user.roles) // `user_me_roles_writer.json`, `user_me_roles_reader.json`
    return true
  }
  const scan = request.method === 'POST' && request.url === '/api/barcode/'
  if (!user.writer && request.method !== 'GET' && !scan) {
    // `barcode_scan_miss_reader.json` records the reader scanning; its other writes are not.
    unmodelled(response, 'reader_write')
    return true
  }
  if (request.method === 'GET' && !fifth) {
    const picked = await pickerRead(path, { client: pool, request, query: url.searchParams, fault })
    if (picked) {
      answer(response, picked)
      return true
    }
  }
  if (request.method === 'POST' && path === '/api/stock/') {
    await stockCreate(pool, response, url, bytes, fault, requestId, fifth)
    return true
  }
  if (
    request.method === 'GET' &&
    path === '/api/stock/' &&
    url.searchParams.get('ordering') === '-creation_date'
  ) {
    if (fault === 'stock_list_unavailable') {
      reply(response, 503, {})
      return true
    }
    await newestStock(pool, request, response, url.searchParams, fifth)
    return true
  }
  if (
    request.method === 'GET' &&
    fault === 'endpoint_not_found' &&
    /^\/api\/stock\/[1-9][0-9]*\/$/.test(path)
  ) {
    unknownRoute(request, response)
    return true
  }
  const part = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && part && (await partDeleted(pool, part[1]!))) {
    notFound(response, 'Part')
    return true
  }
  const stock = /^\/api\/stock\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && stock) {
    await stockReadRequest(pool, response, url, stock[1]!, fault, fifth)
    return true
  }
  if (scan) {
    await barcodeScan(pool, response, bytes, fault, requestId, fifth)
    return true
  }
  if (request.method === 'POST' && request.url === '/api/barcode/link/') {
    await barcodeLink(pool, response, bytes, fault, requestId, fifth)
    return true
  }
  if (request.method === 'POST' && request.url === '/api/barcode/unlink/') {
    await barcodeUnlink(pool, response, bytes)
    return true
  }
  if (request.method === 'POST' && request.url === '/api/stock/attachment/') {
    // 1.5.0 has no stock attachment route of its own.
    unknownRoute(request, response)
    return true
  }
  if (request.method === 'POST' && request.url === '/api/attachment/') {
    await attachmentUpload(pool, request, response, bytes, fault, requestId, fifth)
    return true
  }
  const attachment = /^\/api\/attachment\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && attachment && url.search === '') {
    await attachmentRead(pool, response, attachment[1]!, fifth)
    return true
  }
  const file = (fifth ? FIFTH_ATTACHMENT_FILE : ATTACHMENT_FILE).exec(path)
  if (request.method === 'GET' && file) {
    await attachmentFile(pool, response, fault, file[1]!, file[2]!, file[3]!)
    return true
  }
  if (request.method === 'GET' && (fifth ? FIFTH_IMAGE_FILE : PART_IMAGE_FILE).test(path)) {
    await partImageFile(pool, response, fault, path)
    return true
  }
  if (request.method === 'POST' && path === '/api/parameter/') {
    // `parameter_create.json` sent `model_type` "part"; nothing else is recorded. The effects
    // fake stores the create and replies with the dotted label the server reads back, for a
    // deleted Part too: `ParameterSerializer.save` (common/serializers.py) looks up no Part.
    if (objectBody(bytes)?.model_type !== 'part') {
      unmodelled(response, 'parameter_model_type')
      return true
    }
  }
  if (recordedRoute) {
    unmodelled(response, 'recorded_route_request')
    return true
  }
  return false
}

/** What a detail read can answer that says nothing about whether its record exists. */
const UNPROVING_READS: Record<
  string,
  (request: IncomingMessage, response: ServerResponse) => void
> = {
  /** `sequence_invalid_token.json`: the 401 for an unknown token. */
  unauthorized: (_request, response) => reply(response, 401, INVALID_TOKEN),
  /** DRF's 403 (`PermissionDenied`, rest_framework/exceptions.py; not recorded). */
  forbidden: (_request, response) =>
    reply(response, 403, { detail: 'You do not have permission to perform this action.' }),
  unavailable: (_request, response) => reply(response, 503, {}),
  /** The connection drops, as a timed-out read ends for the executor. */
  lost: (_request, response) => void response.destroy(),
  /** `sequence_deleted_attachment_file.json`: the media proxy's own empty 404. */
  proxy_missing: (_request, response) => mediaReply(response, MEDIA_MISSING),
  /** A 404 naming a model the read doesn't ask for. */
  other_model: (request, response) =>
    notFound(response, request.url?.startsWith('/api/stock/') ? 'Part' : 'StockItem'),
  /** `legacy_stock_attachment_route.json`: the unknown-route 404. */
  unknown_route: unknownRoute,
}

const DETAIL_READ =
  /^\/api\/(part|attachment|parameter|company\/part\/manufacturer|company\/part|company|stock\/location|stock|order\/po-line|order\/po)\/[1-9][0-9]*\/$/

/**
 * Faults, in either behaviour, that replace a detail read's answer with one of `UNPROVING_READS`:
 * `part_read_<answer>` a Part's, `own_read_<answer>` any other record's a run can make.
 * `endpoint_not_found` also answers a Part read with the unknown-route 404.
 */
export function detailReadFault(request: IncomingMessage, response: ServerResponse, fault: string) {
  const path = new URL(request.url ?? '/', 'http://inventree-fake.invalid').pathname
  const model = DETAIL_READ.exec(path)?.[1]
  if (request.method !== 'GET' || !model) {
    return false
  }
  const prefix = model === 'part' ? 'part_read_' : 'own_read_'
  const unknown = model === 'part' && fault === 'endpoint_not_found'
  const name = unknown ? 'unknown_route' : fault.startsWith(prefix) && fault.slice(prefix.length)
  const answer = name ? UNPROVING_READS[name] : undefined
  answer?.(request, response)
  return answer !== undefined
}

/** A server that doesn't know the route answers as `legacy_stock_attachment_route.json`. */
function unknownRoute(request: IncomingMessage, response: ServerResponse) {
  reply(response, 404, { ...LEGACY_ROUTE, url: `http://${request.headers.host}${request.url}` })
}

/** The GETs this behaviour answers itself; others keep the effects and Match fakes' answers. */
function ownedRead(path: string) {
  return (
    ['/api/', '/api/user/me/', '/api/user/me/roles/'].includes(path) ||
    /^\/api\/(stock|attachment)\/[1-9][0-9]*\/$/.test(path) ||
    path.startsWith('/media/')
  )
}

/**
 * `stock_create_*.json`: 201 with a one-element list, the quantity as a number, `barcode_hash`
 * empty however a `barcode` was sent, and `tags` echoed but not stored
 * (`sequence_stock_tag_writes.json`), with or without `?tags=true`. A deleted Part is refused with
 * 400 (`StockList.create`, stock/api.py; not recorded). One sent with no location goes to its Part's
 * own default, if it has one (stock/api.py:1150; not recorded). `/5` also stores the item's details
 * (`stockDetails`); a refused detail stores nothing.
 */
async function stockCreate(
  pool: Pool,
  response: ServerResponse,
  url: URL,
  bytes: Buffer,
  fault: string,
  requestId: string,
  fifth: boolean,
) {
  const body = objectBody(bytes)
  // 1.7 takes a `notes` it has no field for, and drops it.
  const detailFields = new Set(fifth ? [...STOCK_DETAIL_FIELDS, ...ORDER_LINK_FIELDS, 'notes'] : [])
  const fieldsModelled =
    body !== null &&
    Object.keys(body).every((key) => STOCK_CREATE_FIELDS.has(key) || detailFields.has(key))
  const queryModelled = url.search === '' || url.search === '?tags=true'
  if (!body || !fieldsModelled || !queryModelled) {
    unmodelled(response, 'stock_create_fields')
    return
  }
  const part = relatedPk(body.part)
  const locationSent = body.location !== undefined && body.location !== null
  const location = locationSent ? relatedPk(body.location) : null
  // The recordings sent quantities as decimal text.
  const quantity =
    typeof body.quantity === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(body.quantity)
      ? body.quantity
      : null
  const tags = body.tags === undefined ? [] : body.tags
  const tagsValid = Array.isArray(tags) && tags.every((tag) => typeof tag === 'string')
  if (!part || !quantity || (locationSent && !location) || !tagsValid) {
    unmodelled(response, 'stock_create_values')
    return
  }
  const details = fifth ? stockDetails(body) : { stored: {} }
  if ('unmodelled' in details) {
    unmodelled(response, details.unmodelled)
    return
  }
  if (fifth && (!sentTags(tags) || !storableQuantity(quantity))) {
    unmodelled(response, 'stock_create_values')
    return
  }
  const outcome = await transaction(pool, async (client): Promise<Answer> => {
    const partGone = await (fifth ? partMissing : partDeleted)(client, part)
    if (partGone && 'refused' in details) {
      return unmodelledAnswer('stock_part_and_details_refused')
    }
    if (partGone) {
      return { status: 400, body: { part: 'Valid part must be supplied' } }
    }
    const links = fifth ? await stockLinks(client, body, part) : { stored: {} }
    if ('unmodelled' in links) {
      return unmodelledAnswer(links.unmodelled)
    }
    if ('refused' in details && 'refused' in links) {
      return unmodelledAnswer('stock_order_and_details_refused')
    }
    if ('refused' in details) {
      return { status: 400, body: details.refused }
    }
    if ('refused' in links) {
      return { status: 400, body: links.refused }
    }
    // `StockItemSerializer.location` is a related field, so DRF finds no such row
    // (rest_framework/relations.py; not recorded).
    if (location !== null && (await locationDeleted(client, location))) {
      return { status: 400, body: { location: [missingPk(location)] } }
    }
    if (fifth && location !== null && !(await locationKnown(client, location))) {
      return unmodelledAnswer('stock_location_missing')
    }
    const placed = location ?? (await defaultLocation(client, part))
    const rows: Json[] = []
    for (let count = fault === 'stock_two_rows' ? 2 : 1; count > 0; count -= 1) {
      const created = await insertStock(client, requestId, part, placed, quantity)
      if (fifth) {
        await storeStockDetails(client, created.pk, { ...details.stored, ...links.stored }, false)
      }
      const row = await detailed(client, created, fifth)
      rows.push({ ...answered(row, STOCK_CREATE_ROW), ...stockFields(row), tags })
    }
    return { status: 201, body: rows }
  })
  if (fault === 'hold_response') {
    await released(pool, response)
  }
  if (fault === 'drop_response' && outcome.status === 201) {
    response.destroy()
    return
  }
  if (fault === 'malformed' && outcome.status === 201) {
    const [row] = outcome.body as Json[]
    reply(response, 201, [{ pk: row!.pk }])
    return
  }
  answer(response, outcome)
}

/** Waits until the test clears `hold_response`, or the client has gone. */
async function released(pool: Pool, response: ServerResponse) {
  const held = async () =>
    (await pool.query('SELECT fault FROM fake_control WHERE id=1')).rows[0].fault ===
    'hold_response'
  while (!response.destroyed && (await held())) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function defaultLocation(client: Client, part: string) {
  const found = await client.query<{ location: string }>(
    'SELECT location FROM fake_part_default WHERE part = $1',
    [part],
  )
  return found.rows[0]?.location ?? null
}

/** `StockItem.quantity` (stock/models.py): 15 digits, five of them decimal. Zero is unrecorded. */
function storableQuantity(quantity: string) {
  return /^[0-9]{1,10}(\.[0-9]{1,5})?$/.test(quantity) && Number(quantity) > 0
}

/** A created item: no barcode field is stored, and its key hash starts empty. */
export async function insertStock(
  client: Client,
  /** Null for an item someone added in InvenTree. */
  requestId: string | null,
  part: string,
  location: string | null,
  quantity: string,
) {
  const stored = await client.query(
    `INSERT INTO fake_stock (request_id, part, location, quantity, barcode)
     VALUES ($1, $2, $3, $4, '')
     RETURNING ${STOCK_COLUMNS}`,
    [requestId, part, location, quantity],
  )
  return stored.rows[0] as StockRow
}

async function stockReadRequest(
  pool: Pool,
  response: ServerResponse,
  url: URL,
  pk: string,
  fault: string,
  fifth: boolean,
) {
  if (url.search !== '' && url.search !== '?tags=true') {
    unmodelled(response, 'stock_read_query')
    return
  }
  const row = await stockRow(pool, pk)
  if (!row && fifth && (await seeded(pool, 'fake_match_stock', pk))) {
    unmodelled(response, 'stock_seeded_detail')
    return
  }
  if (!row) {
    notFound(response, 'StockItem')
    return
  }
  const stored = fifth ? await stockTags(pool, pk) : []
  const tags = fault === 'stock_tags_partial' ? stored.slice(0, -1) : stored
  const item = await detailed(pool, row, fifth)
  reply(response, 200, stockRead(item, url.search === '?tags=true' ? tags : null))
}

/**
 * One Part's own items, newest first, each a whole item (`stock_list_for_part.json`). `StockList`
 * orders by `creation_date` when asked (stock/api.py:1344), then by PK the same way
 * (`InvenTreeOrderingFilter`, InvenTree/filters.py), and PostgreSQL puts an item with no date first.
 * `created_after` is a day's midnight in the server's zone (`InvenTreeDateFilter`), here UTC, and
 * leaves out items with no date. A Part that isn't there is refused (stock/api.py:644). None of this
 * is recorded. A seeded item has no creation time to order by.
 */
async function newestStock(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  query: URLSearchParams,
  fifth: boolean,
) {
  const part = relatedPk(query.get('part') ?? '')
  const after = query.get('created_after')
  if (!part || query.get('include_variants') !== 'false') {
    unmodelled(response, 'stock_newest_query')
    return
  }
  if (await (fifth ? partMissing : partDeleted)(pool, part)) {
    reply(response, 400, { part: [INVALID_CHOICE] })
    return
  }
  const items = await pool.query<StockRow>(
    `SELECT ${STOCK_COLUMNS} FROM fake_stock
     WHERE part = $1 AND ($2::date IS NULL OR created > $2::date::timestamp AT TIME ZONE 'UTC')
     ORDER BY created DESC, pk DESC`,
    [part, after],
  )
  const [limit, offset] = [Number(query.get('limit')), Number(query.get('offset') ?? '0')]
  const results: Json[] = []
  for (const row of items.rows.slice(offset, offset + limit)) {
    results.push(stockRead(await detailed(pool, row, fifth), null))
  }
  const count = items.rows.length
  reply(response, 200, { count, ...pageLinks(request, count, limit, offset), results })
}

/** Whether a test seeded this record for Match's lists, which hold too little for its detail. */
async function seeded(
  client: Client,
  table: 'fake_match_stock' | 'fake_match_attachment',
  pk: string,
) {
  return Boolean((await client.query(`SELECT 1 FROM ${table} WHERE pk = $1`, [pk])).rowCount)
}

/** Scan and link bodies name only the run's own key: never InvenTree's JSON barcode. */
function barcodeData(body: Json | null) {
  const data = body?.barcode
  return typeof data === 'string' && data.length > 0 && !data.startsWith('{') ? data : null
}

/** Serialises barcode writes, so one key never names two items. */
export async function lockBarcodes(client: { query: Pool['query'] }) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('inventree-fake-barcode', 0))")
}

export async function keyOwner(client: { query: Pool['query'] }, hash: string) {
  const result = await client.query(
    `SELECT ${STOCK_COLUMNS} FROM fake_stock WHERE barcode_hash = $1`,
    [hash],
  )
  return result.rows[0] as StockRow | undefined
}

/** The `key_taken` fault: another writer keys a new item of its own with a free key. */
async function takeKey(client: { query: Pool['query'] }, hash: string, requestId: string) {
  const result = await client.query(
    `INSERT INTO fake_stock (request_id, part, location, quantity, barcode, barcode_hash)
     VALUES ($1, $2, NULL, '1', '', $3)
     RETURNING ${STOCK_COLUMNS}`,
    [requestId, FOREIGN_ITEM_PART, hash],
  )
  return result.rows[0] as StockRow
}

/**
 * `barcode_scan_miss.json`: 400 with `plugin` "None"; `barcode_scan_hit.json`: 200 from
 * `InvenTreeBarcode` naming the item. History is off on 1.5.0 (`sequence_barcode_history.json`),
 * so a scan stores nothing.
 */
async function barcodeScan(
  pool: Pool,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
  fifth: boolean,
) {
  const body = objectBody(bytes)
  const data = barcodeData(body)
  if (!body || !data || Object.keys(body).length !== 1) {
    unmodelled(response, 'scan_body')
    return
  }
  if (fault === 'scan_unreadable') {
    reply(response, 503, {})
    return
  }
  if (fault === 'scan_lost') {
    response.destroy()
    return
  }
  const hash = barcodeHash(data)
  const owner = await transaction(pool, async (client) => {
    await lockBarcodes(client)
    const found = await keyOwner(client, hash)
    if (found || fault !== 'key_taken') {
      return found
    }
    return takeKey(client, hash, requestId)
  })
  if (!owner) {
    reply(response, 400, { ...SCAN_MISS, barcode_data: data, barcode_hash: hash })
    return
  }
  const item = SCAN_HIT.stockitem as Json
  reply(response, 200, {
    ...SCAN_HIT,
    stockitem: {
      ...item,
      pk: Number(owner.pk),
      api_url: `/api/stock/${owner.pk}/`,
      instance: barcodeInstance(await detailed(pool, owner, fifth)),
      web_url: `/web/stock/item/${owner.pk}`,
    },
    barcode_data: data,
    barcode_hash: hash,
  })
}

/**
 * `barcode_link_free.json`: 200 (the schema says 201). `sequence_link_replaces_key.json`: a link
 * to a keyed item replaces its key. `barcode_link_taken.json` and
 * `barcode_link_same_item_again.json`: a key any item holds, this one included, is refused with
 * 400 naming the owner. A deleted item is refused by `BarcodeAssignMixin`'s related field
 * (plugin/base/barcodes/serializers.py), read from the source, not recorded.
 */
async function barcodeLink(
  pool: Pool,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
  fifth: boolean,
) {
  const body = objectBody(bytes)
  const data = barcodeData(body)
  const itemPk = typeof body?.stockitem === 'number' ? relatedPk(body.stockitem) : null
  if (!body || !data || !itemPk || Object.keys(body).length !== 2) {
    unmodelled(response, 'link_body')
    return
  }
  const hash = barcodeHash(data)
  const outcome = await transaction(pool, async (client) => {
    await lockBarcodes(client)
    const item = await client.query('SELECT pk FROM fake_stock WHERE pk = $1', [itemPk])
    if (!item.rowCount) {
      return { kind: 'missing' as const }
    }
    let owner = await keyOwner(client, hash)
    if (!owner && fault === 'key_taken') {
      owner = await takeKey(client, hash, requestId)
    }
    if (owner) {
      return { kind: 'taken' as const, owner }
    }
    if (fault === 'link_deferred') {
      await client.query('INSERT INTO fake_deferred_link (item, hash) VALUES ($1, $2)', [
        itemPk,
        hash,
      ])
      return { kind: 'deferred' as const }
    }
    await client.query('UPDATE fake_stock SET barcode_hash = $2 WHERE pk = $1', [itemPk, hash])
    return { kind: 'linked' as const }
  })
  if (outcome.kind === 'deferred') {
    response.destroy()
    return
  }
  if (outcome.kind === 'missing') {
    reply(response, 400, { stockitem: [missingPk(itemPk)] })
    return
  }
  if (outcome.kind === 'taken') {
    const owner = await detailed(pool, outcome.owner, fifth)
    reply(response, 400, {
      ...LINK_TAKEN,
      stockitem: {
        ...(LINK_TAKEN.stockitem as Json),
        pk: owner.pk,
        api_url: `/api/stock/${owner.pk}/`,
        instance: pythonText(barcodeInstance(owner)),
        web_url: `/web/stock/item/${owner.pk}`,
      },
      barcode_data: data,
    })
    return
  }
  if (fault === 'link_lost') {
    response.destroy()
    return
  }
  reply(response, 200, {
    ...LINK_FREE,
    stockitem: { pk: Number(itemPk) },
    barcode_data: data,
    barcode_hash: hash,
  })
}

/** `barcode_unlink.json`: 200 on a keyed item. An unkeyed or missing item is not recorded. */
async function barcodeUnlink(pool: Pool, response: ServerResponse, bytes: Buffer) {
  const body = objectBody(bytes)
  const itemPk = typeof body?.stockitem === 'number' ? relatedPk(body.stockitem) : null
  if (!body || !itemPk || Object.keys(body).length !== 1) {
    unmodelled(response, 'unlink_body')
    return
  }
  const cleared = await pool.query(
    `UPDATE fake_stock SET barcode_hash = '' WHERE pk = $1 AND barcode_hash <> ''`,
    [itemPk],
  )
  if (!cleared.rowCount) {
    unmodelled(response, 'unlink_unkeyed_item')
    return
  }
  reply(response, 200, UNLINK)
}

interface AttachmentRow {
  pk: string
  part: string
  model_type: string
  filename: string
  comment: string
  media_type: string
  bytes: Buffer
}

/**
 * `stock_attachment_read.json`. `is_image`, `thumbnail`, `link` and the uploader keep their
 * recorded values: the fake does not model InvenTree's image detection.
 */
function attachmentMetadata(row: AttachmentRow): Json {
  return {
    ...ATTACHMENT_READ,
    pk: Number(row.pk),
    attachment: `/media/attachments/${row.model_type}/${row.part}/${row.filename}`,
    filename: row.filename,
    comment: row.comment,
    // Unrecorded beyond its format: the server's upload day. The fake uses today's UTC date.
    upload_date: new Date().toISOString().slice(0, 10),
    file_size: row.bytes.length,
    model_type: row.model_type,
    model_id: Number(row.part),
  }
}

/**
 * `stock_attachment_upload.json`: 201 for `stockitem`. `dotted_model_type_attachment.json`: a
 * dotted name is refused with DRF's choice message. `attachment_over_upload_limit.json`: a file
 * over 10 MiB is refused. A request with both faults is not recorded. An upload naming a deleted
 * Part is stored: neither `AttachmentSerializer.save` (common/serializers.py) nor
 * `Attachment.save` (common/models.py) looks the record up.
 */
async function attachmentUpload(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
  fifth: boolean,
) {
  const contentType = String(request.headers['content-type'])
  // The `/5` front door admits only an upload `fifthUpload` reads.
  const value = fifth
    ? fifthUpload(bytes, contentType)!
    : parseAttachmentMultipart(bytes, contentType)
  const dotted = value.modelType.includes('.')
  const oversized = value.bytes.length > MAX_UPLOAD_BYTES
  if (dotted && oversized) {
    unmodelled(response, 'attachment_dotted_and_oversized')
    return
  }
  if (dotted) {
    reply(response, 400, {
      ...DOTTED_MODEL_TYPE,
      model_type: [`"${value.modelType}" is not a valid choice.`],
    })
    return
  }
  const outcome = await transaction(pool, async (client): Promise<Answer> => {
    const refusal = fifth ? await fifthUploadRefusal(client, value) : null
    if (refusal?.status === 400 && oversized) {
      return unmodelledAnswer('attachment_model_and_oversized')
    }
    if (refusal) {
      return refusal
    }
    if (!fifth && !ATTACHMENT_MODELS.has(value.modelType)) {
      return unmodelledAnswer('attachment_model_type')
    }
    if (oversized) {
      return { status: 400, body: OVER_UPLOAD_LIMIT }
    }
    if (value.modelType === 'stockitem' && !(await stockRow(client, value.modelId))) {
      return unmodelledAnswer('attachment_item_missing')
    }
    if (fifth && fault === `attachment_refused_${value.modelType}`) {
      return { status: 400, body: RECORD_REFUSED }
    }
    const filename = fifth ? await storedFilename(client, value) : value.filename
    const stored = await insertAttachment(client, { ...value, filename }, requestId)
    const created = attachmentMetadata(stored)
    if (fifth && fault === `attachment_refused_kept_${value.modelType}`) {
      return { status: 400, body: RECORD_REFUSED }
    }
    const body = { ...ATTACHMENT_UPLOAD, ...created, tags: ATTACHMENT_UPLOAD.tags }
    return { status: 201, body }
  })
  const drops = ['attachment_drop', ...(fifth ? [`attachment_drop_${value.modelType}`] : [])]
  if (outcome.status === 201 && drops.includes(fault)) {
    response.destroy()
    return
  }
  answer(response, outcome)
}

async function insertAttachment(
  client: Client,
  value: ReturnType<typeof parseAttachmentMultipart>,
  requestId: string,
) {
  const stored = await client.query(
    `INSERT INTO fake_part_attachment
       (request_id, part, filename, comment, media_type, bytes, model_type)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      requestId,
      value.modelId,
      value.filename,
      value.comment,
      value.mediaType,
      value.bytes,
      value.modelType,
    ],
  )
  return stored.rows[0] as AttachmentRow
}

async function attachmentRead(pool: Pool, response: ServerResponse, pk: string, fifth: boolean) {
  const row = (await pool.query('SELECT * FROM fake_part_attachment WHERE pk = $1', [pk])).rows[0]
  if (!row && fifth && (await seeded(pool, 'fake_match_attachment', pk))) {
    unmodelled(response, 'attachment_seeded_detail')
    return
  }
  if (!row) {
    notFound(response, 'Attachment')
    return
  }
  reply(response, 200, attachmentMetadata(row as AttachmentRow))
}

/**
 * The file at an upload's recorded `attachment` path, as the media proxy serves it. The fake's
 * stored media type stands for Caddy's type by extension; the app names files by their type.
 */
async function attachmentFile(
  pool: Pool,
  response: ServerResponse,
  fault: string,
  modelType: string,
  modelId: string,
  filename: string,
) {
  const result = await pool.query(
    'SELECT * FROM fake_part_attachment WHERE model_type = $1 AND part = $2 AND filename = $3',
    [modelType, modelId, filename],
  )
  const row = result.rows[0] as AttachmentRow | undefined
  if (!row) {
    mediaReply(response, MEDIA_MISSING)
    return
  }
  if (fault === 'attachment_redirect') {
    response.writeHead(302, { location: 'http://media.invalid/' }).end()
    return
  }
  if (fault === 'attachment_large_404') {
    response.writeHead(404, { 'content-type': 'text/html' }).end('x'.repeat(70_000))
    return
  }
  const bytes =
    fault === 'attachment_wrong_bytes' ? Buffer.concat([row.bytes, Buffer.from('x')]) : row.bytes
  mediaReply(
    response,
    { ...MEDIA_SERVED, headers: { ...MEDIA_SERVED.headers, 'content-type': row.media_type } },
    bytes,
  )
}

/** A Part image the effects fake stored, as the media proxy serves it. */
async function partImageFile(pool: Pool, response: ServerResponse, fault: string, path: string) {
  const row = (await pool.query('SELECT bytes FROM fake_part_image WHERE path = $1', [path]))
    .rows[0] as { bytes: Buffer } | undefined
  if (!row) {
    // Extrapolated, not recorded: `sequence_deleted_attachment_file` records a missing attachment
    // file, and Part images are served by the same Caddy `file_server` block under `/media/`.
    mediaReply(response, MEDIA_MISSING)
    return
  }
  const type = path.endsWith('.jpg') ? 'image/jpeg' : 'image/png'
  mediaReply(
    response,
    { ...MEDIA_SERVED, headers: { ...MEDIA_SERVED.headers, 'content-type': type } },
    fault === 'part_image_wrong_content' ? Buffer.from('another image') : row.bytes,
  )
}
