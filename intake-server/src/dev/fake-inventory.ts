// The one door to the mock InvenTree, which tests share: no other source file may import `tests/`.
import type { Pool } from 'pg'
import { inventoryFake } from '../../tests/fixtures/inventory-fake.ts'
import { seedMockCatalogue } from '../../tests/fixtures/mock-catalogue.ts'

/** The mock runs `owned-fake-effects/5`, so it answers as InvenTree 1.7.8. */
function serve(pool: Pool, port: number, initialize: boolean) {
  return inventoryFake(pool, port, true, true, initialize, 'inventree-1.5.0-fifth')
}

/** Creates the mock's tables, and returns the address it will keep answering on. */
export async function prepareFakeInventory(pool: Pool): Promise<string> {
  const fake = await serve(pool, 0, true)
  await fake.close()
  return fake.origin
}

/** Answers on `origin` from the tables `prepareFakeInventory` made. */
export async function startFakeInventory(pool: Pool, origin: string) {
  await seedMockCatalogue(pool)
  return serve(pool, Number(new URL(origin).port), false)
}
