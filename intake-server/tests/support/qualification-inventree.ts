import { Buffer } from 'node:buffer'

type Fields = Record<string, unknown>

/** How a server under test differs from what 1.7.8 was recorded doing. */
export interface Differences {
  /** The attachment list of a hidden record answers this instead of an empty page. */
  hiddenList?: number
  /** A download answers these bytes. */
  downloads?: Buffer
  /** A deleted record's read says this. */
  gone?: string
  /** A deletion answers this and keeps the record. */
  deletion?: number
  /** An attachment list starts with the oldest. */
  oldestFirst?: boolean
  /** A request starting with this, and a record's ID or nothing, gets no answer. */
  throwsOn?: string
}

const MODELS: Record<string, { path: string; gone: string; rules: string[] }> = {
  part: { path: 'part', gone: 'Part', rules: ['part', 'build'] },
  manufacturerpart: {
    path: 'company/part/manufacturer',
    gone: 'ManufacturerPart',
    rules: ['part', 'purchase_order'],
  },
  supplierpart: {
    path: 'company/part',
    gone: 'SupplierPart',
    rules: ['part', 'purchase_order'],
  },
  stockitem: { path: 'stock', gone: 'StockItem', rules: ['stock', 'build'] },
  company: {
    path: 'company',
    gone: 'Company',
    rules: ['purchase_order', 'sales_order', 'return_order'],
  },
  purchaseorder: { path: 'order/po', gone: 'PurchaseOrder', rules: ['purchase_order'] },
}

/** The filters a list here takes, on the rows that say what they filter by. */
const FILTERS = new Set(['model_type', 'model_id', 'order', 'part', 'supplier'])

const RULESETS = ['part', 'part_category', 'stock', 'stock_location', 'build', 'purchase_order']
  .concat(['sales_order', 'return_order'])
  .map((name) => ({ name, can_view: true }))

/**
 * A small InvenTree in memory, answering the qualification's direct requests. What it does is
 * recorded of 1.7.8 in `tests/fixtures/inventree-1.7.8/` where a line names a file, and is what the
 * qualification is there to find out where it names none.
 */
