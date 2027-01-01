import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { recordGone, type GoneModel } from '#/execution/response.ts'
import { LIST_BODY_MAX_BYTES } from '#/inventory/match-reads.ts'
import {
  heldLineOf,
  heldOrderOf,
  linePageOf,
  orderPageOf,
  partFlagsOf,
  settingOf,
  type OrderPage,
} from '#/inventory/order-replies.ts'
import type { OrderRead, OrderSetting } from '#/inventory/order-requests.ts'
import type { inventoryTransport } from '#/inventory/transport.ts'
import type { SupportedJournalContext, SupportedRecovery } from './effects-journal.service.ts'
import { performSupportedRequest } from './effects-request.service.ts'
import type { EffectStep } from './effects-step.ts'
import { classifyScan } from './stock-scan.ts'

/** One step of a run, and what it is applied with. */
export interface OrderWork<Step extends EffectStep = EffectStep> {
  deps: ApplyDependencies
  context: SupportedJournalContext
  transport: ReturnType<typeof inventoryTransport>
  step: Step
  recovery: SupportedRecovery | undefined
}

/** Whether a read plans a write, or checks one that was sent. */
type ReadPurpose = 'read' | 'verify'

/** A record a read asked for. `gone` when InvenTree says it was deleted, else why it has no value. */
export interface RecordReply<Value> {
  intentId: string
  gone: boolean
  value: Value | null
}

/** Every matching row, with the page read last. */
export interface FoundRows<Row> {
  intentId: string
  rows: Row[]
}

const PAGE = 100
const MAX_PAGES = 5

/**
 * What a step asks InvenTree of its order. `when` says at which point of the step a read is made, so
 * no two reads of one attempt are the same request.
 */
export function orderRequests({ deps, context, transport, step, recovery }: OrderWork) {
  const { plan } = context

  const ask = (
    purpose: ReadPurpose,
    specification: Record<string, string>,
    send: () => Promise<Response>,
    maxBytes?: number,
  ) =>
    performSupportedRequest(deps, context, step, purpose, specification, send, recovery, maxBytes)

  async function record<Value>(
    model: GoneModel,
    read: (bytes: Buffer) => Value | null,
    ...request: Parameters<typeof ask>
  ): Promise<RecordReply<Value> | null> {
    const reply = await ask(...request)
    return (
      reply && {
        intentId: reply.intentId,
        gone: recordGone(reply.status, reply.bytes, model),
        value: reply.status === 200 ? read(reply.bytes) : null,
      }
    )
  }

  /** Null when a page couldn't be read, or the list changed between pages. */
  async function whole<Row extends { pk: string }>(
    operation: Extract<OrderRead, { limit: number }>,
    when: string,
    read: (bytes: Buffer) => OrderPage<Row> | null,
  ): Promise<FoundRows<Row> | null> {
    const rows = new Map<string, Row>()
    let total: number | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const wanted = { ...operation, offset: page * PAGE }
      const reply = await ask(
        'read',
        { ...wanted, limit: String(PAGE), offset: String(wanted.offset), step: when },
        () => transport.readOrders(plan, wanted),
        LIST_BODY_MAX_BYTES,
      )
      const listed = reply?.status === 200 ? read(reply.bytes) : null
      if (!listed || (total !== undefined && listed.count !== total)) {
        return null
      }
      total = listed.count
      const before = rows.size
      listed.rows.forEach((row) => rows.set(row.pk, row))
      if (rows.size !== before + listed.rows.length) {
        return null
      }
      if (rows.size === total) {
        return { intentId: reply!.intentId, rows: [...rows.values()] }
      }
      if (!listed.rows.length) {
        return null
      }
    }
    return null
  }

  return {
    order: (pk: string, when: string, purpose: ReadPurpose = 'read') =>
      record(
        'PurchaseOrder',
        (bytes) => heldOrderOf(bytes, pk),
        purpose,
        { kind: 'get_order', step: when, pk },
        () => transport.readOrders(plan, { kind: 'get_order', pk }),
      ),
    line: (order: string, pk: string, when: string, purpose: ReadPurpose = 'read') =>
      record(
        'PurchaseOrderLineItem',
        (bytes) => heldLineOf(bytes, { pk, order }),
        purpose,
        { kind: 'create_order_line', step: when, order, pk },
        () => transport.readSupported(plan, 'create_order_line', pk),
      ),
    tagged: (tag: string, when: string) =>
      whole({ kind: 'list_tagged_orders', tag, limit: PAGE, offset: 0 }, when, (bytes) =>
        orderPageOf(bytes, PAGE),
      ),
    lines: (order: string, when: string) =>
      whole({ kind: 'list_order_lines', order, limit: PAGE, offset: 0 }, when, (bytes) =>
        linePageOf(bytes, PAGE, order),
      ),
    async setting(setting: OrderSetting, when: string) {
      const operation = { kind: 'get_order_setting', setting } as const
      const reply = await ask('read', { ...operation, step: when }, () =>
        transport.readOrders(plan, operation),
      )
      const value = reply?.status === 200 ? settingOf(reply.bytes, setting) : null
      return value === null ? null : { intentId: reply!.intentId, value }
    },
    part: (pk: string, when: string) =>
      record(
        'Part',
        (bytes) => partFlagsOf(bytes, pk),
        'read',
        { kind: 'get_part', step: when, pk },
        () => transport.read(plan, { kind: 'get_part', pk }),
      ),
    /** The item a check of a sent receive found by its key. */
    async item(pk: string, when: string) {
      const reply = await ask('verify', { kind: 'create_stock', step: when, pk }, () =>
        transport.readSupported(plan, 'create_stock', pk),
      )
      return reply?.status === 200 ? { intentId: reply.intentId, bytes: reply.bytes } : null
    },
    async scan(barcode: string, when: string) {
      const reply = await ask('verify', { kind: 'scan_key', step: when, barcode }, () =>
        transport.scanOwnKey(plan, { barcode }),
      )
      return (
        reply && {
          intentId: reply.intentId,
          outcome: classifyScan(reply.status, reply.bytes, barcode),
        }
      )
    },
  }
}
