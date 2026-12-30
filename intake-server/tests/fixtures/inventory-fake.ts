import { effectsFakeRequest, initializeEffectsFake } from './effects-fake.ts'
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
  inventreeFakeRequest,
  detailReadFault,
  deleteOwnRecord,
  changeOwnRecord,
  ownRecordExists,
  type OwnRecordModel,
} from './inventree-1.5.0-fake.ts'
import { deleteCatalogueRecord } from './inventree-1.5.0-catalogue-delete.ts'
import {
  categoryPath,
  renameCatalogueRecord,
  seedCatalogue,
  setCompanyRoles,
  type CatalogueModel,
  type CatalogueRecords,
} from './inventree-1.5.0-catalogue-fake.ts'
import { answerFifth, inTurn } from './inventree-1.5.0-fifth-fake.ts'
import { editParameter } from './inventree-1.5.0-parameters.ts'
import { initializeFifthFake, lockPart, setPurchaseable } from './inventree-1.5.0-records.ts'
import { FIRST_PKS, notFound, type FakeBehaviour } from './inventree-1.5.0-shared.ts'
import {
  commitDeferredTags,
  dropDeferredTags,
  holdTag,
  itemTags,
  tagItem,
} from './inventree-1.5.0-stock-details.ts'
import { deleteNote, editNote, storedNotes } from './inventree-1.7.8-notes.ts'
import { receiveByHand, type HandReceipt } from './inventree-1.7.8-receive.ts'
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
} from './inventree-1.7.8-orders.ts'
import { attachmentFakeRequest, initializeAttachmentFake } from './attachment-fake.ts'
import {
  FakeBadRequest,
  fullPart,
  unpurchaseablePart,
  listsMatch,
  matchList,
  UNDEFINED_TABLE,
} from './inventory-match-lists.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'

/** Owned persistent HTTP fake. PG, not a JS map, owns requests, faults and stock.
 * Restart the listener with the same pool to retain ALL receipts and effects.
 */
