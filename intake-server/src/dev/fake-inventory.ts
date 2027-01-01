// The one door to the mock InvenTree, which tests share: no other source file may import `tests/`.
import type { Pool } from 'pg'
import { inventoryFake } from '../../tests/fixtures/inventory-fake.ts'
import { seedMockCatalogue } from '../../tests/fixtures/mock-catalogue.ts'

/** The mock runs `owned-fake-effects/5`, so it answers as InvenTree 1.7.8. */
function serve(pool: Pool, port: number, initialize: boolean) {
  return inventoryFake(pool, { port, initialize, behaviour: 'inventree-1.7.8' })
}

/** Creates the mock's tables, and returns the address it will keep answering on. */
export async function prepareFakeInventory(pool: Pool): Promise<string> {
  const fake = await serve(pool, 0, true)
  await fake.close()
  return fake.origin
}

/**
 * Refuses tables that kept seeded and created records apart, which every read would fail on. The
 * app's batches name records only they hold, so they are left as they are.
 */
async function requireRecordTables(pool: Pool) {
  const { rows } = await pool.query<{ outdated: boolean }>(
    "SELECT to_regclass('fake_match_part') IS NOT NULL AS outdated",
  )
  if (rows[0]?.outdated) {
    throw new Error('mock_inventory_outdated')
  }
}

/** Answers on `origin` from the tables `prepareFakeInventory` made. */
export async function startFakeInventory(pool: Pool, origin: string) {
  await requireRecordTables(pool)
  await seedMockCatalogue(pool)
  return serve(pool, Number(new URL(origin).port), false)
}
