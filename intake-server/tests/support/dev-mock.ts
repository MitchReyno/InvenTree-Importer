import { randomUUID } from 'node:crypto'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { catalogueReader } from '#/capture/catalogue.ts'
import { database } from '#/db/database.ts'
import { grantFake } from '#/dev/fake-grants.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { inventoryFake } from '../fixtures/inventory-fake.ts'
import { seedMockCatalogue } from '../fixtures/mock-catalogue.ts'
import { logTestRole } from './database.ts'
import { manualFixture } from './manual.ts'

/**
 * The deployment and mock `pnpm dev` starts, with Match on, as its sessions have it. The mock
 * answers under its own role and holds only its own seeds, as `setup.ts` and `fake-main.ts` leave
 * it. `startAgain` seeds it as its next start does.
 */
export async function devMock(t: TestHooks) {
  const fixture = await manualFixture({ media: true, fifth: true, match: true })
  // Last made, first undone: the role can go only while its database is there.
  const undo: (() => Promise<unknown>)[] = [() => fixture.dispose()]
  testCleanup(t).after(async () => {
    for (const step of undo) {
      await step()
    }
  })
  const { pool } = fixture.db
  const name = `intake_${randomUUID().replaceAll('-', '')}`
  const url = new URL(fixture.db.url)
  url.username = name
  url.password = randomUUID()
  logTestRole(name)
  await pool.query(
    `CREATE ROLE ${name} LOGIN PASSWORD '${url.password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
  )
  undo.unshift(async () => {
    await pool.query(`DROP OWNED BY ${name}`)
    await pool.query(`DROP ROLE ${name}`)
  })
  await grantFake(pool, name)
  const own = database(url.toString())
  undo.unshift(() => own.close())
  const startAgain = () => seedMockCatalogue(own.pool)
  await startAgain()
  const { port } = fixture.fake
  await fixture.fake.close()

  const serve = (at: number) =>
    inventoryFake(own.pool, at, true, true, true, false, 'inventree-1.5.0-fifth')

  let mock = await serve(port)
  undo.unshift(() => mock.close())
  /** Has the mock answer on another port, so a relay can take its own. */
  const move = async (at: number = port) => {
    await mock.close()
    mock = await serve(at)
    return mock.origin
  }
  const binding = { targetId: fixture.identity.target, contextId: fixture.identity.context }
  const reads = inventoryTransport({
    ...fixture.runnerConfig.profile,
    kind: 'protected-read-only',
    credential: fixture.config.apiKey,
  })
  /** The records Capture's pickers search, as `main.ts` reads them. */
  const catalogue = catalogueReader({
    list: (operation, timeoutMs) => reads.list(binding, operation, timeoutMs),
    read: (operation) => reads.read(binding, operation),
    targetContextId: binding.contextId,
  })
  return { fixture, catalogue, startAgain, move }
}
