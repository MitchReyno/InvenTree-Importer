import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { inventoryTransport } from '#/inventory/transport.ts'
import { matchReader } from '#/inventory/match-reads.ts'
import { inventoryFake } from '#test/fixtures/inventory-fake.ts'
import type { Fixture } from './lot-pipeline.ts'

/** Match's reader over an InvenTree fake of the fixture's target, empty until it is seeded. */
export async function fakeMatchReader(t: TestHooks, fixture: Fixture) {
  const fake = await inventoryFake(fixture.db.pool)
  testCleanup(t).after(() => fake.close())
  const binding = { targetId: fixture.config.targetId, contextId: fixture.config.targetContextId }
  const transport = inventoryTransport({
    kind: 'protected-read-only',
    origin: fake.origin,
    ...binding,
    protectedOrigins: [fake.origin],
    credential: 'fake-only',
  })
  const reader = matchReader({
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    read: (operation) => transport.read(binding, operation),
    targetContextId: fixture.config.targetContextId,
  })
  return { fake, reader }
}
