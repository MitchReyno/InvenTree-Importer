import '#/time/install.ts'
import { database } from '#/db/database.ts'
import { startFakeInventory } from './fake-inventory.ts'
import { readDevState } from './state.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'

async function main() {
  const state = await readDevState(process.env.INTAKE_APP_STATE!)
  if (state.version !== 1) {
    throw new Error('fake_development_state_required')
  }
  const db = database(state.fakeUrl)
  const fake = await startFakeInventory(db.pool, state.runnerConfig.profile.origin)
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
