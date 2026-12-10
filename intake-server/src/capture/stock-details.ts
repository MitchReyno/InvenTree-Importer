import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { and, desc, eq, like } from 'drizzle-orm'
import {
  STOCK_TAGS_MAX,
  StockDetailError,
  canonicalAmount,
  lotStockSelections,
  normaliseStockTags,
  packagingFits,
  priceFits,
  stockCurrencyRefusal,
  type CaptureLotStockDto,
  type CaptureLotStockEditDto,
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

/**
 * The value as it is stored: tags normalised, packaging within InvenTree's column, an amount
 * without trailing fractional zeros and within InvenTree's decimal places.
 */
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
  if (field === 'price') {
    const price = value.value as { amount: string; currency?: string }
    if (!priceFits(price.amount)) {
      fail('price_too_precise')
    }
    return { mode: 'set', value: { ...price, amount: canonicalAmount(price.amount) } }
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

/**
 * The tags `add_tags` leaves the lot with: its own tags as they stand now (or as this edit sets
 * them), then the added ones, refused past the 32 a lot's own tags may hold.
 */
async function addedTags(
  c: PoolClient,
  owner: Owner,
  lotId: string,
  stock: CaptureLotStockEditDto,
) {
  const base =
    stock.tags ?? lotStockSelections(await readStockDetails(c, owner.batchId), lotId).tags
  const own = base.mode === 'set' ? base.value : []
  const tags = stored('tags', { mode: 'set', value: [...own, ...stock.add_tags!] })
  if ((tags.value as string[]).length > STOCK_TAGS_MAX) {
    fail('tags_too_many')
  }
  return tags
}

/** Retains each stock detail a lot edit names, as the operator's selection. */
export async function applyLotStock(
  c: PoolClient,
  owner: Owner,
  lotId: string,
  stock: CaptureLotStockEditDto,
  version: string,
) {
  for (const field of LOT_FIELDS) {
    const value =
      field === 'tags' && stock.add_tags !== undefined
        ? await addedTags(c, owner, lotId, stock)
        : stock[field]
    if (value !== undefined) {
      await insert(c, owner, lotId, field, stored(field, value), version)
    }
  }
}

/**
 * The stock details a split's children or a merge's lot start with: each of the source lots' own
 * selections where they all agree, and unknown where they differ, as a merge does for context.
 */
export function carriedStock(
  details: CaptureStockDetailsDto | undefined,
  sourceIds: readonly string[],
): CaptureLotStockDto {
  const sources = sourceIds.map((lotId) => lotStockSelections(details, lotId))
  const carried: Record<string, Value> = {}
  for (const field of LOT_FIELDS) {
    const values = sources.map((source) => source[field] as Value)
    const agreed = values.every((value) => canonical(value) === canonical(values[0]))
    const value = agreed ? values[0] : { mode: 'unknown' }
    if (value.mode !== 'inherit') {
      carried[field] = value
    }
  }
  return carried as CaptureLotStockDto
}

/**
 * Retains the named stock defaults; the contract already refuses a default that inherits. With
 * `complete`, an omitted default is unset, and only the defaults that differ from `current` are
 * written, as Batch settings sends them all each save.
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

/**
 * Refuses the edit when an active lot's unit price is left with no currency of its own or by
 * default.
 */
export async function requireStockCurrency(
  c: PoolClient,
  batchId: string,
  retired: ReadonlySet<string>,
) {
  const refusal = stockCurrencyRefusal(await readStockDetails(c, batchId), retired)
  if (refusal) {
    fail(refusal.code)
  }
}
