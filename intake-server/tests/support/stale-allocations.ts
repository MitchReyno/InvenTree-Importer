import { escapeIdentifier, type Pool, type PoolClient } from 'pg'
import { TEMPLATE_LOCK, waitForAdvisoryLock } from './database.ts'

const SWEEP_LOCK = "hashtextextended('bench-intake-test-sweep',0)"

export type SweepPolicy = {
  /** Disposable test databases eligible once older than `testDatabaseHours`. */
  testDatabasePattern: string
  testDatabaseHours: number
  /** Templates for other migration digests, eligible once older than `templateDays`. */
  templatePattern: string
  templateDays: number
  /** Staging databases of template builds; any one visible under the template lock is abandoned. */
  stagingPattern: string
}

/**
 * Only `intake_test_*` databases are swept. `intake_restore_*` is also the name a real restore
 * uses, and `intake_dev*` belongs to the dev stack. Databases carry no owner lease, so the age
 * limit stands in for one: 72 hours is assumed to outlast any tier and any manual browser fixture
 * session, which may hold a database without an open connection between web-child restarts.
 */
export const STALE_ALLOCATION_POLICY: SweepPolicy = {
  testDatabasePattern: '^intake_test_[0-9a-f]{32}$',
  testDatabaseHours: 72,
  templatePattern: '^intake_template_[0-9a-f]{32}$',
  templateDays: 7,
  stagingPattern: '^intake_template_[0-9a-f]{32}_b[0-9a-f]{8}$',
}

export type SweepResult = {
  dropped: string[]
  /** `name: SQLSTATE` for each drop that failed. */
  failures: string[]
  /** True when templates were left for a later run because a build held their lock. */
  templatesSkipped: boolean
}

/** `skip` leaves templates for a later run rather than waiting behind a build. */
export type BusyLock = 'wait' | 'skip'

type Candidate = { datname: string; datistemplate: boolean }

/**
 * Unconnected databases matching `pattern` created more than `minimumAge` ago, plus any that an
 * interrupted drop left invalid (`datconnlimit = -2`), which PostgreSQL will only drop.
 */
async function unconnectedDatabases(admin: PoolClient, pattern: string, minimumAge: string | null) {
  // Age comes from the `PG_VERSION` file written at creation, under `base/` (`pg_default`); a
  // database in another tablespace has no age and is only dropped if invalid.
  const result = await admin.query<Candidate>(
    `
      SELECT d.datname, d.datistemplate
      FROM pg_database d
      CROSS JOIN LATERAL (
        SELECT now() - (pg_stat_file('base/' || d.oid || '/PG_VERSION', true)).modification AS age
      ) created
      WHERE d.datname ~ $1
        AND ($2::interval IS NULL OR d.datconnlimit = -2 OR created.age > $2::interval)
        AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.datid = d.oid)
      ORDER BY d.datname
    `,
    [pattern, minimumAge],
  )
  return result.rows
}

function dropFailure(name: string, error: unknown): string {
  const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown'
  return `${name}: ${code}`
}

async function dropDatabase(admin: PoolClient, candidate: Candidate) {
  const identifier = escapeIdentifier(candidate.datname)
  if (candidate.datistemplate) {
    await admin.query(`ALTER DATABASE ${identifier} WITH IS_TEMPLATE false`)
  }
  await admin.query(`DROP DATABASE ${identifier}`)
}

async function dropAll(admin: PoolClient, candidates: Candidate[], sweep: SweepResult) {
  for (const candidate of candidates) {
    try {
      await dropDatabase(admin, candidate)
      sweep.dropped.push(candidate.datname)
    } catch (error) {
      sweep.failures.push(dropFailure(candidate.datname, error))
    }
  }
}

async function takeAdvisoryLock(session: PoolClient, lock: string, busy: BusyLock) {
  if (busy === 'wait') {
    await waitForAdvisoryLock(session, lock)
    return true
  }
  const attempt = await session.query<{ acquired: boolean }>(
    `SELECT pg_try_advisory_lock(${lock}) AS acquired`,
  )
  return attempt.rows[0].acquired
}

/**
 * Holds `lock` on one checked-out session for the whole of `work`, and reports whether it ran.
 * `Pool.query` discards its session after a failed statement, which would silently release the
 * lock between drops.
 */
export async function withAdvisoryLock(
  admin: Pool,
  lock: string,
  work: (session: PoolClient) => Promise<void>,
  busy: BusyLock = 'wait',
): Promise<boolean> {
  const session = await admin.connect()
  // A dropped session fails its next query; without a listener its socket error would crash.
  session.on('error', () => {})
  try {
    if (!(await takeAdvisoryLock(session, lock, busy))) {
      return false
    }
    await work(session)
    await session.query(`SELECT pg_advisory_unlock(${lock})`)
    return true
  } finally {
    // Ending the session releases the lock if `work` or the unlock failed.
    session.release(true)
  }
}

/**
 * Drops test databases, templates and template staging databases that interrupted runs left on the
 * shared server. Concurrent sweeps take turns, and templates are dropped under the lock that
 * builds and repairs them. A drop that fails, for example because something connected meanwhile,
 * is recorded and left for a later run. With `busyTemplateLock: 'skip'`, templates are left
 * for a later run while a build holds their lock.
 */
export async function sweepStaleAllocations(
  admin: Pool,
  currentTemplate: string,
  policy: SweepPolicy = STALE_ALLOCATION_POLICY,
  options: { busyTemplateLock?: BusyLock } = {},
): Promise<SweepResult> {
  const sweep: SweepResult = { dropped: [], failures: [], templatesSkipped: false }

  await withAdvisoryLock(admin, SWEEP_LOCK, async (session) => {
    const testDatabases = await unconnectedDatabases(
      session,
      policy.testDatabasePattern,
      `${policy.testDatabaseHours} hours`,
    )
    await dropAll(session, testDatabases, sweep)
  })

  const templatesSwept = await withAdvisoryLock(
    admin,
    TEMPLATE_LOCK,
    async (session) => {
      const templates = await unconnectedDatabases(
        session,
        policy.templatePattern,
        `${policy.templateDays} days`,
      )
      const otherTemplates = templates.filter((template) => template.datname !== currentTemplate)
      // Any age: under this lock no build is in progress, and no age lookup is needed.
      const staging = await unconnectedDatabases(session, policy.stagingPattern, null)
      await dropAll(session, [...otherTemplates, ...staging], sweep)
    },
    options.busyTemplateLock,
  )
  sweep.templatesSkipped = !templatesSwept
  return sweep
}
