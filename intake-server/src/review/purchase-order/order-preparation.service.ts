import type { PoolClient } from 'pg'
import type { ManualIssueDto } from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { sha256, verifyBytes } from '#/db/authority.ts'
import type { ManualMaterial } from '#/review/model.ts'
import {
  insertOrderReading,
  selectOrderReading,
} from '#/review/preparation/preparations.repository.ts'
import type { LotNumbers, OrderInput, OrderReading } from './order-facts.ts'
import { refusal } from './order-messages.ts'
import { orderNumbers } from './order-numbers.service.ts'
import { orderRound, type OrderRound, type RequestScope } from './order-request.service.ts'

/** The most the reading table keeps. */
export const MAX_ORDER_READING_BYTES = 1048576

export interface AskedRound extends OrderRound {
  numbers: Record<string, LotNumbers>
}

interface AskedScope extends RequestScope {
  material: RequestScope['material'] & Pick<ManualMaterial, 'partChanges'>
}

/** What the batch asks of an order as it stands now, with its lots' numbers, or null for nothing. */
export async function askedRound(
  client: PoolClient,
  claims: Parameters<typeof orderRound>[1],
  scope: AskedScope,
): Promise<AskedRound | null> {
  const round = await orderRound(client, claims, scope)
  if (!round) {
    return null
  }
  const { snapshot, parts, material } = scope
  const numbers = round.issues.length
    ? {}
    : await orderNumbers(client, round.request, snapshot, parts, material.partChanges)
  return { ...round, numbers }
}

/** What the order is planned from, apart from what InvenTree showed. */
const asked = (round: Pick<AskedRound, 'request' | 'numbers'> | null) =>
  canonical(round && { request: round.request, numbers: round.numbers })

/** Whether two looks at the batch ask the same of an order. Other lots change only what is said. */
export const sameRound = (
  left: Pick<AskedRound, 'request' | 'numbers'> | null,
  right: Pick<AskedRound, 'request' | 'numbers'> | null,
) => asked(left) === asked(right)

type Planned = Pick<OrderInput, 'request' | 'numbers' | 'reading'> & {
  /** As the plan has it, whoever decided it. */
  finishes: boolean
}

/** What a preparation planned its order from, or why there is too much of it to keep. */
export function encodeOrderReading({
  request,
  numbers,
  reading,
  finishes,
}: Planned): { bytes: Buffer } | { issue: ManualIssueDto } {
  const bytes = Buffer.from(canonical({ request, numbers, reading, finishes }))
  if (bytes.length <= MAX_ORDER_READING_BYTES) {
    return { bytes }
  }
  const text =
    'This batch’s orders have too many lines in InvenTree to check in one preparation. Add the lots that are left in a new batch.'
  return { issue: refusal('order_capacity', text) }
}

export const keepOrderReading = (client: PoolClient, commandId: string, bytes: Buffer) =>
  insertOrderReading(client, commandId, { bytes, digest: sha256(bytes) })

/** What a preparation planned its order from, or null for one that looked at no order. */
export async function keptOrderReading(
  client: PoolClient,
  commandId: string,
): Promise<(Planned & { reading: OrderReading }) | null> {
  const [row] = await selectOrderReading(client, commandId)
  if (!row) {
    return null
  }
  verifyBytes(row.reading_bytes, row.reading_digest)
  return strictJson(row.reading_bytes.toString('utf8'), MAX_ORDER_READING_BYTES) as Planned
}
