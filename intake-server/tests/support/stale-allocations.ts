import { escapeIdentifier, type Pool } from 'pg'

/** Longer than any tier, so a database another checkout's running tier still uses is never dropped. */
const STALE_TEST_DATABASE_HOURS = 6
/** Other checkouts' branches keep their own templates; only long-unused ones are dropped. */
const STALE_TEMPLATE_DAYS = 7
const TEST_DATABASE_PATTERN = '^intake_(test|restore)_[0-9a-f]{32}$'
const TEMPLATE_PATTERN = '^intake_template_[0-9a-f]{32}(_building)?$'
/** Fixture and dev-setup login roles, such as `intake_<uuid>` and `intake_media_<uuid>`. */
const GENERATED_ROLE_PATTERN = '^intake_([a-z]+_)*[0-9a-f]{32}$'

export type SweepResult = {
  databases: number
  roles: number
  rolesSkipped: boolean
  /** `name: SQLSTATE` for each drop that failed. */
  failures: string[]
}

async function staleDatabases(admin: Pool, currentTemplate: string) {
  const result = await admin.query<{ datname: string; datistemplate: boolean }>(
    `
      SELECT d.datname, d.datistemplate
      FROM pg_database d
      CROSS JOIN LATERAL (
        SELECT now() - (pg_stat_file('base/' || d.oid || '/PG_VERSION')).modification AS age
      ) created
      WHERE (
          (d.datname ~ $1 AND created.age > make_interval(hours => $2))
          OR (d.datname ~ $3 AND d.datname <> $4 AND created.age > make_interval(days => $5))
        )
        AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datid = d.oid)
      ORDER BY d.datname
    `,
    [
      TEST_DATABASE_PATTERN,
      STALE_TEST_DATABASE_HOURS,
      TEMPLATE_PATTERN,
      currentTemplate,
      STALE_TEMPLATE_DAYS,
    ],
  )
  return result.rows
}

async function generatedRolesInUse(admin: Pool): Promise<boolean> {
  const result = await admin.query(
    `
      SELECT 1
      FROM pg_stat_activity
      WHERE usename ~ $1 OR datname ~ $2
      LIMIT 1
    `,
    [GENERATED_ROLE_PATTERN, TEST_DATABASE_PATTERN],
  )
  return Boolean(result.rowCount)
}

/** Roles that own nothing and hold no privilege in any database are left over from dropped ones. */
async function orphanedRoles(admin: Pool) {
  const result = await admin.query<{ rolname: string }>(
    `
      SELECT r.rolname
      FROM pg_roles r
      WHERE r.rolname ~ $1
        AND NOT EXISTS (
          SELECT 1
          FROM pg_shdepend s
          WHERE s.refclassid = 'pg_authid'::regclass AND s.refobjid = r.oid
        )
      ORDER BY r.rolname
    `,
    [GENERATED_ROLE_PATTERN],
  )
  return result.rows.map((row) => row.rolname)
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
 * Drops databases and roles that interrupted test runs left on the shared server.
 *
 * Roles are swept only while no generated role has a session and no test database has a
 * connection: a fixture or dev setup creates a role just before granting it anything, and the
 * sweep must not drop one in that gap. A drop that fails, for example because something connected
 * meanwhile, is recorded and left for a later run.
 */
export async function sweepStaleAllocations(
  admin: Pool,
  currentTemplate: string,
): Promise<SweepResult> {
  const sweep: SweepResult = { databases: 0, roles: 0, rolesSkipped: false, failures: [] }

  for (const database of await staleDatabases(admin, currentTemplate)) {
    try {
      await dropDatabase(admin, database.datname, database.datistemplate)
      sweep.databases += 1
    } catch (error) {
      sweep.failures.push(dropFailure(database.datname, error))
    }
  }

  if (await generatedRolesInUse(admin)) {
    sweep.rolesSkipped = true
    return sweep
  }
  for (const role of await orphanedRoles(admin)) {
    try {
      await admin.query(`DROP ROLE ${escapeIdentifier(role)}`)
      sweep.roles += 1
    } catch (error) {
      sweep.failures.push(dropFailure(role, error))
    }
  }
  return sweep
}
