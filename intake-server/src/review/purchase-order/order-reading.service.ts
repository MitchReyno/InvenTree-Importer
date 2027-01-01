import type { Pool } from 'pg'
import { IntakeError } from '#/errors/intake-error.ts'
import type { MatchListResult } from '#/inventory/match-reads.ts'
import type {
  HeldLine,
  HeldOrder,
  HeldSupplierPart,
  OrderPartFlags,
  OrderReader,
  OrderSettings,
} from '#/inventory/order-reads.ts'
import {
  isOrderNumber,
  orderTag,
  type OrderRead,
  type OrderSetting,
} from '#/inventory/order-requests.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import { LIST_MAX_TIMEOUT_MS, type MatchListOperation } from '#/inventory/transport.ts'
import { eachOf } from '#/review/each-of.ts'
import {
  listIntent,
  listReceipt,
  readJournal,
  recordIntent,
  recordReceipt,
} from '#/review/read-journal.service.ts'
import type {
  CurrentOrder,
  OrderAsk,
  OrderReading,
  OrderRequest,
  ReadOrder,
  ReadPart,
} from './order-facts.ts'

/** A list InvenTree didn't show in full, or a record it didn't: nothing is planned from it. */
class OrderUnread extends IntakeError {
  readonly code = 'order_unread'
}

/** No read takes longer than the transport allows one, whatever is left for all of them. */
const oneRead = (remainingMs: number) => Math.min(remainingMs, LIST_MAX_TIMEOUT_MS)

const PAGE = 100
/** An order's lines, or orders with a similar number, past this many aren't read. */
const MAX_PAGES = 5

const NO_ORDER: OrderReading = {
  settings: null,
  current: { state: 'none' },
  others: [],
  sameNumber: [],
  parts: {},
}

type Paged = Extract<OrderRead | MatchListOperation, { limit: number; offset: number }>

/** The order's reads, each journalled for this preparation before it is sent. */
function journalledReads(
  pool: Pool,
  reader: OrderReader,
  scope: { batchId: string; commandId: string },
  deadline: number,
) {
  const subject = { ...scope, subjectKind: 'purchase_order', subjectId: scope.batchId } as const
  const journal = readJournal(pool, subject, deadline)
  const unread = { kind: 'unavailable', reason: 'transport' } as const

  /** Every row, once each, over as many pages as it takes while the total holds. */
  async function whole<Read extends Paged, Row extends { pk: string }>(
    read: Read,
    send: (page: Read, timeoutMs: number) => Promise<MatchListResult<Row>>,
  ): Promise<Row[]> {
    const rows = new Map<string, Row>()
    let total: number | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const operation = { ...read, offset: page * PAGE }
      const result = await journal.read<MatchListResult<Row>>(
        listIntent(operation),
        (remainingMs) => send(operation, oneRead(remainingMs)),
        listReceipt,
        unread,
      )
      if (result.kind !== 'found' || (total !== undefined && result.count !== total)) {
        break
      }
      total = result.count
      const before = rows.size
      result.rows.forEach((row) => rows.set(row.pk, row))
      if (rows.size !== before + result.rows.length) {
        break
      }
      if (rows.size === total) {
        return [...rows.values()]
      }
      if (!result.rows.length) {
        break
      }
    }
    throw new OrderUnread()
  }

  async function record<T extends { pk: string }>(
    kind: Parameters<typeof recordIntent>[0],
    pk: string,
    send: (timeoutMs: number) => Promise<MatchRecordResult<T>>,
  ): Promise<T | null> {
    const intent = recordIntent(kind, pk)
    const result = await journal.read<MatchRecordResult<T>>(
      intent,
      (remainingMs) => send(oneRead(remainingMs)),
      recordReceipt,
      unread,
    )
    if (result.kind === 'unavailable') {
      throw new OrderUnread()
    }
    return result.kind === 'found' ? result.value : null
  }

  const page = { limit: PAGE, offset: 0 }
  return {
    settled: journal.settled,
    async setting(name: OrderSetting) {
      const result = await journal.read<Awaited<ReturnType<OrderReader['setting']>>>(
        listIntent({ kind: 'get_order_setting', setting: name }),
        (remainingMs) => reader.setting(name, oneRead(remainingMs)),
        (read) =>
          read.kind === 'found'
            ? { outcome: 'found', receipt: { outcome: 'found', value: read.value.value } }
            : {
                outcome: 'unavailable',
                receipt: {
                  outcome: 'unavailable',
                  reason: read.kind === 'unavailable' ? read.reason : read.kind,
                },
              },
        unread,
      )
      if (result.kind !== 'found') {
        throw new OrderUnread()
      }
      return result.value.value
    },
    order: (pk: string): Promise<HeldOrder | null> =>
      record('get_order', pk, (timeoutMs) => reader.order(pk, timeoutMs)),
    tagged: (tag: string): Promise<HeldOrder[]> =>
      whole({ kind: 'list_tagged_orders', tag, ...page }, reader.orders),
    numbered: (supplier: string, search: string): Promise<HeldOrder[]> =>
      whole({ kind: 'search_supplier_orders', supplier, search, ...page }, reader.orders),
    lines: (order: string): Promise<HeldLine[]> =>
      whole({ kind: 'list_order_lines', order, ...page }, reader.lines),
    part: (pk: string) => record('get_part', pk, () => reader.part(pk)),
    supplierParts: (part: string, supplier: string): Promise<HeldSupplierPart[]> =>
      whole({ kind: 'list_supplier_parts', part, supplier, ...page }, reader.supplierParts),
  }
}