export async function inventoryFake(
  pool: Pool,
  port = 0,
  names = false,
  media = false,
  effects = false,
  initialize = true,
  /** `loopbacks` also answers on `[::1]`, the listener a retained `[::1]` origin names; only loopback. */
  host: '127.0.0.1' | 'loopbacks' = '127.0.0.1',
  /**
   * `inventree-1.5.0` answers as the recorded server for `/4`, and `inventree-1.5.0-fifth` for
   * `/5` as well; both need `effects`.
   */
  behaviour: FakeBehaviour = 'owned-fake',
) {
  const inventree = behaviour !== 'owned-fake'
  const fifth = behaviour === 'inventree-1.5.0-fifth'
  if (inventree && !effects) {
    throw new Error('inventree_fake_needs_effects')
  }
  if (initialize) {
    await pool.query(`CREATE TABLE IF NOT EXISTS fake_request (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,method text NOT NULL,path text NOT NULL,body bytea NOT NULL);
      CREATE TABLE IF NOT EXISTS fake_stock (pk bigint GENERATED ALWAYS AS IDENTITY (START WITH ${FIRST_PKS.stock}) PRIMARY KEY,request_id bigint NOT NULL REFERENCES fake_request(id),part text NOT NULL,location text,quantity text NOT NULL,barcode text NOT NULL);
      CREATE TABLE IF NOT EXISTS fake_control (id integer PRIMARY KEY CHECK (id=1),fault text NOT NULL);
      INSERT INTO fake_control VALUES (1,'none') ON CONFLICT DO NOTHING;`)
    await initializeMatchFake(pool)
    if (effects) {
      await initializeEffectsFake(pool)
    }
    if (media) {
      await initializeAttachmentFake(pool)
    }
    if (inventree) {
      await initializeInventreeFake(pool)
    }
    if (fifth) {
      await initializeFifthFake(pool)
    }
  }
  /** Under `/5`, a test's change takes its turn among the requests. */
  const change = <T>(work: () => Promise<T>) => (fifth ? inTurn(pool, work) : work())
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const bytes = Buffer.concat(chunks)
      if (fifth) {
        await inTurn(pool, () => answerFifth(pool, request, response, bytes))
        return
      }
      const { row, fault, stock } = await transaction(pool, async (client) => {
        const row = (
          await client.query(
            'INSERT INTO fake_request(method,path,body) VALUES ($1,$2,$3) RETURNING id',
            [request.method, request.url, bytes],
          )
        ).rows[0]
        const fault = (await client.query('SELECT fault FROM fake_control WHERE id=1')).rows[0]
          .fault
        let stock
        const ownedFakeStock =
          !inventree && request.method === 'POST' && request.url === '/api/stock/'
        if (ownedFakeStock && fault !== 'redirect') {
          const value = JSON.parse(bytes.toString())
          stock = (
            await client.query(
              'INSERT INTO fake_stock(request_id,part,location,quantity,barcode) VALUES ($1,$2,$3,$4,$5) RETURNING *',
              [row.id, value.part, value.location, value.quantity, value.barcode],
            )
          ).rows[0]
        }
        return { row, fault, stock }
      })
      if (detailReadFault(request, response, fault)) {
        return
      }
      const answered =
        inventree && (await inventreeFakeRequest(pool, request, response, bytes, fault, row.id))
      if (answered) {
        return
      }
      if (request.method === 'GET' && (await matchFakeRequest(pool, request, response, fault))) {
        return
      }
      if (
        effects &&
        (await effectsFakeRequest(pool, request, response, bytes, fault, row.id, behaviour))
      ) {
        return
      }
      if (media && (await attachmentFakeRequest(pool, request, response, bytes, fault))) {
        return
      }
      void row
      response.setHeader('content-type', 'application/json')
      if (request.method === 'GET') {
        if (fault === 'read_unavailable') {
          response.writeHead(503).end('{}')
          return
        }
        if (fault === 'hold_reads') {
          while (
            (await pool.query('SELECT fault FROM fake_control WHERE id=1')).rows[0].fault ===
              'hold_reads' &&
            !response.destroyed
          ) {
            await new Promise((resolve) => setTimeout(resolve, 25))
          }
        }
        if (request.url === '/api/') {
          response.end(JSON.stringify({ server: 'InvenTree', version: '0.17.10', apiVersion: 300 }))
          return
        }
        if (request.url === '/api/part/?limit=1') {
          response.end(
            JSON.stringify({
              count: 1,
              next: null,
              previous: null,
              results: [{ pk: 29, name: 'Existing Part 29' }],
            }),
          )
          return
        }
        const stockMatch = /^\/api\/stock\/([1-9][0-9]*)\/$/.exec(request.url!)
        if (stockMatch) {
          const stored = (
            await pool.query(
              'SELECT pk,part,location,quantity,barcode FROM fake_stock WHERE pk=$1',
              [stockMatch[1]],
            )
          ).rows[0]
          if (!stored) {
            notFound(response, 'StockItem')
            return
          }
          response.end(JSON.stringify(stored))
          return
        }
        const url = new URL(request.url!, 'http://inventory-fake.invalid')
        const match = /^\/api\/(part|stock\/location)\/([1-9][0-9]*)\/$/.exec(url.pathname)
        if (!match) {
          response.writeHead(404).end('{}')
          return
        }
        const name = match[1] === 'part' ? `Existing Part ${match[2]}` : `Location ${match[2]}`
        // Existing fake Parts carry no tags; the optional field appears only with ?tags=true.
        const tags =
          match[1] === 'part' && url.searchParams.get('tags') === 'true' ? { tags: [] } : {}
        response.end(JSON.stringify({ pk: match[2], ...(names ? { name } : {}), ...tags }))
        return
      }
      if (fault === 'redirect') {
        response.writeHead(307, { location: '/forbidden-redirect-sink' }).end()
        return
      }
      if (fault === 'drop_response') {
        response.destroy()
        return
      }
      if (fault === 'hold_response') {
        while (
          (await pool.query('SELECT fault FROM fake_control WHERE id=1')).rows[0].fault ===
            'hold_response' &&
          !response.destroyed
        )
          await new Promise((resolve) => setTimeout(resolve, 25))
      }
      response.statusCode = 201
      if (fault === 'stock_multiple') {
        response.end(JSON.stringify([{ pk: stock.pk }, { pk: '7777' }]))
        return
      }
      response.end(
        JSON.stringify(
          fault === 'malformed'
            ? { pk: stock.pk }
            : {
                pk: stock.pk,
                part: stock.part,
                location: stock.location,
                quantity: stock.quantity,
                barcode: stock.barcode,
              },
        ),
      )
    })().catch(() => {
      if (!response.destroyed) response.writeHead(500).end('{}')
    })
  }
  const server = createServer(handle)
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fake_listener_missing')
  // The same fake on the IPv6 loopback, never a wildcard address another host could reach.
  const servers = [server]
  if (host === 'loopbacks') {
    const ipv6 = createServer(handle)
    await new Promise<void>((resolve) => ipv6.listen(address.port, '::1', resolve))
    servers.push(ipv6)
  }
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    async close() {
      // Safe to call again, such as after a test stopped the fake to fail a read.
      for (const each of servers.filter((server) => server.listening)) {
        each.closeAllConnections()
        await new Promise<void>((resolve, reject) =>
          each.close((error) => (error ? reject(error) : resolve())),
        )
      }
    },
    async fault(value: string) {
      if (fifth && value.startsWith('hold_')) {
        // A held request would keep the requests behind it waiting for their turn.
        throw new Error('fake_unmodelled_hold')
      }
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
      if (fifth) {
        checkSeeds(records)
      }
      await change(() => seedMatchFake(pool, records))
    },
    /** Inserts templates and companies InvenTree already holds, for the `/5` behaviour. */
    async seedCatalogue(records: CatalogueRecords) {
      checkSeeds(records)
      await change(() => transaction(pool, (client) => seedCatalogue(client, records)))
    },
    async stocks() {
      return (
        await pool.query('SELECT pk,part,location,quantity,barcode FROM fake_stock ORDER BY pk')
      ).rows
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
    /** The notes the `/5` behaviour holds, read without a request. */
    async notes(model: 'stockitem' | 'purchaseorder' = 'stockitem') {
      return change(() => storedNotes(pool, model))
    },

    /** The purchase orders the `/5` behaviour holds, with their lines, read without a request. */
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

    /** Has another record hold a tag, whose spelling the `/5` behaviour then keeps. */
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
    /** Gives a Part a default location, for the InvenTree 1.5.0 behaviours. */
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
        fifth && model === 'company'
          ? deleteCatalogueRecord(pool, model, pk)
          : deleteOwnRecord(pool, model, pk),
      )
    },
    /** Deletes a category, template, category link or company, for the `/5` behaviour. */
    async deleteCatalogue(model: CatalogueModel, pk: string) {
      await change(() => deleteCatalogueRecord(pool, model, pk))
    },
    /** Renames a category, template or company, for the `/5` behaviour. */
    async renameCatalogue(model: 'category' | 'template' | 'company', pk: string, name: string) {
      await change(() => renameCatalogueRecord(pool, model, pk, name))
    },
    /** Changes a seeded company's roles, for the `/5` behaviour. */
    async setCompanyRoles(pk: string, roles: { manufacturer: boolean; supplier: boolean }) {
      await change(() => setCompanyRoles(pool, pk, roles))
    },
    /** Locks or unlocks a Part, for the `/5` behaviour. */
    async lockPart(pk: string, locked = true) {
      await change(() => lockPart(pool, pk, locked))
    },
    /** Changes whether a Part can be bought: its detail and its company part lists follow. */
    async setPurchaseable(pk: string, purchaseable: boolean) {
      await change(() => setPurchaseable(pool, pk, purchaseable))
    },
    /** Edits an attachment's comment or a parameter's value. */
    async changeOwnRecord(model: 'attachment' | 'parameter', pk: string) {
      const parameter = fifth && model === 'parameter'
      await change(() => (parameter ? editParameter(pool, pk) : changeOwnRecord(pool, model, pk)))
    },
    async ownRecordExists(model: OwnRecordModel, pk: string) {
      return ownRecordExists(pool, model, pk)
    },
    /** Puts another writer's barcode on an item. */
    async keyItem(pk: string, data: string) {
      await change(() => keyItem(pool, pk, data))
    },
    /** Stock items under the InvenTree 1.5.0 behaviour, with the key hash each carries. */
    async items() {
      const result = await pool.query(
        'SELECT pk, part, location, quantity, barcode_hash FROM fake_stock ORDER BY pk',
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
  companies: FIRST_PKS.record,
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

async function initializeMatchFake(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fake_match_part (
      pk bigint PRIMARY KEY,
      name text NOT NULL,
      ipn text,
      description text NOT NULL DEFAULT '',
      category bigint,
      image text,
      active boolean NOT NULL DEFAULT true,
      variant_of bigint
    );
    ALTER TABLE fake_match_part ADD COLUMN IF NOT EXISTS link text;
    CREATE TABLE IF NOT EXISTS fake_unpurchaseable_part (pk bigint PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS fake_match_manufacturer_part (
      pk bigint PRIMARY KEY,
      part bigint NOT NULL,
      mpn text,
      manufacturer bigint NOT NULL,
      manufacturer_name text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fake_match_supplier_part (
      pk bigint PRIMARY KEY,
      part bigint NOT NULL,
      sku text NOT NULL,
      supplier bigint NOT NULL,
      supplier_name text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fake_match_stock (
      pk bigint PRIMARY KEY,
      part bigint NOT NULL,
      batch text,
      quantity text NOT NULL,
      tags text[] NOT NULL DEFAULT '{}',
      location bigint
    );
    CREATE TABLE IF NOT EXISTS fake_match_parameter (
      pk bigint PRIMARY KEY,
      model_type text NOT NULL,
      model_id bigint NOT NULL,
      template bigint NOT NULL,
      data text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fake_match_attachment (
      pk bigint PRIMARY KEY,
      model_type text NOT NULL,
      model_id bigint NOT NULL,
      attachment text,
      link text,
      comment text,
      upload_date timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS fake_match_category (
      pk bigint PRIMARY KEY,
      name text NOT NULL,
      parent bigint
    );
    CREATE TABLE IF NOT EXISTS fake_match_category_parameter (
      pk bigint PRIMARY KEY,
      category bigint NOT NULL,
      template bigint NOT NULL,
      default_value text
    );`)
}

async function seedMatchFake(pool: Pool, records: MatchFakeRecords) {
  await transaction(pool, async (client) => {
    for (const part of records.parts ?? []) {
      await client.query(
        `INSERT INTO fake_match_part
           (pk, name, ipn, description, category, image, active, variant_of, link)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          part.pk,
          part.name,
          part.ipn ?? null,
          part.description ?? '',
          part.category ?? null,
          part.image ?? null,
          part.active ?? true,
          part.variant_of ?? null,
          part.link ?? null,
        ],
      )
    }
    for (const row of records.manufacturerParts ?? []) {
      await client.query(
        `INSERT INTO fake_match_manufacturer_part (pk, part, mpn, manufacturer, manufacturer_name)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.pk, row.part, row.mpn, row.manufacturer, row.manufacturer_name],
      )
    }
    for (const row of records.supplierParts ?? []) {
      await client.query(
        `INSERT INTO fake_match_supplier_part (pk, part, sku, supplier, supplier_name)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.pk, row.part, row.sku, row.supplier, row.supplier_name],
      )
    }
    for (const row of records.stock ?? []) {
      await client.query(
        `INSERT INTO fake_match_stock (pk, part, batch, quantity, tags, location)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [row.pk, row.part, row.batch ?? null, row.quantity, row.tags ?? [], row.location ?? null],
      )
    }
    for (const row of records.parameters ?? []) {
      await client.query(
        `INSERT INTO fake_match_parameter (pk, model_type, model_id, template, data)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.pk, row.model_type, row.model_id, row.template, row.data],
      )
    }
    for (const row of records.attachments ?? []) {
      await client.query(
        `INSERT INTO fake_match_attachment
           (pk, model_type, model_id, attachment, link, comment, upload_date)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()))`,
        [
          row.pk,
          row.model_type,
          row.model_id,
          row.attachment ?? null,
          row.link ?? null,
          row.comment ?? '',
          row.upload_date ?? null,
        ],
      )
    }
    for (const row of records.categories ?? []) {
      await client.query('INSERT INTO fake_match_category (pk, name, parent) VALUES ($1, $2, $3)', [
        row.pk,
        row.name,
        row.parent ?? null,
      ])
    }
    for (const row of records.categoryParameters ?? []) {
      await client.query(
        `INSERT INTO fake_match_category_parameter (pk, category, template, default_value)
         VALUES ($1, $2, $3, $4)`,
        [row.pk, row.category, row.template, row.default_value ?? ''],
      )
    }
  })
}

