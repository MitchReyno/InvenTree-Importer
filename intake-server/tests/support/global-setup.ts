import { adminPool, migratedTemplateName, testAdminUrl } from './database.ts'
import { sweepStaleAllocations } from './stale-allocations.ts'

/** Runs once before the PG tier and the parallel process files, which pass it to `--test-global-setup`. */
export async function globalSetup() {
  const admin = adminPool(testAdminUrl())
  try {
    const sweep = await sweepStaleAllocations(admin, await migratedTemplateName())
    process.stderr.write(
      `Swept stale test allocations: ${sweep.dropped.length} databases dropped, ${sweep.failures.length} failed.\n`,
    )
    for (const failure of sweep.failures) {
      process.stderr.write(`  could not drop ${failure}\n`)
    }
  } finally {
    await admin.end()
  }
}