export function qualificationInventree(differences: Differences = {}) {
  const records = new Map<string, Fields[]>()
  const files = new Map<string, Buffer>()
  const requests: string[] = []
  const rules = RULESETS.map((rule, index) => ({ pk: index + 1, ...rule }))
  const settings = new Map<string, unknown>([['PURCHASEORDER_AUTO_COMPLETE', false]])
  let next = 100

  const table = (path: string) => {
    const kept = records.get(path) ?? []
    records.set(path, kept)
    return kept
  }

  const add = (path: string, fields: Fields) => {
    next += 1
    const made = { pk: next, ...fields }
    table(path).push(made)
    return made
  }

  /** Stores a file on a record; a taken name gets `_` and seven characters (`stock_attachment_upload_same_name.json`). */
  const attach = (model: string, pk: string, name: string, bytes: Buffer) => {
    const folder = `/media/attachments/${model}/${pk}/`
    const stored = files.has(folder + name) ? name.replace(/(\.\w+)$/, '_a1B2c3D$1') : name
    files.set(folder + stored, bytes)
    return add('attachment', {
      model_type: model,
      model_id: Number(pk),
      attachment: folder + stored,
      upload_date: '2026-12-28',
    })
  }

  /** Who signs in with a password is the account the checks made; tokens see everything. */
  const sees = (authorization: string, model: string) =>
    !authorization.includes(Buffer.from('qualification-').toString('base64').slice(0, 16)) ||
    rules.some((rule) => MODELS[model]!.rules.includes(rule.name) && rule.can_view)

  const listed = (path: string, query: URLSearchParams, authorization: string) => {
    if (path !== 'attachment') {
      const rows = path === 'user/ruleset' ? rules : table(path)
      const name = query.get('name') ?? query.get('search')
      const named = name
        ? rows.filter((row) => (row.name ?? row.supplier_reference) === name)
        : rows
      const filters = [...query].filter(([key]) => FILTERS.has(key))
      const wanted = named.filter((row) =>
        filters.every(([key, id]) => !(key in row) || String(row[key]) === id),
      )
      return [200, { results: wanted }] as const
    }
    const model = query.get('model_type')!
    // `attachment_list_without_view_role.json`.
    if (!sees(authorization, model)) {
      return [differences.hiddenList ?? 200, { results: [] }] as const
    }
    const own = table(path).filter(
      (row) => row.model_type === model && String(row.model_id) === query.get('model_id'),
    )
    // One day's files, latest ID first: `InvenTreeOrderingFilter` (InvenTree/filters.py, 1.7.8).
    return [200, { results: differences.oldestFirst ? own : own.toReversed() }] as const
  }

  const read = (path: string, pk: string, authorization: string) => {
    const [model, about] = Object.entries(MODELS).find(([, each]) => each.path === path) ?? []
    // `stock_read_without_view_role.json`.
    if (model && !sees(authorization, model)) {
      return [403, { detail: 'You do not have permission to perform this action.' }] as const
    }
    const found = table(path).find((row) => String(row.pk) === pk)
    // `part_read_deleted.json`.
    const gone = differences.gone ?? `No ${about?.gone} matches the given query.`
    return found ? ([200, found] as const) : ([404, { detail: gone }] as const)
  }

  const change = (method: string, path: string, pk: string, body: Fields) => {
    const rows: Fields[] = path === 'user/ruleset' ? rules : table(path)
    const at = rows.findIndex((row) => String(row.pk) === pk)
    if (method !== 'DELETE') {
      return [200, Object.assign(rows[at]!, body)] as const
    }
    if (differences.deletion && MODELS.supplierpart!.path === path) {
      return [differences.deletion, {}] as const
    }
    rows.splice(at, 1)
    return [204, null] as const
  }

  const respond = async (url: URL, init: RequestInit): Promise<readonly [number, unknown]> => {
    const method = init.method ?? 'GET'
    const { authorization = '' } = init.headers as Record<string, string>
    if (url.pathname === '/api/') {
      return [200, { server: 'InvenTree', version: '1.7.8', apiVersion: 570 }]
    }
    const setting = /^\/api\/settings\/global\/([A-Z_]+)\/$/.exec(url.pathname)?.[1]
    if (setting) {
      if (method === 'PATCH') {
        settings.set(setting, (JSON.parse(String(init.body)) as Fields).value)
      }
      // `sequence_order_settings.json`.
      return [200, { key: setting, value: settings.get(setting) }]
    }
    const [, path, pk, action] = /^\/api\/(.+?)\/(?:(\d+)\/)?(set-password\/)?$/.exec(url.pathname)!
    if (method === 'GET') {
      return pk ? read(path!, pk, authorization) : listed(path!, url.searchParams, authorization)
    }
    if (init.body instanceof FormData) {
      const form = init.body
      const file = form.get('attachment') as File
      const bytes = Buffer.from(await file.arrayBuffer())
      const [model, id] = [String(form.get('model_type')), String(form.get('model_id'))]
      return [201, attach(model, id, file.name, bytes)]
    }
    const body = init.body ? (JSON.parse(String(init.body)) as Fields) : {}
    if (action) {
      return [200, {}]
    }
    if (pk) {
      return change(method, path!, pk, body)
    }
    const category = table('part/category').find((row) => String(row.pk) === String(body.category))
    if (path === 'part' && category?.structural) {
      // `Part.clean` (part/models.py), and what 1.7.8 answered the first qualification.
      return [400, { category: ['Parts cannot be assigned to structural part categories!'] }]
    }
    const made = add(path!, body)
    // `stock_create_plain.json`: a list of the one item.
    return [201, path === 'stock' ? [made] : made]
  }

  const send = (async (input: URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const request = `${init.method ?? 'GET'} ${url.pathname}`
    requests.push(request)
    if (differences.throwsOn && request.replace(/\d+\/$/, '') === differences.throwsOn) {
      throw new Error('socket hang up')
    }
    if (url.pathname.startsWith('/media/')) {
      const bytes = differences.downloads ?? files.get(url.pathname)
      return new Response(new Uint8Array(bytes ?? []), { status: bytes ? 200 : 404 })
    }
    const [status, body] = await respond(url, init)
    return new Response(status === 204 ? null : JSON.stringify(body), { status })
  }) as typeof fetch

  return { send, add, attach, table, files, requests, settings }
}

export type QualificationInventree = ReturnType<typeof qualificationInventree>
