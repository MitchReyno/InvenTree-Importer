import { initializeRecordTables, insertRecord } from './mock-inventree/record-tables.ts'
import {
  commitDeferredLinks,
  addItem,
  deleteItem,
  deletePart,
  dropDeferredLinks,
  keyItem,
  setDefaultLocation,
  takeFromItem,
  initializeInventreeFake,
  deleteOwnRecord,
  editAttachment,
  ownRecordExists,
  type OwnRecordModel,
} from './mock-inventree/stock-and-files.ts'
import { deleteCatalogueRecord } from './mock-inventree/catalogue-delete.ts'
import {
  categoryPath,
  renameCatalogueRecord,
  seedCatalogue,
  setCompanyRoles,
  type CatalogueModel,
  type CatalogueRecords,
} from './mock-inventree/catalogue.ts'
import { answerRequest, inTurn } from './mock-inventree/requests.ts'
import { editParameter } from './mock-inventree/parameters.ts'
import { lockPart, setPurchaseable } from './mock-inventree/records.ts'
import { FIRST_PKS, reply, type FakeBehaviour } from './mock-inventree/shared.ts'
import {
  commitDeferredTags,
  dropDeferredTags,
  holdTag,
  initializeTags,
  itemTags,
  tagItem,
} from './mock-inventree/stock-details.ts'
import { deleteNote, editNote, initializeNotes, storedNotes } from './mock-inventree/notes.ts'
import { initializeOrders } from './mock-inventree/order-links.ts'
import { receiveByHand, type HandReceipt } from './mock-inventree/receive.ts'
import {
  addToOrders,
  changeOrder,
  deleteOrder,
  deleteOrderLine,
  editOrderLine,
  makeVirtual,
  packSupplierPart,
  renameOrder,
  setOrderSetting,
  storedOrders,
  type FakeOrderSetting,
  type OrderAction,
} from './mock-inventree/orders.ts'
import {
  FakeBadRequest,
  fullPart,
  unpurchaseablePart,
  listsMatch,
  matchList,
} from './mock-inventree/match-lists.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'

/** Owned persistent HTTP fake. PG, not a JS map, owns requests, faults and stock.
 * Restart the listener with the same pool to retain ALL receipts and effects.
 */
