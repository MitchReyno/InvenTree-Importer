import { keyHash } from '#/execution/effects/stock-scan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import {
  LIST_MAX_PAGE_SIZE,
  NEWEST_STOCK_PAGE,
  type inventoryTransport,
} from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import { parseAttachmentMultipart } from '#test/fixtures/part-attachment-fake.ts'
import { INVALID_CHOICE } from '#test/fixtures/inventree-1.5.0-shared.ts'
import { fakeOrders } from './fake-orders.ts'
import { caseNamed, recordingsOf } from './inventree-recordings.ts'

type Transport = ReturnType<typeof inventoryTransport>
export type Fields = Record<string, unknown>
export type Reply = { status: number; body: unknown }
/** One transport call: its method, then its arguments after the plan. */
export type Call = [method: string, ...given: unknown[]]
/** Replaces the reply to a call that has been carried out; `drop` loses the connection. */
export type Instead = (call: Call) => Reply | 'drop' | undefined

/** A creation time as InvenTree 1.5.0 answers one: its zone's minute (settings.py:514, 735). */
export function createdText(at: Date) {
  return at.toISOString().slice(0, 16).replace('T', ' ')
}

/** The PK InvenTree gives the first record of each kind. */
export const FIRST = {
  create_part: 8101,
  create_location: 12001,
  create_company: 12501,
  create_stock: 7101,
  create_category: 14001,
  create_template: 14101,
  create_category_link: 14201,
  create_manufacturer: 14301,
  attachment: 13001,
  stock_note: 13501,
  create_order: 15001,
  create_order_line: 15101,
  other: 9101,
} as const

const found = (body: unknown): Reply => ({ status: 200, body })
const gone = (model: 'part' | 'stock' | 'attachment'): Reply =>
  caseNamed(`${model}_read_deleted`).response

/** A price is sent as text and answered as a number (`sequence_stock_create_details`). */
const price = ({ purchase_price: amount }: Fields) =>
  amount === undefined ? {} : { purchase_price: Number(amount) }

/** The 404 for a deleted record of each kind; those not recorded are read from 1.5.0's source. */
export function deletedReply(kind: string): Reply {
  if (kind === 'create_part' || kind === 'create_stock') {
    return gone(kind === 'create_part' ? 'part' : 'stock')
  }
  if (kind === 'stock_note') {
    return recordingsOf('1.7.8').caseNamed('note_read_without_view_role').response
  }
  const model = {
    create_location: 'StockLocation',
    create_company: 'Company',
    create_category: 'PartCategory',
    create_template: 'ParameterTemplate',
    create_category_link: 'PartCategoryParameterTemplate',
    create_manufacturer: 'Company',
    parameter: 'Parameter',
    manufacturer: 'ManufacturerPart',
    supplier: 'SupplierPart',
    create_order_line: 'PurchaseOrderLineItem',
  }[kind]
  return { status: 404, body: { detail: `No ${model} matches the given query.` } }
}

/** The creates that make each record a detail read finds, where the names differ. */
const CREATED_AS: Record<string, readonly (keyof typeof FIRST)[]> = {
  get_parameter_template: ['create_template'],
  get_category_parameter: ['create_category_link'],
  get_company: ['create_company', 'create_manufacturer'],
}

/**
 * What InvenTree 1.5.0 adds to the fields a catalogue create sent (`category_create_child.json`,
 * `template_create_choices.json`, `category_parameter_create.json`, `manufacturer_create.json`).
 */
const CREATED_FIELDS: Record<string, Fields> = {
  create_category: { structural: false, parent: null },
  create_template: { units: '', choices: '', checkbox: false, model_type: null, enabled: true },
  create_category_link: { default_value: '' },
  create_manufacturer: { email: '', image: null },
}

/** The catalogue the plans' Parts name, as `effectsFakeRequest` answers for it. */
const CATALOGUE: Record<string, (pk: string) => Fields> = {
  get_category: (pk) => ({ pk, name: 'Resistors', structural: false }),
  get_parameter_template: (pk) => ({
    pk,
    name: 'Resistance',
    model_type: 'part.part',
    enabled: true,
    units: '',
    choices: '',
    checkbox: false,
    selectionlist: null,
  }),
  get_category_parameter: (pk) => ({ pk, category: '81', template: '11', default_value: '' }),
  get_company: (pk) => ({ pk, name: `Company ${pk}`, is_manufacturer: true, is_supplier: true }),
  get_location: (pk) => ({ pk, name: `Location ${pk}` }),
}

