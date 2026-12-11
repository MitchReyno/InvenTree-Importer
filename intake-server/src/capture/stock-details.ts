import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { and, desc, eq, like } from 'drizzle-orm'
import {
  LOT_STOCK_FIELDS,
  StockDetailError,
  lotStockSelections,
  planLotStockEdit,
  planStockDefaultsEdit,
  sameSelection,
  stockCurrencyRefusal,
  stockDefaults,
  type CaptureLotStockDto,
  type CaptureLotStockEditDto,
  type CaptureStockDefaultsEditDto,
  type CaptureStockDetailsDto,
  type LotStockField,
  type StockDefaultField,
  type StockEditPlan,
} from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { fail } from './model.ts'
import { captureSelections, type StockSelectionField } from './schema.ts'

type Field = LotStockField | StockDefaultField
type Value = { mode: string; value?: unknown }
/** Who a selection is retained for and by. */
type Owner = { batchId: string; actorId: string }

const column = (field: Field) => `stock_${field}` as StockSelectionField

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
 * The selections a stock edit writes. A value the server won't store is refused by its code, and
 * an edit whose base no longer holds by the fields it would change, so nothing is written.
 */
function planned<F extends Field>(plan: () => StockEditPlan<F>) {
  let result: StockEditPlan<F>
  try {
    result = plan()
  } catch (error) {
    if (error instanceof StockDetailError) {
      fail(error.code)
    }
    throw error
  }
  if ('changed' in result) {
    fail('stock_field_changed', 409, result.changed)
  }
  return result.write
}

/** Retains each selection, in field order, under the subject: a lot, or null for a default. */
async function insert(
  c: PoolClient,
  owner: Owner,
  subjectId: string | null,
  write: Partial<Record<Field, Value>>,
  version: string,
) {
  for (const [field, value] of Object.entries(write) as [Field, Value][]) {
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
}

/**
 * Retains a lot edit's stock details as the operator's selections, checked against the lot's own
 * as they stand in this transaction: each field it changes must still hold its base.
 */
export async function applyLotStockEdit(
  c: PoolClient,
  owner: Owner,
  lotId: string,
  edit: CaptureLotStockEditDto,
  version: string,
) {
  const current = lotStockSelections(await readStockDetails(c, owner.batchId), lotId)
  const write = planned(() => planLotStockEdit(current, edit))
  await insert(c, owner, lotId, write, version)
}

/** Retains the stock selections a lot an operator command creates starts with, as stored. */
export async function retainLotStock(
  c: PoolClient,
  owner: Owner,
  lotId: string,
  stock: CaptureLotStockDto,
  version: string,
) {
  await insert(c, owner, lotId, stock as Partial<Record<Field, Value>>, version)
}

/**
 * The stock details a split's children or a merge's lot start with: each of the source lots' own
 * selections where they all agree, and unknown where they differ, as a merge does for context.
 * The approximate mark isn't carried, since the new lots' counts are typed by the operator.
 */
export function carriedStock(
  details: CaptureStockDetailsDto | undefined,
  sourceIds: readonly string[],
): CaptureLotStockDto {
  const sources = sourceIds.map((lotId) => lotStockSelections(details, lotId))
  const carried: Record<string, Value> = {}
  for (const field of LOT_STOCK_FIELDS) {
    if (field === 'approximate') {
      continue
    }
    const values = sources.map((source) => source[field] as Value)
    const agreed = values.every((value) => sameSelection(value, values[0]))
    const value = agreed ? values[0] : { mode: 'unknown' }
    if (value.mode !== 'inherit') {
      carried[field] = value
    }
  }
  return carried as CaptureLotStockDto
}

/**
 * Retains stock defaults, checked against the batch's as they stand: each default it changes must
 * still hold its base, and an unchanged one writes nothing. With `complete`, as Batch settings
 * send them, an omitted default is unset.
 */
export async function applyStockDefaults(
  c: PoolClient,
  owner: Owner,
  edit: CaptureStockDefaultsEditDto,
  version: string,
  { complete }: { complete: boolean },
) {
  const current = stockDefaults(await readStockDetails(c, owner.batchId))
  const write = planned(() => planStockDefaultsEdit(current, edit, { complete }))
  await insert(c, owner, null, write, version)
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
