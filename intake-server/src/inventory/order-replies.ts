import { strictJson } from '@invimport/contracts/json'
import { LIST_BODY_MAX_BYTES } from './match-reads.ts'
import {
  pageOf,
  projectLine,
  projectOrder,
  projectPart,
  projectSetting,
  type HeldLine,
  type HeldOrder,
} from './order-reads.ts'
import type { OrderSetting } from './order-requests.ts'

// A purchase order's replies as the executor's journal holds them. Each is null when it isn't the
// record or page that was asked for.

export interface OrderPage<Row> {
  count: number
  rows: Row[]
}

function read<Value>(bytes: Buffer, project: (value: unknown) => Value): Value | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return project(strictJson(text, LIST_BODY_MAX_BYTES))
  } catch {
    return null
  }
}

function asked<Row extends { pk: string }>(row: Row | null, pk: string) {
  return row?.pk === pk ? row : null
}

export const heldOrderOf = (bytes: Buffer, pk: string): HeldOrder | null =>
  asked(read(bytes, projectOrder), pk)

export const heldLineOf = (
  bytes: Buffer,
  { pk, order }: { pk: string; order: string },
): HeldLine | null =>
  asked(
    read(bytes, (value) => projectLine(value, order)),
    pk,
  )

export const orderPageOf = (bytes: Buffer, limit: number): OrderPage<HeldOrder> | null =>
  read(bytes, (value) => pageOf(value, limit, projectOrder))

export const linePageOf = (
  bytes: Buffer,
  limit: number,
  order: string,
): OrderPage<HeldLine> | null =>
  read(bytes, (value) => pageOf(value, limit, (row) => projectLine(row, order)))

export const settingOf = (bytes: Buffer, setting: OrderSetting) =>
  read(bytes, (value) => projectSetting(value, setting))?.value ?? null

export const partFlagsOf = (bytes: Buffer, pk: string) => asked(read(bytes, projectPart), pk)