type Reads = ReturnType<typeof journalledReads>

/** The order before its lines: a deleted one has none to ask for. */
async function readWithLines(reads: Reads, pk: string): Promise<ReadOrder | null> {
  const order = await reads.order(pk)
  return order && { order, lines: await reads.lines(pk) }
}

async function currentOrder(reads: Reads, ask: OrderAsk, tag: string): Promise<CurrentOrder> {
  if (ask.prior) {
    const held = await readWithLines(reads, ask.prior.pk)
    return held ? { state: 'held', byTag: false, ...held } : { state: 'deleted' }
  }
  const [found, ...more] = await reads.tagged(tag)
  if (!found) {
    return { state: 'none' }
  }
  if (more.length) {
    return { state: 'several', references: [found, ...more].map(({ reference }) => reference) }
  }
  return { state: 'held', byTag: true, order: found, lines: await reads.lines(found.pk) }
}

async function settingsOf(reads: Reads): Promise<OrderSettings> {
  const [autoComplete, convertsCurrency, needsResponsible, defaultCurrency] = await Promise.all([
    reads.setting('PURCHASEORDER_AUTO_COMPLETE'),
    reads.setting('PURCHASEORDER_CONVERT_CURRENCY'),
    reads.setting('PURCHASEORDER_REQUIRE_RESPONSIBLE'),
    reads.setting('INVENTREE_DEFAULT_CURRENCY'),
  ])
  return {
    autoComplete: autoComplete === true,
    convertsCurrency: convertsCurrency === true,
    needsResponsible: needsResponsible === true,
    defaultCurrency: String(defaultCurrency),
  }
}

interface PartReads {
  part(pk: string): Promise<OrderPartFlags | null>
  supplierParts(part: string, supplier: string): Promise<HeldSupplierPart[] | null>
}

/**
 * A Part as an order needs it, or null when InvenTree didn't show it. InvenTree refuses to list the
 * supplier parts of a Part it doesn't buy, so its flags come first.
 */
export async function readPart(
  reads: PartReads,
  pk: string,
  supplier: string | null,
): Promise<ReadPart | null> {
  const part = await reads.part(pk)
  if (!part) {
    return null
  }
  const { virtual, purchaseable } = part
  const supplierParts =
    supplier !== null && purchaseable ? await reads.supplierParts(pk, supplier) : []
  return supplierParts && { virtual, purchaseable, supplierParts }
}

async function readForOrder(
  reads: Reads,
  { ask, lots }: OrderRequest,
  originalSourceKey: string,
): Promise<Omit<OrderReading, 'others'>> {
  const onOrder = lots.filter((lot) => lot.onOrder)
  if (!ask || !onOrder.length) {
    return NO_ORDER
  }
  const settings = await settingsOf(reads)
  const current = await currentOrder(reads, ask, orderTag(originalSourceKey, ask.draftId))
  const { supplierPk } = ask
  const { number } = ask.spec
  // A number InvenTree wouldn't keep is refused later, and may be too long to search for.
  const isNew = current.state === 'none' && supplierPk !== null
  const sameNumber =
    isNew && number !== null && isOrderNumber(number)
      ? await reads.numbered(supplierPk, number)
      : []
  const pks = [...new Set(onOrder.flatMap(({ part }) => part ?? []))]
  const parts = await eachOf(pks, async (pk) => {
    const read = await readPart(reads, pk, supplierPk)
    if (!read) {
      throw new OrderUnread()
    }
    return [pk, read] as const
  })
  return { settings, current, sameNumber, parts: Object.fromEntries(parts) }
}

/**
 * Everything of InvenTree's that this round's order depends on, or null when any of it couldn't be
 * read in full. A batch with no order, and none made before, reads nothing.
 */
export async function readOrder(
  pool: Pool,
  reader: OrderReader | undefined,
  scope: { batchId: string; commandId: string },
  request: OrderRequest,
  originalSourceKey: string,
  deadline: number,
): Promise<OrderReading | null> {
  if (!request.ask && !request.made.length) {
    return NO_ORDER
  }
  if (!reader) {
    return null
  }
  const reads = journalledReads(pool, reader, scope, deadline)
  try {
    const forOrder = await readForOrder(reads, request, originalSourceKey)
    const { current } = forOrder
    const read = current.state === 'held' ? current.order.pk : null
    // A line received on an order since cancelled or replaced may have made the lot's stock too.
    const earlier = request.made.filter(({ pk }) => pk !== read)
    const others = await eachOf(earlier, ({ pk }) => readWithLines(reads, pk))
    return { ...forOrder, others: others.filter((order) => order !== null) }
  } catch (error) {
    if (error instanceof OrderUnread) {
      return null
    }
    throw error
  } finally {
    await reads.settled()
  }
}
