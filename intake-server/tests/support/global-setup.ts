import '#/time/install.ts'
import {
  adminPool,
  dropAbandonedFormedTemplates,
  migratedTemplateName,
  testAdminUrl,
} from './database.ts'
import { STALE_ALLOCATION_POLICY, sweepStaleAllocations } from './stale-allocations.ts'

/**
 * Runs once before the integration and functional tiers, as their Vitest projects' global setup.
 * The named-file launcher passes it to `--test-global-setup` for files on the built-in runner.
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
  return globalTeardown
}

/**
 * Drops sealed `formedBatch` databases whose process is already gone. Vitest calls this
 * before it stops its workers, so a worker still running is left to its own stop hook.
 * The node test runner calls it after its children have exited.
 */
export async function globalTeardown() {
  await dropAbandonedFormedTemplates(process.pid, new Set())
}

/** The name Vitest calls. */
export const setup = globalSetup
