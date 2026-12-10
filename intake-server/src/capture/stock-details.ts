import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { and, desc, eq, like } from 'drizzle-orm'
import {
  StockDetailError,
  normaliseStockTags,
  packagingFits,
  priceFits,
  stockCurrencyRefusal,
  type CaptureLotStockDto,
  type CaptureStockDefaultsDto,
  type CaptureStockDetailsDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { fail } from './model.ts'
import { captureSelections, type StockSelectionField } from './schema.ts'

type LotField = keyof CaptureLotStockDto
type DefaultField = keyof CaptureStockDefaultsDto
type Value = { mode: string; value?: unknown }
/** Who a selection is retained for and by. */
type Owner = { batchId: string; actorId: string }

/** Field order is the order a lot edit's values are checked in, so its refusal is stable. */
const LOT_FIELDS = [
  'batch',
  'tags',
  'packaging',
  'condition',
  'notes',
  'price',
  'approximate',
] as const satisfies readonly LotField[]
const DEFAULT_FIELDS = [
  'batch',
  'tags',
  'packaging',
  'currency',
] as const satisfies readonly DefaultField[]

const column = (field: LotField | DefaultField) => `stock_${field}` as StockSelectionField

const UNSET = { mode: 'unset' } as const

interface Row {
  subject_id: string | null
  field: string
  value: unknown
}

/** The batch's stock details from its latest selections; undefined when it has none. */
export function stockDetailsFrom(rows: readonly Row[]): CaptureStockDetailsDto | undefined {
  const defaults: Record<string, unknown> = {}
  const lots = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    if (!row.field.startsWith('stock_')) {
      continue
    }
    const field = row.field.slice('stock_'.length)
    if (row.subject_id === null) {
      defaults[field] = row.value
      continue
    }
    const lot = lots.get(row.subject_id) ?? { lot_id: row.subject_id }
    lot[field] = row.value
    lots.set(row.subject_id, lot)
  }
  if (!Object.keys(defaults).length && !lots.size) {
    return undefined
  }
  return {
    defaults,
    lots: [...lots.values()].sort((left, right) =>
      String(left.lot_id) < String(right.lot_id) ? -1 : 1,
    ),
  } as CaptureStockDetailsDto
}

/** The batch's stock details as they stand in this transaction. */
export async function readStockDetails(c: PoolClient, batchId: string) {
  const rows = await executeDatabaseQuery(
    queryDatabase(c)
      .selectDistinctOn([captureSelections.subjectId, captureSelections.field], {
        subject_id: captureSelections.subjectId,
        field: captureSelections.field,
        value: captureSelections.value,
      })
      .from(captureSelections)
      .where(and(eq(captureSelections.batchId, batchId), like(captureSelections.field, 'stock_%')))
      .orderBy(
        captureSelections.subjectId,
        captureSelections.field,
        desc(captureSelections.version),
      ),
  )
  return stockDetailsFrom(rows)
}

/** The value as it is stored: tags normalised, packaging within InvenTree's column. */
function stored(field: LotField | DefaultField, value: Value): Value {
  if (value.mode !== 'set') {
    return value
  }
  if (field === 'tags') {
    try {
      return { mode: 'set', value: normaliseStockTags(value.value as string[]) }
    } catch (error) {
      if (error instanceof StockDetailError) {
        fail(error.code)
      }
      throw error
    }
  }
  if (field === 'packaging' && !packagingFits(value.value as { kind: string; seal?: never })) {
    fail('packaging_too_long')
  }
  if (field === 'price' && !priceFits((value.value as { amount: string }).amount)) {
    fail('price_too_precise')
  }
  return value
}

async function insert(
  c: PoolClient,
  owner: Owner,
  subjectId: string | null,
  field: LotField | DefaultField,
  value: Value,
  version: string,
) {
  await executeDatabaseQuery(
    queryDatabase(c)
      .insert(captureSelections)
      .values({
        id: randomUUID(),
        batchId: owner.batchId,
        subjectId,
        field: column(field),
        version: BigInt(version),
        value,
        observationId: null,
        actorId: owner.actorId,
      }),
  )
}

/** Retains each stock detail a lot edit names, as the operator's selection. */
export async function applyLotStock(
  c: PoolClient,
  owner: Owner,
  lotId: string,
  stock: CaptureLotStockDto,
  version: string,
) {
  for (const field of LOT_FIELDS) {
    const value = stock[field]
    if (value !== undefined) {
      await insert(c, owner, lotId, field, stored(field, value), version)
    }
  }
}

/**
 * Retains the named stock defaults; the contract already refuses a default that inherits. With `complete`, an omitted default is unset, and only the
 * defaults that differ from `current` are written, as Batch settings sends them all each save.
 */
export async function applyStockDefaults(
  c: PoolClient,
  owner: Owner,
  defaults: CaptureStockDefaultsDto,
  version: string,
  complete?: { current: CaptureStockDetailsDto | undefined },
) {
  for (const field of DEFAULT_FIELDS) {
    const named = defaults[field] as Value | undefined
    const value = named ?? (complete ? UNSET : undefined)
    if (value === undefined) {
      continue
    }
    const next = stored(field, value)
    const current = (complete?.current?.defaults[field] as Value | undefined) ?? UNSET
    if (complete && canonical(next) === canonical(current)) {
      continue
    }
    await insert(c, owner, null, field, next, version)
  }
}

/** Refuses the edit when a lot's unit price is left with no currency of its own or by default. */
export async function requireStockCurrency(c: PoolClient, batchId: string) {
  const refusal = stockCurrencyRefusal(await readStockDetails(c, batchId))
  if (refusal) {
    fail(refusal.code)
  }
}
