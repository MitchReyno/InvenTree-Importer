import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import {
  catalogueDetail,
  categoryList,
  companiesKnown,
  companyList,
  createCategory,
  createCompany,
  createLink,
  createTemplate,
  templateList,
} from './inventree-1.5.0-catalogue-fake.ts'
import {
  detailed,
  detailReadFault,
  inventreeFakeRequest,
  stockPatched,
  stockRow,
} from './inventree-1.5.0-fake.ts'
import {
  admit,
  day,
  filtered,
  id,
  is,
  model,
  paged,
  PK,
  text,
  type FrontDoorRow,
  type QueryRule,
} from './inventree-1.5.0-front-door.ts'
import {
  createParameter,
  PARAMETER_FILTER,
  parameterDetail,
  partsByValue,
  patchParameter,
  selectionEntries,
  templateValues,
} from './inventree-1.5.0-parameters.ts'
import {
  LOCATIONS,
  locationDetail,
  CATEGORIES,
  locationList,
  SUPPLIERS,
  supplierList,
} from './inventree-1.5.0-pickers.ts'
import {
  choiceRefusal,
  companyPartDetail,
  createCompanyPart,
  createLocation,
  createPart,
  FIFTH_TABLES,
  partDetail,
  patchPartImage,
} from './inventree-1.5.0-records.ts'
import {
  answer,
  notFoundAnswer,
  pageLinks,
  RECORD_REFUSED,
  unmodelled,
  unmodelledAnswer,
  type Answer,
  type Json,
  type Turn,
} from './inventree-1.5.0-shared.ts'
import {
  patchedStockDetails,
  patchStockTags,
  sentTags,
  stockTags,
  storeStockDetails,
  tagList,
} from './inventree-1.5.0-stock-details.ts'
import { createNote, noteDetail } from './inventree-1.7.8-notes.ts'
import {
  createOrder,
  createOrderLine,
  lineDetail,
  lineList,
  orderAction,
  orderDetail,
  orderList,
  settingDetail,
} from './inventree-1.7.8-orders.ts'
import { receiveOrder } from './inventree-1.7.8-receive.ts'
import { FIFTH_ATTACHMENT_FILE, FIFTH_IMAGE_FILE } from './inventree-1.5.0-uploads.ts'
import { matchList } from './inventory-match-lists.ts'

// The `/5` behaviour, which answers as InvenTree 1.7.8: every request it takes, one at a time.

/**
 * A Match list, over the seeds and the run's own records. A row whose Part isn't held gets 501,
 * since InvenTree would describe it. Faults, as `/4`'s: `list_wrong_model`, `list_count_ahead` and
 * `list_duplicate_first`.
 */
async function recordList({ client, request, query, fault }: Turn): Promise<Answer> {
  const path = new URL(request.url!, 'http://inventree-fake.invalid').pathname
  const listed = await matchList(client, path, query, fault, FIFTH_TABLES)
  const page = listed as { count: number; results: Json[] }
  if (page.results.some((row) => row.part_detail === null)) {
    return unmodelledAnswer('part_detail_unseeded')
  }
  const offset = Number(query.get('offset') ?? '0')
  const links = pageLinks(request, page.count, Number(query.get('limit')), offset)
  return { status: 200, body: { ...page, ...links } }
}

/**
 * The Part list, or the connection probe's one Part, which is the one `/4`'s behaviour answers
 * with.
 */
async function partList(turn: Turn): Promise<Answer> {
  if ([...turn.query.keys()].some((name) => PARAMETER_FILTER.test(name))) {
    return partsByValue(turn)
  }
  if (turn.query.has('ordering')) {
    return recordList(turn)
  }
  const results = [{ pk: 29, name: 'Existing Part 29' }]
  return { status: 200, body: { count: 1, next: null, previous: null, results } }
}

/** The supplier picker's list, or the companies of one name. */
async function companies(turn: Turn): Promise<Answer> {
  return turn.query.has('is_supplier')
    ? supplierList(turn, await companiesKnown(turn.client))
    : companyList(turn)
}

/**
 * A stock `PATCH`: the tags alone, with or without `?tags=true` (`sequence_stock_tag_writes.json`,
 * `sequence_stock_tags_replace.json`), or every detail at once
 * (`sequence_stock_patch_details.json`). A tags reply lists them in the order sent. A details
 * reply holds the stored tags too: the recording was trimmed to the details, and the field is in
 * every write's reply (`is_field_included`, InvenTree/serializers.py). Under `stock_tags_deferred`
 * the update waits for a test to commit it; `reject_stock_tags` refuses it.
 */
