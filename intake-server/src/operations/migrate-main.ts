import '#/time/install.ts'
import { systemClock } from '#/time/clock.ts'
import { database } from '#/db/database.ts'
import { migrate } from './migrate.service.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'

async function main() {
  if (!process.env.INTAKE_DATABASE_URL) {
    throw new Error('explicit_database_url_required')
  }
  const db = database(process.env.INTAKE_DATABASE_URL)
  try {
    await migrate(db.pool)
    writeMarker('stdout', 'Intake migrations verified.')
  } finally {
    await db.close()
  }
}

runEntrypoint('migrate', main, undefined, undefined, systemClock)
