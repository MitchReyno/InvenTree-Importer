import { escapeIdentifier, type Pool } from 'pg'

const SWEEP_LOCK = "hashtextextended('bench-intake-test-sweep',0)"

export type SweepPolicy = {
  /** Disposable test databases eligible once older than `testDatabaseHours`. */
  testDatabasePattern: string
  testDatabaseHours: number
  /** Templates for other migration digests, eligible once older than `templateDays`. */
  templatePattern: string
  templateDays: number
}

/**
 * Only `intake_test_*` databases are swept. `intake_restore_*` is also the name a real restore
 * uses, and `intake_dev*` belongs to the dev stack. Databases carry no owner lease, so the age
 * limit stands in for one: 72 hours outlasts any tier and any manual browser fixture session,
 * which may hold a database without an open connection between web-child restarts.
 */
export const STALE_ALLOCATION_POLICY: SweepPolicy = {
  testDatabasePattern: '^intake_test_[0-9a-f]{32}$',
  testDatabaseHours: 72,
  templatePattern: '^intake_template_[0-9a-f]{32}$',
  templateDays: 7,
}

export type SweepResult = {
  dropped: string[]
  /** `name: SQLSTATE` for each drop that failed. */
  failures: string[]
}

/** Age comes from the database's `PG_VERSION` file, written when the database was created. */
async function staleDatabases(admin: Pool, policy: SweepPolicy, currentTemplate: string) {
  const result = await admin.query<{ datname: string; datistemplate: boolean }>(
    `
      SELECT d.datname, d.datistemplate
      FROM pg_database d
      CROSS JOIN LATERAL (
        SELECT now() - (pg_stat_file('base/' || d.oid || '/PG_VERSION', true)).modification AS age
      ) created
      WHERE created.age IS NOT NULL
        AND (
          (d.datname ~ $1 AND created.age > make_interval(hours => $2))
          OR (d.datname ~ $3 AND d.datname <> $4 AND created.age > make_interval(days => $5))
        )
        AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datid = d.oid)
      ORDER BY d.datname
    `,
    [
      policy.testDatabasePattern,
      policy.testDatabaseHours,
      policy.templatePattern,
      currentTemplate,
      policy.templateDays,
    ],
  )
  return result.rows
}

function dropFailure(name: string, error: unknown): string {
  const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown'
  return `${name}: ${code}`
}

async function dropDatabase(admin: Pool, name: string, isTemplate: boolean) {
  const identifier = escapeIdentifier(name)
  if (isTemplate) {
    await admin.query(`ALTER DATABASE ${identifier} WITH IS_TEMPLATE false`)
  }
  await admin.query(`DROP DATABASE ${identifier}`)
}

/**
 * Drops test databases and templates that interrupted runs left on the shared server. Sweeps from
 * concurrent tiers take turns. A drop that fails, for example because something connected
 * meanwhile, is recorded and left for a later run. `admin` must hold at most one connection, so
 * the sweep lock and the drops share a session.
 */
export async function sweepStaleAllocations(
  admin: Pool,
  currentTemplate: string,
  policy: SweepPolicy = STALE_ALLOCATION_POLICY,
): Promise<SweepResult> {
  const sweep: SweepResult = { dropped: [], failures: [] }
  await admin.query(`SELECT pg_advisory_lock(${SWEEP_LOCK})`)
  try {
    for (const database of await staleDatabases(admin, policy, currentTemplate)) {
      try {
        await dropDatabase(admin, database.datname, database.datistemplate)
        sweep.dropped.push(database.datname)
      } catch (error) {
        sweep.failures.push(dropFailure(database.datname, error))
      }
    }
  } finally {
    await admin.query(`SELECT pg_advisory_unlock(${SWEEP_LOCK})`)
  }
  return sweep
}