async function patchStock({ client, pk, query, body, fault }: Turn): Promise<Answer> {
  const row = await stockRow(client, pk)
  if (!row) {
    return notFoundAnswer('StockItem')
  }
  if (Object.keys(body).join() === 'tags') {
    if (fault === 'reject_stock_tags') {
      return { status: 400, body: RECORD_REFUSED }
    }
    const sent = sentTags(body.tags)
    const deferred = fault === 'stock_tags_deferred'
    const tags = sent && (await patchStockTags(client, pk, sent, deferred))
    if (!tags) {
      return unmodelledAnswer('stock_patch_tags')
    }
    const reply = stockPatched(await detailed(client, row, true), tags)
    return { status: 200, body: reply, stored: 'stock_tags' }
  }
  const details = query.has('tags') ? null : patchedStockDetails(body)
  if (!details) {
    return unmodelledAnswer('stock_patch_details')
  }
  await storeStockDetails(client, pk, details, true)
  const tags = await stockTags(client, pk)
  return { status: 200, body: stockPatched(await detailed(client, row, true), tags) }
}

/** `?tags=true` alone, or no query. */
const TAGS: QueryRule[] = [{ may: { tags: is('true') } }]

type Handler = FrontDoorRow['answer']

/** A list's `GET`, which always has a query. A filter that names no such record is refused. */
function lists(path: string, query: QueryRule[], from: string, list: Handler = recordList) {
  const answer: Handler = async (turn) => (await choiceRefusal(turn)) ?? list(turn)
  return { method: 'GET', path: new RegExp(`^/api/${path}/$`), query, from, answer } as const
}

/** A record's `GET`. */
function reads(path: string, from: string, answer?: Handler, query?: QueryRule[]) {
  return { method: 'GET', path: new RegExp(`^/api/${path}/${PK}/$`), from, answer, query } as const
}

/** A `POST` to a list's path, as JSON unless `media` says otherwise. */
function creates(path: string, from: string, answer?: Handler, more: Partial<FrontDoorRow> = {}) {
  const row = { method: 'POST', path: new RegExp(`^/api/${path}/$`), media: 'json' } as const
  return { ...row, from, answer, ...more }
}

/** A `PATCH` to a record's path, as JSON unless `media` says otherwise. */
function updates(path: string, from: string, answer: Handler, more: Partial<FrontDoorRow> = {}) {
  const row = { method: 'PATCH', path: new RegExp(`^/api/${path}/${PK}/$`), media: 'json' } as const
  return { ...row, from, answer, ...more }
}

/** A `POST` that acts on one order. */
function acts(action: string, from: string, answer: Handler) {
  const path = new RegExp(`^/api/order/po/${PK}/${action}/$`)
  return { method: 'POST', path, media: 'json', from, answer } as const
}

const TRANSPORT = 'src/inventory/transport.ts'
const ORDERS = 'src/inventory/order-requests.ts'
const EFFECTS = 'src/execution/effects/effects-body.service.ts'
const WIRE = 'src/execution/company-wire.ts'

const NAMED = { name: text, search: text, ordering: is('name') }
const MAKER_LIST = { manufacturer_detail: is('true'), part_detail: is('true'), ordering: is('MPN') }
const SUPPLIER_LIST = { supplier_detail: is('true'), part_detail: is('true'), ordering: is('SKU') }
const STOCK_LIST = { include_variants: is('false'), part_detail: is('true'), ordering: is('part') }
const NEWEST_STOCK = { part: id, include_variants: is('false'), ordering: is('-creation_date') }
const NEWEST_LAST = { ordering: is('upload_date') }
/** A record's files, newest first: `AttachmentList` orders and filters by these (common/api.py:754-807). */
const newestFiles = [
  'part',
  'manufacturerpart',
  'supplierpart',
  'stockitem',
  'company',
  'purchaseorder',
].map((name) => paged({ model_type: is(name), model_id: model, ordering: is('-upload_date') }))

/**
 * Every request the `/5` behaviour answers. A request that no row describes in full gets 501
 * before anything is read or stored. Each row cites the app's code, the recording or the design
 * decision (D3 to D5) it was read from. A row without a handler is answered as `/4`'s behaviour
 * answers it.
 */
