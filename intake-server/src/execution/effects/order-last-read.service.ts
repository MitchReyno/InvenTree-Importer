import type { Pool, PoolClient } from 'pg'
import type { RoundOrderDto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { heldOrderOf } from '#/inventory/order-replies.ts'
import { recordGone } from '#/execution/response.ts'
import { selectRecordReads } from '#/execution/record-files/record-files.repository.ts'
import { selectRunIntents } from './supported-journal.repository.ts'

type Asked = Awaited<ReturnType<typeof selectRecordReads>>[number]

/** The requests InvenTree answers with an order: a read of one, and its create and that one's check. */
const ORDER_REPLIES: ReadonlySet<unknown> = new Set(['get_order', 'create_order'])

/** A step's request says so by its kind, and a read before a file is sent by its record. */
const isOfOrder = ({ kind, model }: Record<string, unknown>) =>
  ORDER_REPLIES.has(kind) || (kind === 'read' && model === 'purchaseorder')

function readOrder({ requestBytes, status, responseBytes }: Asked, pk: string) {
  const request = strictJson(requestBytes.toString('utf8')) as Record<string, unknown>
  if (!isOfOrder(request)) {
    return null
  }
  if (responseBytes && request.pk === pk && recordGone(status!, responseBytes, 'PurchaseOrder')) {
    return { status: 'deleted' as const, reference: null }
  }
  return (status === 200 || status === 201) && responseBytes ? heldOrderOf(responseBytes, pk) : null
}

/** What the run's latest answered read of its order found, and the number the latest one with it gave. */
export async function orderLastRead(client: Pool | PoolClient, runId: string, pk: string) {
  let read: RoundOrderDto['last_read'] = null
  let number: string | null = null
  const asked = [
    ...(await selectRunIntents(client, runId)),
    ...(await selectRecordReads(client, runId)),
  ].sort((left, right) => Number(left.createdAt) - Number(right.createdAt))
  for (const intent of asked) {
    const held = readOrder(intent, pk)
    if (held) {
      read = { status: held.status, read_at: intent.createdAt.toISOString() }
      number = held.reference ?? number
    }
  }
  return { read, number }
}