/** The files `sendRecordFile` sends. */
const JSON_FILES = {
  filename: /^provenance-[0-9a-f]{8}-[0-9a-f]{12}\.json$/,
  mediaTypes: ['application/json'],
}

type StockListed = { part: string; createdAfter: string; offset: number }

/**
 * The inventory behind one run's transport, keeping what it is sent. A `/3` plan is answered as the
 * owned fake does (`tests/fixtures/effects-fake.ts`) and later plans as InvenTree 1.5.0 was
 * recorded to (`tests/fixtures/inventree-1.5.0`). It holds only the methods the effects of
 * `newRecordsPlan` use; any other is undefined, so calling it fails.
 */
export function fakeInventory(plan: EffectsPlan, instead: Instead = () => undefined) {
  const calls: Call[] = []
  const records = new Map<string, Fields>()
  const files = new Map<string, Buffer>()
  const deletedParts = new Set<string>()
  const defaultLocations = new Map<string, string>()
  const real = isRealServerVersion(plan.version)

  const store = (family: keyof typeof FIRST, fields: Fields) => {
    const count = [...records.keys()].filter((key) => key.startsWith(`${family}:`)).length
    const pk = String(FIRST[family] + count)
    const row = { pk, ...fields }
    records.set(`${family}:${pk}`, row)
    return row
  }
  const family = (kind: string) => (kind in FIRST ? kind : 'other') as keyof typeof FIRST
  const item = (pk: string) => records.get(`create_stock:${pk}`)
  const partRow = (pk: string) => {
    if (deletedParts.has(pk)) {
      return null
    }
    const existing = { pk, name: `Existing Part ${pk}`, category: '81' }
    return records.get(`create_part:${pk}`) ?? (Number(pk) < FIRST.create_part ? existing : null)
  }

  const attach = (body: Buffer, contentType: string, uploads?: typeof JSON_FILES): Reply => {
    const upload = parseAttachmentMultipart(body, contentType, uploads)
    const { modelType, modelId, comment, bytes } = upload
    const taken = files.has(`/media/attachments/${modelType}/${modelId}/${upload.filename}`)
    // A name that is taken gets `_` and seven characters (`stock_attachment_upload_same_name.json`).
    const filename = taken ? upload.filename.replace(/\.(\w+)$/, '_aB3dE5g.$1') : upload.filename
    const attachment = `/media/attachments/${modelType}/${modelId}/${filename}`
    files.set(attachment, bytes)
    const row = store('attachment', {
      model_type: modelType,
      model_id: modelId,
      comment,
      filename,
      file_size: bytes.length,
      attachment,
    })
    return { status: 201, body: row }
  }

  const orders = fakeOrders({ records, store })

  const usual: Record<string, (...given: never[]) => Reply> = {
    ...orders.usual,
    read: ({ kind, pk }: { kind: string; pk: string }) => {
      const part = kind === 'get_part' || kind === 'get_tagged_part'
      if (part) {
        const row = partRow(pk)
        return row ? found(kind === 'get_tagged_part' ? { tags: [], ...row } : row) : gone('part')
      }
      const creates = CREATED_AS[kind] ?? [`create_${kind.slice('get_'.length)}`]
      const made = creates.flatMap((create) => records.get(`${create}:${pk}`) ?? [])
      return found(made[0] ?? CATALOGUE[kind]!(pk))
    },
    // As `/4`'s and `/5`'s own fake lists it (`newestStock`), which has the source of each rule.
    listNewestStock: ({ part, createdAfter, offset }: StockListed) => {
      if (!partRow(part)) {
        return { status: 400, body: { part: [INVALID_CHOICE] } }
      }
      const rows = [...records]
        .filter(([key, row]) => key.startsWith('create_stock:') && String(row.part) === part)
        .map(([, row]) => row)
        .filter((row) => row.creation_date !== null && String(row.creation_date) > createdAfter)
        .sort((a, b) => String(b.creation_date).localeCompare(String(a.creation_date)))
      const results = rows.slice(offset, offset + NEWEST_STOCK_PAGE)
      return found({ count: rows.length, next: null, previous: null, results })
    },
    // A manufacturer part's files are those sent to it (`manufacturer_part_attachment_list.json`).
    // Only the fills of a Part already in InvenTree list its rows; their test gives the page.
    matchList: ({ kind, manufacturer_part: owner }: Record<string, string>) => {
      if (kind !== 'list_manufacturer_part_attachments') {
        return { status: 503, body: {} }
      }
      const results = [...records.entries()]
        .filter(([key]) => key.startsWith('attachment:'))
        .filter(([, row]) => row.model_type === 'manufacturerpart' && row.model_id === owner)
        .map(([, row]) => ({ link: null, ...row, pk: Number(row.pk), model_id: Number(owner) }))
      return found({ count: results.length, next: null, previous: null, results })
    },
    readSupported: (kind: string, pk: string) => {
      const row = records.get(`${family(kind)}:${pk}`)
      if (row && kind === 'create_order_line') {
        return found({ ...row, pk: Number(pk) })
      }
      return row ? found(row) : deletedReply(kind)
    },
    sendSupported: (kind: string, sent: string) => {
      const body = JSON.parse(sent) as Fields
      if (!real) {
        return { status: 201, body: store(family(kind), body) }
      }
      if (kind === 'create_stock') {
        const part = String(body.part)
        if (!partRow(part)) {
          return { status: 400, body: { part: 'Valid part must be supplied' } }
        }
        const quantity = Number(body.quantity)
        // Sent with no location, it goes to its Part's default one (1.5.0's stock/api.py:1150).
        const location = body.location ?? defaultLocations.get(part) ?? null
        return {
          status: 201,
          body: [
            store('create_stock', {
              ...body,
              ...price(body),
              quantity,
              location,
              barcode_hash: '',
              creation_date: createdText(clock.wallNow()),
            }),
          ],
        }
      }
      if (kind === 'create_order' || kind === 'create_order_line') {
        return orders.sendOrderRecord(kind, body)
      }
      const labels: Record<string, string> = {
        parameter: 'part.part',
        stock_note: 'stock.stockitem',
        order_note: 'order.purchaseorder',
      }
      const model = kind in labels ? { model_type: labels[kind] } : {}
      return {
        status: 201,
        body: store(family(kind), { ...CREATED_FIELDS[kind], ...body, ...model }),
      }
    },
    sendCompanyWithImage: (body: Buffer) => {
      const field = (name: string) =>
        new RegExp(`name="${name}"\r\n\r\n([^\r]*)\r\n`).exec(body.toString('latin1'))![1]!
      const row = store('create_company', {
        name: field('name'),
        description: field('description'),
        is_supplier: field('is_supplier') === 'true',
        is_manufacturer: field('is_manufacturer') === 'true',
        image: '/media/company_images/bench.png',
      })
      return { status: 201, body: row }
    },
    sendPartAttachment: attach as never,
    sendStockAttachment: attach as never,
    sendManufacturerDatasheet: attach as never,
    sendRecordFile: ((body: Buffer, contentType: string) =>
      attach(body, contentType, JSON_FILES)) as never,
    // `AttachmentList` filters by model and orders by the day of upload (common/api.py:754-807).
    listNewestAttachments: (model: string, pk: string) => {
      const rows = [...records.entries()]
        .filter(([key, row]) => key.startsWith('attachment:') && row.model_type === model)
        .map(([, row]) => ({ ...row, pk: Number(row.pk), model_id: Number(row.model_id) }))
        .filter((row) => row.model_id === Number(pk))
      const results = rows.reverse().slice(0, LIST_MAX_PAGE_SIZE)
      return found({ count: rows.length, next: null, previous: null, results })
    },
    readPartAttachmentMetadata: (pk: string) => {
      const row = records.get(`attachment:${pk}`)
      return row ? found(row) : gone('attachment')
    },
    readPartAttachmentFile: ({ path }: { path: string }) => {
      const bytes = files.get(path)
      return bytes ? found(bytes) : { status: 404, body: {} }
    },
    scanOwnKey: ({ barcode }: { barcode: string }) => {
      const barcode_hash = keyHash(barcode)
      const scanned = { barcode_data: barcode, barcode_hash }
      const owner = [...records.values()].find((row) => row.barcode_hash === barcode_hash)
      if (!owner) {
        const miss = caseNamed('barcode_scan_miss').response
        return { ...miss, body: { ...(miss.body as Fields), ...scanned } }
      }
      const hit = caseNamed('barcode_scan_hit').response
      const stockitem = {
        pk: Number(owner.pk),
        api_url: `/api/stock/${owner.pk}/`,
        instance: owner,
      }
      return { ...hit, body: { ...(hit.body as Fields), ...scanned, stockitem } }
    },
    // Tags are matched in any case and every update replaces them (`sequence_stock_tags_replace`).
    readTaggedStock: (pk: string) => {
      const row = item(pk)
      return row ? found({ tags: [], ...row }) : gone('stock')
    },
    sendStockTags: (pk: string, tags: string[]) => {
      const row = item(pk)
      return row ? found(Object.assign(row, { tags })) : gone('stock')
    },
    sendStockLink: (barcode: string, pk: string) => {
      const barcode_hash = keyHash(barcode)
      // A key already on any item is refused, the asked item included.
      const owner = [...records.values()].find((row) => row.barcode_hash === barcode_hash)
      if (owner) {
        const taken = caseNamed('barcode_link_taken').response
        const held = { pk: owner.pk, api_url: `/api/stock/${owner.pk}/`, instance: owner }
        return {
          ...taken,
          body: { ...(taken.body as Fields), stockitem: held, barcode_data: barcode },
        }
      }
      Object.assign(item(pk)!, { barcode_hash })
      const linked = caseNamed('barcode_link_free').response
      const stockitem = { pk: Number(pk) }
      return {
        ...linked,
        body: { ...(linked.body as Fields), stockitem, barcode_data: barcode, barcode_hash },
      }
    },
  }

  const refusals = new Map<unknown, Reply | 'drop'>()
  const send =
    (method: string) =>
    async (_plan: unknown, ...given: unknown[]) => {
      const call: Call = [method, ...given]
      calls.push(call)
      const refusal = refusals.get(written(call))
      refusals.delete(written(call))
      const carried = refusal ?? usual[method]!(...(given as never[]))
      const reply = instead(call) ?? carried
      if (reply === 'drop') {
        throw new Error('connection dropped')
      }
      const { body } = reply
      const bytes = Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body)
      return new Response(bytes, { status: reply.status })
    }
  const transport = Object.fromEntries(Object.keys(usual).map((name) => [name, send(name)]))
  return {
    transport: transport as unknown as Transport,
    calls,
    records,
    files,
    orders: orders.byHand,
    /** Answers the next write of this kind or method without doing it; `drop` never arrives. */
    refuse: (kind: string, reply: Reply | 'drop') => refusals.set(kind, reply),
    /** Gives a Part a default location. */
    setDefaultLocation: (part: string, location: string) => defaultLocations.set(part, location),
    /** Deletes a Part and its stock (`deletePart`, tests/fixtures/inventree-1.5.0-fake.ts). */
    deletePart: (part: string) => {
      deletedParts.add(part)
      for (const [key, row] of records) {
        if (key.startsWith('create_stock:') && String(row.part) === part) {
          records.delete(key)
        }
      }
    },
    /** The calls that would have written something, in order. */
    writes: () => calls.filter(([method]) => method.startsWith('send')),
  }
}

/** What a call wrote, by the kind it names or its method. */
export const written = ([method, kind]: Call) => (method === 'sendSupported' ? kind : method)

/** Answers the first create of `kind` in another way. */
export const onCreate = (kind: string, reply: ReturnType<Instead>): Instead => {
  let used = false
  return ([method, sent]) => {
    if (used || method !== 'sendSupported' || sent !== kind) {
      return undefined
    }
    used = true
    return reply
  }
}