export const FRONT_DOOR: FrontDoorRow[] = [
  { method: 'GET', path: /^\/api\/$/, from: 'api_root.json' },
  { method: 'GET', path: /^\/api\/user\/me\/(roles\/)?$/, from: 'user_me_*.json' },

  lists(
    'part',
    [
      { must: { limit: is('1') } },
      paged({ ordering: is('name'), search: text }),
      { ...paged({ ordering: is('name') }), keyed: { name: PARAMETER_FILTER, value: text } },
    ],
    TRANSPORT,
    partList,
  ),
  reads('part', 'sequence_part_tag_writes.json', partDetail, TAGS),
  creates('part', `sequence_part_tag_writes.json, ${EFFECTS}`, createPart, { query: TAGS }),
  updates('part', `part_image_patch.json, ${WIRE}`, patchPartImage, { media: 'image' }),

  lists(
    'part/category',
    [filtered({ parent: id }, NAMED), filtered({ top_level: is('true') }, NAMED), CATEGORIES],
    `category_list_*.json, D4, ${TRANSPORT}`,
    categoryList,
  ),
  reads('part/category', TRANSPORT, catalogueDetail('part/category')),
  creates('part/category', 'category_create_*.json, D4', createCategory),

  lists('part/category/parameters', [paged({ category: id })], TRANSPORT),
  reads('part/category/parameters', TRANSPORT, catalogueDetail('part/category/parameters')),
  creates('part/category/parameters', 'category_parameter_create*.json, D4', createLink),

  lists(
    'parameter/template',
    [
      paged({ name: text }),
      paged({ search: text }, { ordering: is('name') }),
      // Every template the fake holds is enabled and for every model, so both filters keep it
      // (`ParameterTemplateFilter`, common/api.py).
      paged(
        { enabled: is('true'), for_model: is('part.part'), ordering: is('name') },
        { search: text },
      ),
    ],
    `template_list_by_name*.json, template_search_other_case.json, D4, ${TRANSPORT}`,
    templateList,
  ),
  reads('parameter/template', TRANSPORT, catalogueDetail('parameter/template')),
  creates('parameter/template', 'template_create_*.json, D4', createTemplate),

  lists(
    'parameter',
    [
      paged({ model_type: is('part'), model_id: model, ordering: is('template') }),
      paged({ template: id, ordering: is('data') }, { search: text }),
    ],
    TRANSPORT,
    (turn) => (turn.query.has('template') ? templateValues(turn) : recordList(turn)),
  ),
  lists(
    `selection/${PK}/entry`,
    [paged({ active: is('true') }, { value: text })],
    TRANSPORT,
    selectionEntries,
  ),
  reads('parameter', 'sequence_parameter_update.json', parameterDetail),
  creates('parameter', `parameter_create.json, ${EFFECTS}`, createParameter),
  updates('parameter', 'sequence_parameter_update.json, D5', patchParameter),

  lists(
    'company',
    [
      paged({ name: text, ordering: is('name') }, { is_manufacturer: is('true') }),
      paged({ search: text, ordering: is('name') }),
      paged({ is_manufacturer: is('true'), ordering: is('name') }, { search: text }),
      SUPPLIERS,
    ],
    `company_list_*.json, D4, supplier_list*.json, ${TRANSPORT}`,
    companies,
  ),
  reads('company', TRANSPORT, catalogueDetail('company')),
  creates('company', `manufacturer_create*.json, D4, ${WIRE}`, createCompany, {
    media: 'json or image',
  }),

  lists(
    'company/part/manufacturer',
    [filtered(MAKER_LIST, { MPN: text, search: text, manufacturer: id, part: id })],
    `manufacturer_part_list_*.json, ${TRANSPORT}`,
  ),
  reads('company/part/manufacturer', TRANSPORT, companyPartDetail('manufacturer')),
  creates('company/part/manufacturer', EFFECTS, createCompanyPart('manufacturer')),
  lists(
    'company/part',
    [filtered(SUPPLIER_LIST, { SKU: text, supplier: id, part: id })],
    `supplier_part_list_*.json, ${TRANSPORT}`,
  ),
  reads('company/part', TRANSPORT, companyPartDetail('supplier')),
  creates('company/part', EFFECTS, createCompanyPart('supplier')),

  lists('tag', [paged({ ordering: is('name') }, { search: text })], TRANSPORT, tagList),

  lists('stock/location', [LOCATIONS], `location_list*.json, ${TRANSPORT}`, locationList),
  reads('stock/location', `location_read*.json, ${TRANSPORT}`, locationDetail),
  creates('stock/location', EFFECTS, createLocation),

  lists(
    'stock',
    [
      filtered(STOCK_LIST, { part: id, batch: text, tags__name: text }),
      paged(NEWEST_STOCK, { created_after: day }),
    ],
    TRANSPORT,
  ),
  reads('stock', 'stock_read.json, stock_read_tags.json, D3', undefined, TAGS),
  creates('stock', 'stock_create_*.json, sequence_stock_create_details.json, D3', undefined, {
    query: TAGS,
  }),
  updates(
    'stock',
    'sequence_stock_tag_writes.json, sequence_stock_patch_details.json, D3',
    patchStock,
    { query: TAGS },
  ),
  reads('note', `note_read.json, ${TRANSPORT}`, noteDetail),
  creates('note', `note_create*.json, ${EFFECTS}`, createNote),

  creates('barcode(?:/link|/unlink)?', 'barcode_*.json'),

  lists(
    'order/po',
    [paged({ tag_name: text }), paged({ supplier: id, search: text })],
    `sequence_order_lookup.json, ${ORDERS}`,
    orderList,
  ),
  reads('order/po', `sequence_order_create.json, ${ORDERS}`, orderDetail, TAGS),
  creates('order/po', `sequence_order_create*.json, ${ORDERS}`, createOrder),
  acts('issue', 'sequence_order_issue.json', orderAction('issue')),
  acts('complete', 'sequence_order_complete.json', orderAction('complete')),
  acts('receive', `sequence_receive*.json, ${ORDERS}`, receiveOrder),
  lists(
    'order/po-line',
    [paged({ order: id })],
    `sequence_order_line_create.json, ${ORDERS}`,
    lineList,
  ),
  reads('order/po-line', `sequence_receive.json, ${TRANSPORT} readSupported`, lineDetail),
  creates('order/po-line', `sequence_order_line_*.json, ${ORDERS}`, createOrderLine),
  {
    method: 'GET',
    path: /^\/api\/settings\/global\/[A-Z_]+\/$/,
    from: 'sequence_order_settings.json',
    answer: settingDetail,
  },

  lists(
    'attachment',
    [
      paged({ model_type: is('part'), model_id: model, ...NEWEST_LAST }),
      paged({ model_type: is('manufacturerpart'), model_id: model, ...NEWEST_LAST }),
      paged({ model_type: is('stockitem'), model_id: model }, NEWEST_LAST),
      ...newestFiles,
    ],
    `manufacturer_part_attachment_list.json, stock_attachment_list.json, ${TRANSPORT}`,
  ),
  reads('attachment', 'stock_attachment_read.json'),
  creates('attachment', '*_attachment_upload.json, D3', undefined, { media: 'attachment' }),
  creates('stock/attachment', 'legacy_stock_attachment_route.json', undefined, { media: 'any' }),
  { method: 'GET', path: FIFTH_ATTACHMENT_FILE, from: 'sequence_media_proxy_download.json' },
  { method: 'GET', path: FIFTH_IMAGE_FILE, from: 'sequence_part_image_proxy_download.json' },
]

