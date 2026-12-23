import { keyHash } from '#/execution/effects/stock-scan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { isRealServerVersion } from '#/execution/effects/effects-version.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import { parseAttachmentMultipart } from '#test/fixtures/part-attachment-fake.ts'
import { caseNamed } from './inventree-recordings.ts'

type Transport = ReturnType<typeof inventoryTransport>
export type Fields = Record<string, unknown>
type Reply = { status: number; body: unknown }
/** One transport call: its method, then its arguments after the plan. */
export type Call = [method: string, ...given: unknown[]]
/** Replaces the reply to a call that has been carried out; `drop` loses the connection. */
export type Instead = (call: Call) => Reply | 'drop' | undefined

/** The PK InvenTree gives the first record of each kind. */
export const FIRST = {
  create_part: 8101,
  create_location: 12001,
  create_company: 12501,
  create_stock: 7101,
  attachment: 13001,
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
  const model = {
    create_location: 'StockLocation',
    create_company: 'Company',
    parameter: 'Parameter',
    manufacturer: 'ManufacturerPart',
    supplier: 'SupplierPart',
  }[kind]
  return { status: 404, body: { detail: `No ${model} matches the given query.` } }
}

/** The catalogue the plans' Parts name, as `effectsFakeRequest` answers for it. */
const CATALOGUE: Record<string, (pk: string) => Fields> = {
  get_category: (pk) => ({ pk, name: 'Resistors', structural: false }),
  get_parameter_template: (pk) => ({
    pk,
    name: 'Resistance',
    model_type: 'part.part',
    enabled: true,
  }),
  get_category_parameter: (pk) => ({ pk, category: '81', template: '11', default_value: '' }),
  get_company: (pk) => ({ pk, name: `Company ${pk}`, is_manufacturer: true, is_supplier: true }),
  get_location: (pk) => ({ pk, name: `Location ${pk}` }),
}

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
  const partRow = (pk: string) =>
    records.get(`create_part:${pk}`) ??
    (Number(pk) < FIRST.create_part ? { pk, name: `Existing Part ${pk}`, category: '81' } : null)

  const attach = (body: Buffer, contentType: string): Reply => {
    const { modelType, modelId, comment, filename, bytes } = parseAttachmentMultipart(
      body,
      contentType,
    )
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

  const usual: Record<string, (...given: never[]) => Reply> = {
    read: ({ kind, pk }: { kind: string; pk: string }) => {
      const part = kind === 'get_part' || kind === 'get_tagged_part'
      if (part) {
        const row = partRow(pk)
        return row ? found(kind === 'get_tagged_part' ? { tags: [], ...row } : row) : gone('part')
      }
      const made = records.get(`create_${kind.slice('get_'.length)}:${pk}`)
      return found(made ?? CATALOGUE[kind]!(pk))
    },
    // Only the fills of a Part already in InvenTree list its rows; their test gives the page.
    matchList: () => ({ status: 503, body: {} }),
    readSupported: (kind: string, pk: string) => {
      const row = records.get(`${family(kind)}:${pk}`)
      return row ? found(row) : deletedReply(kind)
    },
    sendSupported: (kind: string, sent: string) => {
      const body = JSON.parse(sent) as Fields
      if (!real) {
        return { status: 201, body: store(family(kind), body) }
      }
      if (kind === 'create_stock') {
        const quantity = Number(body.quantity)
        return {
          status: 201,
          body: [store('create_stock', { ...body, ...price(body), quantity, barcode_hash: '' })],
        }
      }
      const model = kind === 'parameter' ? { model_type: 'part.part' } : {}
      return { status: 201, body: store(family(kind), { ...body, ...model }) }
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

  const send =
    (method: string) =>
    async (_plan: unknown, ...given: unknown[]) => {
      const call: Call = [method, ...given]
      calls.push(call)
      const carried = usual[method]!(...(given as never[]))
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
