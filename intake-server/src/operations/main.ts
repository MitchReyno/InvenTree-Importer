import '#/time/install.ts'
import { database } from '#/db/database.ts'
import { backupArchive, restoreArchive } from './archive.service.ts'
import { writeResult } from '#/events/interface-lines.ts'

/** Explicit trusted maintenance only; never discovers application keys or environment files. */
async function main() {
  const action = process.argv[2]
  const databaseUrl = process.env.INTAKE_OP_DATABASE_URL
  const schedulerDatabaseUrl = process.env.INTAKE_OP_SCHEDULER_DATABASE_URL
  const gateRoot = process.env.INTAKE_OP_GATE_ROOT
  const archive = process.env.INTAKE_OP_ARCHIVE
  if (
    !databaseUrl ||
    !schedulerDatabaseUrl ||
    !gateRoot ||
    !archive ||
    !['backup', 'restore'].includes(action ?? '')
  ) {
    throw new Error('explicit_operational_configuration_required')
  }
  const db = database(databaseUrl)
  try {
    const config = {
      databaseUrl,
      schedulerDatabaseUrl,
      gateRoot,
      archive,
      blobRoot: process.env.INTAKE_OP_BLOB_ROOT,
    }
    const result =
      action === 'backup'
        ? await backupArchive(db.pool, config)
        : await restoreArchive(db.pool, config)
    writeResult('stdout', { event: 'operations_complete', ...result })
  } finally {
    await db.close()
  }
}

main().catch(() => {
  writeResult('stderr', {
    event: 'operations_refused',
    recovery: 'inspect_preserved_destinations_and_external_activation',
  })
  process.exitCode = 1
})