/** The faults that store a write and lose its reply, by the kind of write (`Answer.stored`). */
export const LOST_REPLIES: Record<string, string[]> = {
  category_create_lost: ['category_create'],
  template_create_lost: ['template_create'],
  category_link_lost: ['category_link'],
  manufacturer_create_lost: ['manufacturer_create'],
  manufacturer_part_create_lost: ['manufacturer_part_create'],
  supplier_part_create_lost: ['supplier_part_create'],
  parameter_update_lost: ['parameter_update'],
  stock_tags_lost: ['stock_tags'],
  stock_tags_deferred: ['stock_tags'],
  stock_note_lost: ['stock_note'],
  order_create_lost: ['order_create'],
  order_line_create_lost: ['order_line_create'],
  order_issue_lost: ['order_issue'],
  order_receive_lost: ['order_receive'],
  order_complete_lost: ['order_complete'],
  order_note_lost: ['order_note'],
  // The effects fake's own.
  part_drop_response: ['part_create'],
  part_image_drop: ['part_image'],
  parameter_fill_drop: ['parameter_create', 'parameter_update'],
  record_drop_response: ['record_create'],
}

const pkAlone = ({ pk }: Json) => ({ pk })

/** The effects fake's faults that store a write and answer it with something InvenTree wouldn't. */
const GARBLED_REPLIES: Record<string, { stored: string; reply: (body: Json) => unknown }> = {
  part_malformed: { stored: 'part_create', reply: pkAlone },
  part_multiple: {
    stored: 'part_create',
    reply: ({ pk }) => [{ pk }, { pk: '7777' }, { pk: 'invalid' }],
  },
  category_malformed: { stored: 'category_create', reply: pkAlone },
  template_malformed: { stored: 'template_create', reply: pkAlone },
  category_link_malformed: { stored: 'category_link', reply: pkAlone },
  maker_malformed: { stored: 'manufacturer_create', reply: pkAlone },
  stock_note_malformed: { stored: 'stock_note', reply: pkAlone },
  order_malformed: { stored: 'order_create', reply: pkAlone },
  order_line_malformed: { stored: 'order_line_create', reply: pkAlone },
  order_note_malformed: { stored: 'order_note', reply: pkAlone },
  parameter_malformed: { stored: 'parameter_create', reply: pkAlone },
  manufacturer_malformed: { stored: 'manufacturer_part_create', reply: pkAlone },
  supplier_malformed: { stored: 'supplier_part_create', reply: pkAlone },
  record_malformed: { stored: 'record_create', reply: pkAlone },
  record_multiple: { stored: 'record_create', reply: ({ pk }) => [{ pk }, { pk: '7777' }] },
  record_without_image: {
    stored: 'record_create',
    reply: ({ image: _image, ...fields }) => fields,
  },
}

