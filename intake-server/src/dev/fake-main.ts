import '#/time/install.ts'
import { inventoryFake } from '../../tests/fixtures/inventory-fake.ts'
import { seedMockCatalogue } from '../../tests/fixtures/mock-catalogue.ts'
import { database } from '#/db/database.ts'
import { readDevState } from './state.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'

async function main() {
  const state = await readDevState(process.env.INTAKE_APP_STATE!)
  if (state.version !== 1) {
    throw new Error('fake_development_state_required')
  }
  const db = database(state.fakeUrl)
  await seedMockCatalogue(db.pool)
  const port = Number(new URL(state.runnerConfig.profile.origin).port)
  // The mock runs `owned-fake-effects/5`, so the fake answers as InvenTree 1.7.8.
  const fake = await inventoryFake(
    db.pool,
    port,
    true,
    true,
    true,
    false,
    '127.0.0.1',
    'inventree-1.5.0-fifth',
  )
  writeMarker('stdout', 'DEV_FAKE_READY')
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await fake.close()
  await db.close()
}

runEntrypoint('dev-fake-inventory', main, () =>
  writeMarker('stderr', 'Owned development inventory stopped.'),
)
