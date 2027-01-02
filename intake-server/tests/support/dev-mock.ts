import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { catalogueReader } from '#/capture/catalogue.ts'
import { DEFAULT_POOL_CONNECTIONS, database } from '#/db/database.ts'
import { startFakeInventory } from '#/dev/fake-inventory.ts'
import { createLogin, grantLogin } from '#/dev/logins.ts'
import { inventoryTransport } from '#/inventory/transport.ts'
import { seedMockCatalogue } from '../fixtures/mock-catalogue.ts'
import { manualFixture } from './manual.ts'

/**
 * The deployment and mock `pnpm dev` starts, with Match on, as its sessions have it. The mock
 * answers under its own role and holds only its own seeds, as `setup.ts` and `fake-main.ts` leave
 * it. `startAgain` seeds it as its next start does.
 */
export async function devMock(t: TestHooks) {
  const fixture = await manualFixture({ media: true, match: true })
  // Last made, first undone: the role can go only while its database is there.
  const undo: (() => Promise<unknown>)[] = [() => fixture.dispose()]
  testCleanup(t).after(async () => {
    for (const step of undo) {
      await step()
    }
  })
  const { pool } = fixture.db
  const { name, url } = await createLogin(pool, fixture.db.url, DEFAULT_POOL_CONNECTIONS)
  undo.unshift(async () => {
    await pool.query(`DROP OWNED BY ${name}`)
    await pool.query(`DROP ROLE ${name}`)
  })
  await grantLogin(pool, name, 'fake')
  const own = database(url)
  undo.unshift(() => own.close())
  const { origin } = fixture.fake
  await fixture.fake.close()

  let mock = await startFakeInventory(own.pool, origin)
  undo.unshift(() => mock.close())
  /** Has the mock answer on another port, so a relay can take its own. */
  const move = async (port = Number(new URL(origin).port)) => {
    await mock.close()
    mock = await startFakeInventory(own.pool, `http://127.0.0.1:${port}`)
    return mock.origin
  }
  const startAgain = () => seedMockCatalogue(own.pool)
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