/** Sends an answer whose transaction has ended, so only a stored write's reply is ever lost. */
function send(response: ServerResponse, outcome: Answer, fault: string) {
  const stored = outcome.stored ?? ''
  if (LOST_REPLIES[fault]?.includes(stored)) {
    response.destroy()
    return
  }
  const garbled = GARBLED_REPLIES[fault]
  const body = garbled?.stored === stored ? garbled.reply(outcome.body as Json) : outcome.body
  answer(response, { status: outcome.status, body })
}

/** Answers one request, which `inTurn` keeps apart from every other. */
export async function answerFifth(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
) {
  const logged = await pool.query(
    `INSERT INTO fake_request (method, path, body) VALUES ($1, $2, $3)
     RETURNING id, (SELECT fault FROM fake_control WHERE id = 1) AS fault`,
    [request.method, request.url, bytes],
  )
  const { id: requestId, fault: set } = logged.rows[0] as { id: string; fault: string }
  const held = holds(set, request)
  if (held) {
    holdReply(pool, response, set)
  }
  const fault = held ? 'none' : set
  const admitted = admit(FRONT_DOOR, request, bytes)
  if (!admitted) {
    unmodelled(response, 'front_door')
    return
  }
  if (detailReadFault(request, response, fault)) {
    return
  }
  // Tokens, and the routes whose recordings `/4` already follows.
  if (await inventreeFakeRequest(pool, request, response, bytes, fault, requestId, true)) {
    return
  }
  if (request.method === 'GET' && fault === 'read_unavailable') {
    answer(response, { status: 503, body: {} })
    return
  }
  const { row, ...content } = admitted
  const outcome = await transaction(pool, (client) =>
    row.answer!({ client, request, fault, requestId, ...content }),
  )
  send(response, outcome, fault)
}

/** Whether a `hold_reads` or `hold_response` fault keeps this request's reply back. */
function holds(fault: string, { method, url }: IncomingMessage) {
  return fault === 'hold_reads'
    ? method === 'GET'
    : fault === 'hold_response' && method === 'POST' && url === '/api/stock/'
}

/**
 * Keeps a reply back until the test clears the fault, or the client has gone. The request has been
 * answered by then, so it holds no turn and nothing waits behind it.
 */
function holdReply(pool: Pool, response: ServerResponse, fault: string) {
  const end = response.end.bind(response) as (body?: unknown) => ServerResponse
  const release = async (body?: unknown) => {
    while (!response.destroyed && (await currentFault(pool)) === fault) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    end(body)
  }
  response.end = ((body?: unknown) => {
    release(body).catch(() => response.destroy())
    return response
  }) as typeof response.end
}

async function currentFault(pool: Pool) {
  const { rows } = await pool.query<{ fault: string }>('SELECT fault FROM fake_control WHERE id=1')
  return rows[0]!.fault
}

const turns = new WeakMap<Pool, Promise<unknown>>()

/**
 * Runs work alone among a database's `/5` requests and changes, in the order they arrive. The turns
 * belong to the pool, so two listeners sharing one also take turns; a second process, or a second
 * pool on the same database, wouldn't.
 */
export function inTurn<T>(pool: Pool, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(pool) ?? Promise.resolve()).then(work)
  turns.set(
    pool,
    turn.catch(() => undefined),
  )
  return turn
}