export async function inventoryFake(
  pool: Pool,
  {
    port = 0,
    behaviour = 'owned-fake',
    initialize = true,
  }: {
    port?: number
    behaviour?: FakeBehaviour
    /** Whether to create the tables, which a restarted fake already has. */
    initialize?: boolean
  } = {},
) {
  const inventree = behaviour === 'inventree-1.7.8'
  if (initialize) {
    await pool.query(`CREATE TABLE IF NOT EXISTS fake_request (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,method text NOT NULL,path text NOT NULL,body bytea NOT NULL);
      CREATE TABLE IF NOT EXISTS fake_control (id integer PRIMARY KEY CHECK (id=1),fault text NOT NULL);
      INSERT INTO fake_control VALUES (1,'none') ON CONFLICT DO NOTHING;`)
    await initializeRecordTables(pool)
    if (inventree) {
      await initializeInventreeFake(pool)
      await initializeTags(pool)
      await initializeNotes(pool)
      await initializeOrders(pool)
    }
  }
  /** As InvenTree, a test's change takes its turn among the requests. */
  const change = <T>(work: () => Promise<T>) => (inventree ? inTurn(pool, work) : work())
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const bytes = Buffer.concat(chunks)
      if (inventree) {
        await inTurn(pool, () => answerRequest(pool, request, response, bytes))
      } else {
        await answerRead(pool, request, response, bytes)
      }
    })().catch(() => {
      if (!response.destroyed) response.writeHead(500).end('{}')
    })
  }
  const server = createServer(handle)
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fake_listener_missing')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    async close() {
      // Safe to call again, such as after a test stopped the fake to fail a read.
      if (server.listening) {
        server.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        )
      }
    },
    async fault(value: string) {
      await change(() => pool.query('UPDATE fake_control SET fault=$1 WHERE id=1', [value]))
    },
    async records() {
      return (await pool.query('SELECT method,path,body FROM fake_request ORDER BY id')).rows as {
        method: string
        path: string
        body: Buffer
      }[]
    },
    /** Inserts Match records with explicit PKs, in one transaction. */
    async seedMatch(records: MatchFakeRecords) {
      if (inventree) {
        checkSeeds(records)
      }
      await change(() => seedMatchFake(pool, records))
    },
    /** Inserts templates and companies InvenTree already holds. */
    async seedCatalogue(records: CatalogueRecords) {
      checkSeeds(records)
      await change(() => transaction(pool, (client) => seedCatalogue(client, records)))
    },
    /** Commits the links a `link_deferred` fault held back; returns how many were stored. */
    async commitDeferredLinks() {
      return change(() => commitDeferredLinks(pool))
    },
    /** Drops the links a `link_deferred` fault held back, so they never land; returns how many. */
    async dropDeferredLinks() {
      return change(() => dropDeferredLinks(pool))
    },
    /** Commits the tags updates a `stock_tags_deferred` fault held back; returns how many. */
    async commitDeferredTags() {
      return change(() => commitDeferredTags(pool))
    },
    /** Drops the tags updates a `stock_tags_deferred` fault held back; returns how many. */
    async dropDeferredTags() {
      return change(() => dropDeferredTags(pool))
    },
    /** Sets an item's tags, as someone tagging it in InvenTree would. */
    async tagItem(pk: string, tags: string[]) {
      return change(() => tagItem(pool, pk, tags))
    },
    /** An item's stored tags, read without a request. */
    async itemTags(pk: string) {
      return change(() => itemTags(pool, pk))
    },
    /** The notes InvenTree holds, read without a request. */
    async notes(model: 'stockitem' | 'purchaseorder' = 'stockitem') {
      return change(() => storedNotes(pool, model))
    },

    /** The purchase orders InvenTree holds, with their lines, read without a request. */
    async orders() {
      return change(() => storedOrders(pool))
    },

    /** Moves an order between statuses, as someone doing so in InvenTree would. */
    async changeOrder(pk: string, action: OrderAction) {
      await change(() => changeOrder(pool, pk, action))
    },

    /** Deletes an order, as someone doing so in InvenTree would. */
    async deleteOrder(pk: string) {
      await change(() => deleteOrder(pool, pk))
    },

    /** Adds an order, or a line to one, as someone doing so in InvenTree would. */
    async addToOrders(kind: 'order' | 'line', body: Record<string, unknown>) {
      return change(() => addToOrders(pool, kind, body))
    },

    /** Deletes a line of an order, as someone doing so in InvenTree would. */
    async deleteOrderLine(pk: string) {
      await change(() => deleteOrderLine(pool, pk))
    },

    /** Changes how many packs a line is for, as someone doing so in InvenTree would. */
    async editOrderLine(pk: string, quantity: string) {
      await change(() => editOrderLine(pool, pk, quantity))
    },

    /** Gives an order another supplier reference, as someone editing it in InvenTree would. */
    async renameOrder(pk: string, reference: string) {
      await change(() => renameOrder(pool, pk, reference))
    },

    /** Receives some of a line, as someone doing so in InvenTree would, with a barcode of their own. */
    async receiveByHand(receipt: HandReceipt) {
      await change(() => receiveByHand(pool, receipt))
    },

    /** Changes one of the global settings an order reads. */
    async setOrderSetting(key: FakeOrderSetting, value: boolean | string) {
      await change(() => setOrderSetting(pool, key, value))
    },

    /** Says how many pieces a supplier part's pack holds, and how it is packed. */
    async packSupplierPart(pk: string, pack: number, packaging: string | null = null) {
      await change(() => packSupplierPart(pool, pk, pack, packaging))
    },

    /** Marks a Part virtual, so receiving it makes no stock. */
    async makeVirtual(part: string) {
      await change(() => makeVirtual(pool, part))
    },

    /** Changes a note's text, as someone doing so in InvenTree would. */
    async editNote(pk: string, content: string) {
      await change(() => editNote(pool, pk, content))
    },

    /** Deletes a note, as someone doing so in InvenTree would. */
    async deleteNote(pk: string) {
      await change(() => deleteNote(pool, pk))
    },

    /** Has another record hold a tag, whose spelling InvenTree then keeps. */
    async holdTag(name: string) {
      await change(() => holdTag(pool, name))
    },
    /** Changes an item's quantity, as someone taking stock would. */
    async takeFromItem(pk: string) {
      await change(() => takeFromItem(pool, pk))
    },
    /** Adds an item, as someone doing so in InvenTree would, now unless `created` says when. */
    async addItem(item: Parameters<typeof addItem>[1]) {
      return change(() => addItem(pool, item))
    },
    /** Deletes an item, as someone removing it in InvenTree would. */
    async deleteItem(pk: string) {
      await change(() => deleteItem(pool, pk))
    },
    /** Gives a Part a default location. */
    async setDefaultLocation(part: string, location: string) {
      await change(() => setDefaultLocation(pool, part, location))
    },
    /** Deletes a Part, as someone removing it in InvenTree would. */
    async deletePart(pk: string) {
      await change(() => deletePart(pool, pk))
    },
    /** Deletes one record a run made, leaving the Part or stock item it is on. */
    async deleteOwnRecord(model: OwnRecordModel, pk: string) {
      await change(() =>
        model === 'company'
          ? deleteCatalogueRecord(pool, model, pk)
          : deleteOwnRecord(pool, model, pk),
      )
    },
    /** Deletes a category, template, category link or company. */
    async deleteCatalogue(model: CatalogueModel, pk: string) {
      await change(() => deleteCatalogueRecord(pool, model, pk))
    },
    /** Renames a category, template or company. */
    async renameCatalogue(model: 'category' | 'template' | 'company', pk: string, name: string) {
      await change(() => renameCatalogueRecord(pool, model, pk, name))
    },
    /** Changes a company's roles. */
    async setCompanyRoles(pk: string, roles: { manufacturer: boolean; supplier: boolean }) {
      await change(() => setCompanyRoles(pool, pk, roles))
    },
    /** Locks or unlocks a Part. */
    async lockPart(pk: string, locked = true) {
      await change(() => lockPart(pool, pk, locked))
    },
    /** Changes whether a Part can be bought: its detail and its company part lists follow. */
    async setPurchaseable(pk: string, purchaseable: boolean) {
      await change(() => setPurchaseable(pool, pk, purchaseable))
    },
    /** Edits an attachment's comment or a parameter's value. */
    async changeOwnRecord(model: 'attachment' | 'parameter', pk: string) {
      await change(() => (model === 'parameter' ? editParameter : editAttachment)(pool, pk))
    },
    async ownRecordExists(model: OwnRecordModel, pk: string) {
      return ownRecordExists(pool, model, pk)
    },
    /** Puts another writer's barcode on an item. */
    async keyItem(pk: string, data: string) {
      await change(() => keyItem(pool, pk, data))
    },
    /** The stock items a request or someone in InvenTree made, not the seeds, with the key hash each carries. */
    async items() {
      const result = await pool.query(
        'SELECT pk, part, location, quantity, barcode_hash FROM fake_stock WHERE pk >= $1 ORDER BY pk',
        [FIRST_PKS.stock],
      )
      return result.rows as {
        pk: string
        part: string
        location: string | null
        quantity: string
        barcode_hash: string
      }[]
    },
  }
}