/** Refuses a company part list of a Part that isn't purchaseable, as `choiceRefusal` does for `/5`. */
async function requirePartChoice(pool: Pool, url: URL) {
  const part = url.searchParams.get('part')
  if (url.pathname.startsWith('/api/company/part/') && part && /^[1-9][0-9]*$/.test(part)) {
    if (await unpurchaseablePart(pool, part)) {
      throw new FakeBadRequest()
    }
  }
}

/** A seeded single record, or null so the existing routes keep answering unseeded ones. */
async function matchRecord(pool: Pool, url: string) {
  const part = /^\/api\/part\/([1-9][0-9]*)\/$/.exec(url)
  const category = /^\/api\/part\/category\/([1-9][0-9]*)\/$/.exec(url)
  if (!part && !category) {
    return null
  }
  const table = part ? 'fake_match_part' : 'fake_match_category'
  let row: Record<string, unknown> | undefined
  try {
    row = (await pool.query(`SELECT * FROM ${table} WHERE pk = $1`, [(part ?? category)![1]]))
      .rows[0]
  } catch (error) {
    if ((error as { code?: string }).code !== UNDEFINED_TABLE) {
      throw error
    }
    return null
  }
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
 * Match's list reads and seeded single records. The `?limit=1` probe and every other route keep
 * their existing answers.
 */
async function matchFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  fault: string,
): Promise<boolean> {
  if (request.url === '/api/part/?limit=1') {
    return false
  }
  const url = new URL(request.url ?? '/', 'http://inventory-fake.invalid')
  if (fault === 'part_not_found' && /^\/api\/part\/[1-9][0-9]*\/$/.test(url.pathname)) {
    response.writeHead(404, { 'content-type': 'application/json' }).end('{}')
    return true
  }
  const listed = listsMatch(url.pathname)
  let body: unknown
  try {
    await requirePartChoice(pool, url)
    body = listed
      ? await matchList(pool, url.pathname, url.searchParams, fault)
      : await matchRecord(pool, request.url ?? '/')
  } catch (error) {
    if (!(error instanceof FakeBadRequest)) {
      throw error
    }
    response.writeHead(400, { 'content-type': 'application/json' }).end('{}')
    return true
  }
  if (body === null) {
    return false
  }
  if (fault === 'read_unavailable') {
    response.writeHead(503, { 'content-type': 'application/json' }).end('{}')
    return true
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  return true
}
