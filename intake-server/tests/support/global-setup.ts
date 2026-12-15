import '#/time/install.ts'
import { adminPool, migratedTemplateName, testAdminUrl } from './database.ts'
import { STALE_ALLOCATION_POLICY, sweepStaleAllocations } from './stale-allocations.ts'

/**
 * Runs once before the PG tier, as its Vitest project's global setup, and before the parallel
 * process files, which pass it to `--test-global-setup`.
 */
export async function globalSetup() {
  const admin = adminPool(testAdminUrl())
  try {
    const sweep = await sweepStaleAllocations(
      admin,
      await migratedTemplateName(),
      STALE_ALLOCATION_POLICY,
      // A tier starting beside another's template build should not wait for it.
      { busyTemplateLock: 'skip' },
    )
    process.stderr.write(
      `Swept stale test allocations: ${sweep.dropped.length} databases dropped, ${sweep.failures.length} failed.\n`,
    )
    if (sweep.templatesSkipped) {
      process.stderr.write('  templates left for a later run: the template lock was busy\n')
    }
    for (const failure of sweep.failures) {
      process.stderr.write(`  could not drop ${failure}\n`)
    }
  } finally {
    await admin.end()
  }
}

/** The name Vitest calls. */
export const setup = globalSetup