/** Seed rows for the fake's Match reads; PKs are explicit so tests can name them. */
export interface MatchFakeRecords {
  parts?: {
    pk: number
    name: string
    ipn?: string | null
    description?: string
    category?: number | null
    image?: string | null
    active?: boolean
    variant_of?: number | null
    link?: string | null
  }[]
  manufacturerParts?: {
    pk: number
    part: number
    mpn: string | null
    manufacturer: number
    manufacturer_name: string
  }[]
  supplierParts?: {
    pk: number
    part: number
    sku: string
    supplier: number
    supplier_name: string
  }[]
  stock?: {
    pk: number
    part: number
    batch?: string | null
    quantity: string
    tags?: string[]
    location?: number | null
  }[]
  parameters?: {
    pk: number
    model_type: string
    model_id: number
    template: number
    data: string
  }[]
  attachments?: {
    pk: number
    model_type: string
    model_id: number
    attachment?: string | null
    link?: string | null
    comment?: string | null
    upload_date?: string
  }[]
  categories?: { pk: number; name: string; parent?: number | null }[]
  categoryParameters?: {
    pk: number
    category: number
    template: number
    default_value?: string | null
  }[]
}

/** The first PK each kind of seed may not have, since a create could be given it. */
const SEED_LIMITS: Record<keyof MatchFakeRecords | keyof CatalogueRecords, number> = {
  parts: FIRST_PKS.part,
  manufacturerParts: FIRST_PKS.supported,
  supplierParts: FIRST_PKS.supported,
  parameters: FIRST_PKS.supported,
  stock: FIRST_PKS.stock,
  attachments: FIRST_PKS.attachment,
  categories: FIRST_PKS.catalogue,
  categoryParameters: FIRST_PKS.catalogue,
  templates: FIRST_PKS.catalogue,
  // No create makes one.
  selectionEntries: Infinity,
  companies: FIRST_PKS.catalogue,
}

