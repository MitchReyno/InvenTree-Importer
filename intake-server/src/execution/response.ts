import { strictJson } from '@invimport/contracts/json'
import { clock } from '#/time/clock.ts'
import { transferTimeoutMs } from '#/inventory/transport.ts'
import { pk, type StockOperation } from './plan.ts'

const MAX_BODY_BYTES = 20 * 1024 * 1024 + 8192

/** A reply's body, read whole. Its time follows from the most it may hold. */
export async function inventoryBody(
  response: Response,
  maxBytes = 65536,
  timeoutMs = transferTimeoutMs(maxBytes),
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_BODY_BYTES) {
    throw new Error('inventory_body_policy_invalid')
  }
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > transferTimeoutMs(MAX_BODY_BYTES)
  ) {
    throw new Error('inventory_body_policy_invalid')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return Buffer.alloc(0)
  }
  const chunks: Uint8Array[] = []
  let length = 0
  let timedOut = false
  const cancelTimer = clock.after(timeoutMs, () => {
    timedOut = true
    void reader.cancel().catch(() => undefined)
  })
  try {
    for (;;) {
      const next = await reader.read()
      if (timedOut) {
        throw new Error('inventory_body_timeout')
      }
      if (next.done) {
        break
      }
      length += next.value.byteLength
      if (length > maxBytes) {
        throw new Error('inventory_body_limit')
      }
      chunks.push(next.value)
    }
    return Buffer.concat(chunks)
  } finally {
    cancelTimer()
    // Not awaited: a cancel that never settles must not hold the read open.
    void reader.cancel().catch(() => undefined)
  }
}

export function responseObject(bytes: Buffer): Record<string, unknown> {
  const value = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('inventory_response_invalid')
  }
  return value as Record<string, unknown>
}

const REFUSED_FIELD = /^[a-z_]{1,64}$/
/** InvenTree's headings for a rule over several fields: a serializer's own, and its model's. */
const NO_ONE_FIELD: ReadonlySet<string> = new Set(['non_field_errors', '__all__'])
/** The most `SupportedEffectResult.refused_fields` holds. */
const MAX_REFUSED_FIELDS = 8

/**
 * The fields a 400 names, as InvenTree 1.5.0 answers one: `{"units": ["Invalid physical unit"]}`
 * (`template_create_units_invalid.json`). Empty when the reply can't be read or names none.
 */
export function refusedFields(bytes: Buffer | null): string[] {
  try {
    return Object.keys(responseObject(bytes ?? Buffer.alloc(0)))
      .filter((field) => REFUSED_FIELD.test(field) && !NO_ONE_FIELD.has(field))
      .slice(0, MAX_REFUSED_FIELDS)
  } catch {
    return []
  }
}

/** The records apply reads to learn whether InvenTree deleted them. */
export type GoneModel =
  | 'StockItem'
  | 'Part'
  | 'Attachment'
  | 'Parameter'
  | 'ManufacturerPart'
  | 'SupplierPart'
  | 'StockLocation'
  | 'Company'
  | 'PartCategory'
  | 'ParameterTemplate'
  | 'PartCategoryParameterTemplate'
  | 'Note'
  | 'PurchaseOrder'
  | 'PurchaseOrderLineItem'

/**
 * Whether a read says its record was deleted: exactly the 404 InvenTree 1.5.0 answers for one
 * (`stock_read_deleted.json`, `part_read_deleted.json`, `attachment_read_deleted.json`; the
 * others are read from its source, not recorded). Any other 404, such as the unknown-route
 * one, a proxy's page or another model's, leaves the record's state unknown.
 */
export function recordGone(status: number, bytes: Buffer, model: GoneModel) {
  if (status !== 404) {
    return false
  }
  let body: Record<string, unknown>
  try {
    body = responseObject(bytes)
  } catch {
    return false
  }
  const keys = Object.keys(body)
  return (
    keys.length === 1 &&
    keys[0] === 'detail' &&
    body.detail === `No ${model} matches the given query.`
  )
}

export function responsePk(value: unknown): string {
  const result = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  pk(result)
  return result
}

export function stockMatches(value: Record<string, unknown>, operation: StockOperation): boolean {
  return (
    responsePk(value.part) === operation.part &&
    (value.location === null ? null : responsePk(value.location)) === operation.location &&
    value.quantity === operation.quantity &&
    value.barcode === operation.barcode
  )
}
