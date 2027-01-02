import { assert, type TestContext } from 'vitest'
import type { ManualPreparationResultDto, ManualPrepareScopeDto } from '@invimport/contracts'
import type { SettingsOverrides } from '@invimport/contracts/testing'
import { observe } from './batch-routes.ts'
import { existingPartBatch, PART_144 } from './existing-part-batch.ts'
import { orderedSettings, orderSetting } from './order-settings.ts'

/** Mouser's supplier part of Part 144. */
export const ORDERED_PART = 7101

/** Two lots of Part 144, which Mouser sells as one part number, and a batch that orders from it. */
export async function orderedBatch(
  t: TestContext,
  parts = [{ pk: ORDERED_PART, sku: 'M-144' }],
  extraLots = 0,
) {
  const batch = await existingPartBatch(t, { extraLots })
  const { fixture, batchId, accepted, settings, fake } = batch
  const { pk: supplier, name } = PART_144.supplier
  const sells = (rows: typeof parts) =>
    fake.seedMatch({
      supplierParts: rows.map((row) => ({ ...row, part: 144, supplier, supplier_name: name })),
    })
  await sells(parts)
  const mouser = await observe(fixture, batchId, 'company', String(supplier))
  const drawer = await observe(fixture, batchId, 'location', '43')
  const setting = orderSetting()
  const ordered = (
    fields: Partial<typeof setting> = {},
    { number = ' SO-77 ', ...others }: SettingsOverrides & { number?: string } = {},
  ) =>
    settings({
      ...orderedSettings(
        mouser,
        { ...setting, ...fields },
        { reference: { mode: 'manual', value: number } },
      ),
      default_location: { mode: 'set' as const, value: drawer },
      ...others,
    })
  await accepted(await ordered())
  /** Prepares the lots again with one of the page's ticks for the order. */
  const ticking = async (
    ticks: Pick<ManualPrepareScopeDto, 'finishes_order' | 'attaches_archive'>,
    lots = [batch.a],
  ) => {
    const { revision } = (await fixture.http(`/batches/${batchId}`)).value
    const { status, value } = await fixture.http(`/batches/${batchId}/preparations`, {
      expected_batch_revision: revision,
      selected_lot_ids: lots,
      ...ticks,
    })
    assert.strictEqual(status, 200, JSON.stringify(value))
    const result = value as ManualPreparationResultDto
    return result.status === 'prepared' ? result.preparation : assert.fail(JSON.stringify(result))
  }
  const finishing = (finishes: boolean, lots?: string[]) =>
    ticking({ finishes_order: finishes }, lots)
  const readings = async () =>
    (await fixture.db.pool.query('SELECT count(*)::int AS count FROM manual_order_reading')).rows[0]
      .count as number
  return { ...batch, mouser, ordered, sells, ticking, finishing, readings }
}
