// One-shot packaging entry point. Only this container receives both database secrets.
import '#/time/install.ts'
import { database } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { grantAccess } from '#/access/grants.ts'
import { grantFoundation } from '#/operations/grants.ts'
import { PACKAGED_DATABASE } from '#/operations/config.ts'
import { grantCapture } from '#/capture/grants.ts'
import { grantManual } from '#/review/grants.ts'
import { grantMedia } from '#/media/grants.ts'
import { grantProcessing } from '#/processing/grants.ts'
import { runEntrypoint } from '#/events/entrypoint.ts'
import { writeMarker } from '#/events/interface-lines.ts'
import { readMountedSecret, rolePasswordSql } from '#/redaction/secrets.ts'

async function provision() {
  const apiPassword = await readMountedSecret('api_password', 'database password')
  if (!/^[0-9a-f]{64}$/.test(apiPassword)) {
    throw new Error('expected_hex_api_password')
  }
  const db = database(`postgresql://postgres@127.0.0.1/${PACKAGED_DATABASE}`)
  try {
    await migrate(db.pool)
    await db.pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='intake_api') THEN
        CREATE ROLE intake_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF;
    END $$`)
    await db.pool.query(rolePasswordSql('intake_api', apiPassword))
    await grantFoundation(db.pool, 'intake_api')
    await grantAccess(db.pool, 'intake_api')
    await grantCapture(db.pool, 'intake_api')
    await grantManual(db.pool, 'intake_api', 'api')
    await grantMedia(db.pool, 'intake_api', 'api')
    await grantProcessing(db.pool, 'intake_api')
  } finally {
    await db.close()
  }
}

runEntrypoint('provision', provision, () => writeMarker('stderr', 'deployment_provision_failed'))
