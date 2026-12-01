import { Pool } from 'pg'
import { migratedTemplateName, testAdminUrl } from './database.ts'
import { sweepStaleAllocations } from './stale-allocations.ts'

/** Runs once before the PG and process tiers, which pass it to `--test-global-setup`. */
export async function globalSetup() {
  const admin = new Pool({ connectionString: testAdminUrl().toString(), max: 1 })
  try {
    const sweep = await sweepStaleAllocations(admin, await migratedTemplateName())
    let roles = `${sweep.roles} roles`
    if (sweep.rolesSkipped) {
      roles = 'roles skipped while generated roles are in use'
    }
    process.stderr.write(
      `Swept stale test allocations: ${sweep.databases} databases, ${roles}, ${sweep.failures.length} failed drops.\n`,
    )
    for (const failure of sweep.failures) {
      process.stderr.write(`  could not drop ${failure}\n`)
    }
  } finally {
    await admin.end()
  }
}