function checkSeeds(records: MatchFakeRecords | CatalogueRecords) {
  for (const [kind, rows] of Object.entries(records) as [
    keyof typeof SEED_LIMITS,
    { pk: number }[] | undefined,
  ][]) {
    const taken = rows?.find((row) => row.pk >= SEED_LIMITS[kind])
    if (taken) {
      throw new Error(`fake_seed_pk_generated:${kind}:${taken.pk}`)
    }
  }
}

async function seedMatchFake(pool: Pool, records: MatchFakeRecords) {
  await transaction(pool, async (client) => {
    for (const { ipn, ...row } of records.parts ?? []) {
      await insertRecord(client, 'fake_part', { ...row, ipn: ipn ?? '' })
    }
    for (const row of records.manufacturerParts ?? []) {
      await insertRecord(client, 'fake_manufacturer_part', row)
    }
    for (const row of records.supplierParts ?? []) {
      await insertRecord(client, 'fake_supplier_part', row)
    }
    for (const { batch, ...row } of records.stock ?? []) {
      // InvenTree can hold an item with no creation date, which a seed doesn't say.
      const details = batch ? { batch } : {}
      await insertRecord(client, 'fake_stock', { ...row, details, created: null })
    }
    for (const { model_type: model, ...row } of records.parameters ?? []) {
      const modelType = model === 'part.part' ? 'part' : model
      await insertRecord(client, 'fake_parameter', { ...row, model_type: modelType })
    }
    for (const { comment, ...row } of records.attachments ?? []) {
      await insertRecord(client, 'fake_attachment', { ...row, comment: comment ?? '' })
    }
    for (const row of records.categories ?? []) {
      await insertRecord(client, 'fake_category', row)
    }
    for (const { default_value: value, ...row } of records.categoryParameters ?? []) {
      await insertRecord(client, 'fake_category_parameter', { ...row, default_value: value ?? '' })
    }
  })
}

/** Refuses a company part list of a Part that isn't purchaseable, as `choiceRefusal` does. */
async function requirePartChoice(pool: Pool, url: URL) {
  const part = url.searchParams.get('part')
  if (url.pathname.startsWith('/api/company/part/') && part && /^[1-9][0-9]*$/.test(part)) {
    if (await unpurchaseablePart(pool, part)) {
      throw new FakeBadRequest()
    }
  }
}

/** A seeded single record, or null for any other. */
async function matchRecord(pool: Pool, url: string) {
  const part = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(url)
  const category = /^\/api\/part\/category\/([1-9][0-9]*)\/$/.exec(url)
  if (!part && !category) {
    return null
  }
  const table = part ? 'fake_part' : 'fake_category'
  const { rows } = await pool.query(`SELECT * FROM ${table} WHERE pk = $1`, [
    (part ?? category)![1],
  ])
  const row = rows[0] as Record<string, unknown> | undefined
  if (!row) {
    return null
  }
  if (part) {
    // `part_read.json` has the flag, which a list's Part here leaves out.
    const unpurchaseable = await unpurchaseablePart(pool, String(row.pk))
    return { ...fullPart(row), purchaseable: !unpurchaseable }
  }
  const path = await categoryPath(pool, String(row.pk))
  return {
    pk: Number(row.pk),
    name: row.name,
    description: '',
    parent: row.parent === null ? null : Number(row.parent),
    pathstring: path.map(({ name }) => name).join('/'),
    structural: false,
  }
}

/**
 * What `owned-fake` answers: Match's list reads, seeded single records, and the few reads a
 * connection test and an unseeded Part or location get. It answers no write.
 */
async function answerRead(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
) {
  const logged = await pool.query<{ fault: string }>(
    `INSERT INTO fake_request (method, path, body) VALUES ($1, $2, $3)
     RETURNING (SELECT fault FROM fake_control WHERE id = 1) AS fault`,
    [request.method, request.url, bytes],
  )
  const fault = logged.rows[0]!.fault
  const url = new URL(request.url!, 'http://inventory-fake.invalid')
  if (request.method !== 'GET') {
    reply(response, 404, {})
    return
  }
  if (fault === 'part_not_found' && /^\/api\/part\/[1-9][0-9]*\/$/.test(url.pathname)) {
    reply(response, 404, {})
    return
  }
  let body: unknown
  try {
    body = (await matchRead(pool, url, fault)) ?? existingRead(url)
  } catch (error) {
    if (!(error instanceof FakeBadRequest)) {
      throw error
    }
    reply(response, 400, {})
    return
  }
  if (fault === 'read_unavailable') {
    reply(response, 503, {})
    return
  }
  reply(response, body === null ? 404 : 200, body ?? {})
}

/** A Match list or a seeded record, or null for any other read. */
async function matchRead(pool: Pool, url: URL, fault: string) {
  const path = url.pathname + url.search
  if (path === CONNECTION_PROBE) {
    return null
  }
  await requirePartChoice(pool, url)
  return listsMatch(url.pathname)
    ? matchList(pool, url.pathname, url.searchParams, fault)
    : matchRecord(pool, path)
}

/** The Part list a connection test reads. */
const CONNECTION_PROBE = '/api/part/?limit=1'

/** The reads answered without a seed: the version, the connection test's Part, and any PK. */
function existingRead({ pathname, search, searchParams }: URL) {
  if (pathname === '/api/') {
    return { server: 'InvenTree', version: '0.17.10', apiVersion: 300 }
  }
  if (pathname + search === CONNECTION_PROBE) {
    const results = [{ pk: 29, name: 'Existing Part 29' }]
    return { count: 1, next: null, previous: null, results }
  }
  const match = /^\/api\/(part|stock\/location)\/([1-9][0-9]*)\/$/.exec(pathname)
  if (!match) {
    return null
  }
  // A Part's tags are in its reply only when asked for.
  const tags = match[1] === 'part' && searchParams.get('tags') === 'true' ? { tags: [] } : {}
  return { pk: match[2], ...tags }
}
