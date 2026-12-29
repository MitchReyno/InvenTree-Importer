import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { readdir, readFile } from 'node:fs/promises'
import { DatabaseError, escapeIdentifier, escapeLiteral, Pool, type PoolClient } from 'pg'
import { database, transaction } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.service.ts'
import { MIGRATION_FILE_NAME } from '#/operations/migration-files.ts'

export const TEMPLATE_PREFIX = 'intake_template_'
/** Held to build, repair or drop a template, so those steps never interleave across processes. */
export const TEMPLATE_LOCK = "hashtextextended('bench-intake-test-template',0)"
/** Bounds each admin statement, such as database DDL waiting behind another session. */
const ADMIN_STATEMENT_TIMEOUT_MS = 120_000
/** Client-side bound, for a connection that stalls without closing; the server's comes first. */
const ADMIN_QUERY_TIMEOUT_MS = ADMIN_STATEMENT_TIMEOUT_MS + 10_000
/** Bounds waiting for a lock whose holder may run a whole build of individually bounded steps. */
export const LOCK_WAIT_MS = 600_000
const LOCK_RETRY_MS = 250
/** Bounds connecting to a server that never completes startup; a busy shared one took over 10 s. */
const ADMIN_CONNECT_TIMEOUT_MS = 60_000
const INVALID_DATABASE_CONNECTION_LIMIT = -2
/** `CREATE DATABASE` refusals for a missing template or one an interrupted drop left invalid. */
const TEMPLATE_UNUSABLE_CODES = ['3D000', '55000']
/** Another session still has the database open, so a rename or a template copy has to wait. */
const DATABASE_IN_USE = '55006'
const FORMED_TEMPLATE_NAME = /^intake_formed_[0-9]+_[0-9a-f]{16}$/
const FORMED_ROLE_NAME = /^intake_[a-z0-9_]{1,55}$/
/** Held while one process drops sealed batches another process left. A stopping worker does not take it. */
export const FORMED_TEMPLATE_LOCK = "hashtextextended('bench-intake-formed-batch', 0)"
const MIGRATIONS = new URL('../../migrations/', import.meta.url)
// Read alongside the `migrate` import above, so the digest names the runner this process executes.
const MIGRATION_RUNNER_BYTES = Buffer.concat(
  ['migrate.service.ts', 'migrations.repository.ts', 'migration-files.ts'].map((name) =>
    readFileSync(new URL(`../../src/operations/${name}`, import.meta.url)),
  ),
)
let pinnedManifest: Promise<TemplateManifest> | undefined
let migratedTemplate: Promise<string> | undefined

/** The owned loopback admin URL that PG and process tests allocate databases through. */
export function testAdminUrl(): URL {
  const url = process.env.INTAKE_TEST_ADMIN_URL
  if (!url || process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE !== 'owned-sandbox') {
    throw new Error('explicit_owned_test_database_required')
  }
  const parsed = new URL(url)
  // `socket:` URLs and query parameters such as `host` make the driver connect somewhere other
  // than the loopback authority checked here.
  const postgresScheme = ['postgres:', 'postgresql:'].includes(parsed.protocol)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  const endpointOverride = parsed.search !== ''
  if (!postgresScheme || !loopback || endpointOverride || parsed.pathname !== '/postgres') {
    throw new Error('test_database_must_be_local_admin')
  }
  return parsed
}

async function tryLock(session: PoolClient, lock: string): Promise<boolean> {
  try {
    const attempt = await session.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(${lock}) AS acquired`,
    )
    return attempt.rows[0].acquired
  } catch (error) {
    session.release(true)
    throw error
  }
}

/**
 * A checked-out session holding `lock`, or null once `waitMs` passes without it (one attempt when
 * `waitMs` is 0). Between attempts the session is closed: a waiter holding a connection could take
 * the last one the lock holder needs. No attempt starts after the deadline; one already started
 * can overrun it by at most its connect and statement timeouts. The caller ends the session with
 * `release(true)`, which also releases the lock.
 */
export async function lockedSession(
  admin: Pool,
  lock: string,
  waitMs = LOCK_WAIT_MS,
): Promise<PoolClient | null> {
  const deadline = performance.now() + waitMs
  for (;;) {
    const session = await admin.connect()
    // A dropped session fails its next query; without a listener its socket error would crash.
    session.on('error', () => {})
    if (await tryLock(session, lock)) {
      return session
    }
    session.release(true)
    if (performance.now() + LOCK_RETRY_MS > deadline) {
      return null
    }
    await sleep(LOCK_RETRY_MS)
    // A delayed timer must not start an attempt after the deadline.
    if (performance.now() > deadline) {
      return null
    }
  }
}

export function adminPool(adminUrl: URL): Pool {
  const pool = new Pool({
    connectionString: adminUrl.toString(),
    max: 1,
    connectionTimeoutMillis: ADMIN_CONNECT_TIMEOUT_MS,
    statement_timeout: ADMIN_STATEMENT_TIMEOUT_MS,
    query_timeout: ADMIN_QUERY_TIMEOUT_MS,
  })
  // The pool discards an idle client whose socket drops; without a listener the event would
  // crash the test worker before its cleanup runs.
  pool.on('error', () => {})
  return pool
}

/**
 * Connects to a database being provisioned with the admin pool's bounds, so a stuck migration
 * fails the build and releases the template lock instead of holding it.
 */
function provisioningPool(url: URL): Pool {
  const pool = new Pool({
    connectionString: url.toString(),
    max: 1,
    connectionTimeoutMillis: ADMIN_CONNECT_TIMEOUT_MS,
    statement_timeout: ADMIN_STATEMENT_TIMEOUT_MS,
    query_timeout: ADMIN_QUERY_TIMEOUT_MS,
    idle_in_transaction_session_timeout: ADMIN_STATEMENT_TIMEOUT_MS,
  })
  pool.on('error', () => {})
  return pool
}

/** Rethrows `error` after `cleanup`, keeping both if the cleanup fails too. */
async function rethrowAfter(error: unknown, cleanup: () => Promise<unknown>): Promise<never> {
  try {
    await cleanup()
  } catch (cleanupError) {
    throw new AggregateError([error, cleanupError], 'cleanup_failed_after_error')
  }
  throw error
}

type TemplateManifest = {
  name: string
  /** Each migration `migrate()` applies, with the SHA-256 it records in `schema_migration`. */
  ledger: { name: string; sha256: string }[]
}

/** Names the template after the migrations and their runner, so any schema change builds a new one. */
async function templateManifest(): Promise<TemplateManifest> {
  const digest = createHash('sha256')
  const ledger: TemplateManifest['ledger'] = []
  const names = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort()
  for (const name of names) {
    const bytes = await readFile(new URL(name, MIGRATIONS))
    digest.update(name)
    digest.update(bytes)
    if (MIGRATION_FILE_NAME.test(name)) {
      ledger.push({ name, sha256: createHash('sha256').update(bytes).digest('hex') })
    }
  }
  digest.update(MIGRATION_RUNNER_BYTES)
  return { name: `${TEMPLATE_PREFIX}${digest.digest('hex').slice(0, 32)}`, ledger }
}

export async function migratedTemplateName(): Promise<string> {
  return (await templateManifest()).name
}

/**
 * `migrate()` reads the files again, so a checkout that changes while the build waits for the lock
 * would publish a different schema under this digest. The applied ledger must match the hashed one.
 */
async function assertLedgerMatches(pool: Pool, expected: TemplateManifest['ledger']) {
  const applied = await pool.query<{ name: string; sha256: string }>(
    'SELECT name, sha256 FROM schema_migration',
  )
  // Sorted in JS, like the manifest, so the database collation cannot reorder names.
  const appliedLedger = applied.rows
    .map((row) => ({ name: row.name, sha256: row.sha256 }))
    .sort((left, right) => (left.name < right.name ? -1 : 1))
  if (JSON.stringify(appliedLedger) !== JSON.stringify(expected)) {
    throw new Error('template_migrations_changed_during_build')
  }
}

async function migrateStagingDatabase(adminUrl: URL, name: string, manifest: TemplateManifest) {
  const stagingUrl = new URL(adminUrl)
  stagingUrl.pathname = `/${name}`
  const staging = provisioningPool(stagingUrl)
  try {
    await migrate(staging)
    await assertLedgerMatches(staging, manifest.ledger)
  } finally {
    await staging.end()
  }
}

/** This attempt's staging database, which a failed publish may have marked as a template. */
async function dropStagingDatabase(client: PoolClient, staging: string) {
  const existing = await client.query<{ datistemplate: boolean }>(
    'SELECT datistemplate FROM pg_database WHERE datname=$1',
    [staging],
  )
  if (!existing.rowCount) {
    return
  }
  if (existing.rows[0].datistemplate) {
    await client.query(`ALTER DATABASE ${escapeIdentifier(staging)} WITH IS_TEMPLATE false`)
  }
  await client.query(`DROP DATABASE ${escapeIdentifier(staging)}`)
}

/** Cloning fails while anything is connected to the template, so it refuses connections. */
const TEMPLATE_FLAGS = 'IS_TEMPLATE true ALLOW_CONNECTIONS false'

async function publishTemplate(client: PoolClient, staging: string, name: string) {
  // One transaction, so the name only ever appears fully migrated and flagged.
  await client.query('BEGIN')
  try {
    await client.query(`ALTER DATABASE ${escapeIdentifier(staging)} WITH ${TEMPLATE_FLAGS}`)
    await client.query(
      `ALTER DATABASE ${escapeIdentifier(staging)} RENAME TO ${escapeIdentifier(name)}`,
    )
    await client.query('COMMIT')
  } catch (error) {
    await rethrowAfter(error, () => client.query('ROLLBACK'))
  }
}

async function buildTemplateDatabase(
  client: PoolClient,
  adminUrl: URL,
  manifest: TemplateManifest,
) {
  const name = manifest.name
  // Unique per attempt: an earlier builder whose lock session died may still be migrating its
  // own staging database. The stale sweep reclaims abandoned ones once they disconnect.
  const staging = `${name}_b${randomBytes(4).toString('hex')}`
  await client.query(`CREATE DATABASE ${escapeIdentifier(staging)}`)
  try {
    await migrateStagingDatabase(adminUrl, staging, manifest)
    await publishTemplate(client, staging, name)
  } catch (error) {
    await rethrowAfter(error, () => dropStagingDatabase(client, staging))
  }
}

type TemplateState = 'missing' | 'invalid' | 'unflagged' | 'ready'

/** PostgreSQL 17 marks a database whose drop was interrupted with `datconnlimit = -2`. */
async function templateState(session: Pool | PoolClient, name: string): Promise<TemplateState> {
  const result = await session.query<{
    datistemplate: boolean
    datallowconn: boolean
    datconnlimit: number
  }>('SELECT datistemplate, datallowconn, datconnlimit FROM pg_database WHERE datname=$1', [name])
  if (!result.rowCount) {
    return 'missing'
  }
  const row = result.rows[0]
  if (row.datconnlimit === INVALID_DATABASE_CONNECTION_LIMIT) {
    return 'invalid'
  }
  if (!row.datistemplate || row.datallowconn) {
    return 'unflagged'
  }
  return 'ready'
}

async function buildMigratedTemplate(adminUrl: URL, manifest: TemplateManifest) {
  const admin = adminPool(adminUrl)
  try {
    // Test files run in parallel processes; the first to take the lock builds the template.
    // The session idles while another connection migrates staging; if it drops, its next query
    // fails the build. Ending the session releases the lock, even if a build step fails.
    const client = await lockedSession(admin, TEMPLATE_LOCK)
    if (!client) {
      throw new Error('template_lock_wait_timed_out')
    }
    try {
      const state = await templateState(client, manifest.name)
      if (state === 'invalid') {
        // An interrupted sweep leaves a database PostgreSQL will only drop.
        await client.query(`DROP DATABASE ${escapeIdentifier(manifest.name)}`)
      }
      if (state === 'missing' || state === 'invalid') {
        await buildTemplateDatabase(client, adminUrl, manifest)
      } else if (state === 'unflagged') {
        await client.query(
          `ALTER DATABASE ${escapeIdentifier(manifest.name)} WITH ${TEMPLATE_FLAGS}`,
        )
      }
    } finally {
      client.release(true)
    }
  } finally {
    await admin.end()
  }
}

/**
 * Pinned for the life of the process, so a rebuild after another checkout's sweep must reproduce
 * the schema this process started with; changed files fail the ledger check instead.
 */
async function processManifest(): Promise<TemplateManifest> {
  pinnedManifest ??= templateManifest()
  try {
    return await pinnedManifest
  } catch (error) {
    pinnedManifest = undefined
    throw error
  }
}

async function ensureMigratedTemplate(adminUrl: URL): Promise<string> {
  migratedTemplate ??= processManifest().then(async (manifest) => {
    await buildMigratedTemplate(adminUrl, manifest)
    return manifest.name
  })
  try {
    return await migratedTemplate
  } catch (error) {
    migratedTemplate = undefined
    throw error
  }
}

async function cloneMigratedTemplate(admin: Pool, adminUrl: URL, name: string) {
  const template = await ensureMigratedTemplate(adminUrl)
  try {
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${escapeIdentifier(template)}`)
  } catch (error) {
    // Another checkout's sweep may have dropped the template, or been interrupted mid-drop,
    // after this process built it. Only those explicit refusals are retried; the rebuild reuses a
    // template another worker has already repaired.
    const refusedTemplate =
      error instanceof DatabaseError && TEMPLATE_UNUSABLE_CODES.includes(error.code ?? '')
    if (!refusedTemplate) {
      throw error
    }
    migratedTemplate = undefined
    const rebuilt = await ensureMigratedTemplate(adminUrl)
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${escapeIdentifier(rebuilt)}`)
  }
}

/** Migration 0005 generates the media store identity once per database; a clone needs its own. */
async function regenerateMediaStoreIdentity(url: URL) {
  const pool = provisioningPool(url)
  try {
    await transaction(pool, async (client) => {
      // The identities are immutable to the application; replica mode skips those guard triggers.
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query('UPDATE media_store_identity SET store_id = gen_random_uuid()')
      await client.query('UPDATE agent_credential_owner SET owner_id = gen_random_uuid()')
    })
  } finally {
    await pool.end()
  }
}

type Provisioning = 'empty' | 'migrated' | 'cloned'

function formedTemplateName(name: string) {
  if (!FORMED_TEMPLATE_NAME.test(name)) {
    throw new Error('invalid_formed_template_name')
  }
  return escapeIdentifier(name)
}

/** Runs `statement` once a session on `databaseName` is gone. One retry, after those sessions end. */
async function statementWithoutOtherSessions(admin: Pool, databaseName: string, statement: string) {
  try {
    await admin.query(statement)
  } catch (error) {
    if (!(error instanceof DatabaseError) || error.code !== DATABASE_IN_USE) {
      throw error
    }
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [databaseName],
    )
    await admin.query(statement)
  }
}

function rolesFromComment(comment: string | null) {
  if (!comment?.startsWith('roles:')) {
    return []
  }
  const names = comment
    .slice('roles:'.length)
    .split(',')
    .filter((name) => name.length > 0)
  if (names.some((name) => !FORMED_ROLE_NAME.test(name))) {
    return []
  }
  return names
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/**
 * Clones a sealed `formedBatch` database. Unlike `isolatedDatabase`, this keeps the source's media
 * store identity: the copy is the same batch, and that path does not write blobs.
 */
export async function cloneFormedTemplate(templateName: string) {
  const template = formedTemplateName(templateName)
  const parsed = testAdminUrl()
  const name = `intake_test_${randomUUID().replaceAll('-', '')}`
  const admin = adminPool(parsed)
  logDatabase(name)
  try {
    await statementWithoutOtherSessions(
      admin,
      templateName,
      `CREATE DATABASE ${escapeIdentifier(name)} TEMPLATE ${template}`,
    )
  } catch (error) {
    await rethrowAfter(error, () => admin.end())
  }

  const url = new URL(parsed)
  url.pathname = `/${name}`
  const db = database(url.toString())

  async function dispose() {
    await disposeClosedDatabase(db, admin, () =>
      statementWithoutOtherSessions(admin, name, `DROP DATABASE ${escapeIdentifier(name)}`),
    )
  }

  function retainAsTemplate(_templateName: string, _roleNames: readonly string[]): Promise<void> {
    throw new Error('formed_clone_cannot_be_retained')
  }

  return { ...db, url: url.toString(), name, dispose, retainAsTemplate }
}

function throwReleaseFailures(failures: unknown[], message: string) {
  if (failures.length === 1) {
    throw failures[0]
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, message)
  }
}

/** Closes the pool, drops the database even if that close failed, then ends the admin pool. */
async function disposeClosedDatabase(
  db: { close: () => Promise<void> },
  admin: Pool,
  drop: () => Promise<void>,
) {
  const failures: unknown[] = []
  await db.close().catch((error: unknown) => {
    failures.push(error)
  })
  try {
    await drop()
  } catch (error) {
    failures.push(error)
  }
  await admin.end().catch((error: unknown) => {
    failures.push(error)
  })
  throwReleaseFailures(failures, 'test_database_dispose_failed')
}

/**
 * Drops one sealed database that no session has open, then the roles its comment names.
 * Roles are dropped only once the database is gone. `3D000` means another pass already dropped it.
 * One failure is returned so a later database is still dropped.
 */
async function dropClosedFormedTemplate(
  session: PoolClient,
  row: { datname: string; comment: string | null },
): Promise<unknown[]> {
  const failures: unknown[] = []
  // TODO(#1074): a failed probe skips later sealed databases.
  const open = await session.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 LIMIT 1', [
    row.datname,
  ])
  if (open.rowCount) {
    return failures
  }
  let gone = false
  try {
    await session.query(`DROP DATABASE ${escapeIdentifier(row.datname)}`)
    gone = true
  } catch (error) {
    if (error instanceof DatabaseError && error.code === '3D000') {
      gone = true
    } else {
      failures.push(error)
    }
  }
  if (!gone) {
    return failures
  }
  for (const role of rolesFromComment(row.comment)) {
    try {
      await session.query(`DROP ROLE ${role}`)
    } catch (error) {
      // A copy still grants this role. Dropping that copy does not drop the role.
      if (!(error instanceof DatabaseError) || error.code !== '2BP01') {
        failures.push(error)
      }
    }
  }
  return failures
}

/**
 * Drops sealed databases this process created. It does not take the sweep lock: two workers
 * stop together, and the one that loses that lock must still drop its own before the runner
 * kills it. A database another session has open is left.
 */
export async function dropOwnedFormedTemplates(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new Error('invalid_formed_template_pid')
  }
  const admin = adminPool(testAdminUrl())
  const session = await admin.connect()
  session.on('error', () => {})
  try {
    const found = await session.query<{ datname: string; comment: string | null }>(
      `SELECT datname, shobj_description(oid, 'pg_database') AS comment
       FROM pg_database
       WHERE datname ~ $1`,
      [`^intake_formed_${pid}_[0-9a-f]{16}$`],
    )
    const failures: unknown[] = []
    for (const row of found.rows) {
      failures.push(...(await dropClosedFormedTemplate(session, row)))
    }
    throwReleaseFailures(failures, 'formed_template_drop_failed')
  } finally {
    session.release()
    await admin.end()
  }
}

/**
 * Drops sealed `formedBatch` databases this process no longer has in `keep`, and ones whose
 * process id is gone. A database another session still has open is left. The lock is not waited
 * on: another process is already doing this pass. A stopping worker uses `dropOwnedFormedTemplates`
 * instead, so losing this lock does not leave its databases behind.
 */
export async function dropAbandonedFormedTemplates(pid: number, keep: ReadonlySet<string>) {
  const admin = adminPool(testAdminUrl())
  const session = await admin.connect()
  session.on('error', () => {})
  try {
    const attempt = await session.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(${FORMED_TEMPLATE_LOCK}) AS acquired`,
    )
    if (!attempt.rows[0].acquired) {
      return
    }
    try {
      const found = await session.query<{ datname: string; comment: string | null }>(
        `SELECT datname, shobj_description(oid, 'pg_database') AS comment
         FROM pg_database
         WHERE datname ~ '^intake_formed_[0-9]+_[0-9a-f]{16}$'`,
      )
      const failures: unknown[] = []
      for (const row of found.rows) {
        if (keep.has(row.datname)) {
          continue
        }
        const owner = Number(/^intake_formed_(\d+)_/.exec(row.datname)?.[1])
        const ours = owner === pid
        if (!ours && pidAlive(owner)) {
          continue
        }
        failures.push(...(await dropClosedFormedTemplate(session, row)))
      }
      throwReleaseFailures(failures, 'formed_template_drop_failed')
    } finally {
      await session.query(`SELECT pg_advisory_unlock(${FORMED_TEMPLATE_LOCK})`)
    }
  } finally {
    session.release()
    await admin.end()
  }
}

function provisioningFor(options: { migrate?: boolean; retainedDev?: true }): Provisioning {
  if (options.migrate === false) {
    return 'empty'
  }
  // Retained dev databases outlive the run, so they keep a full migration history of their own.
  if (options.retainedDev) {
    return 'migrated'
  }
  return 'cloned'
}

/** Test-only: names each database a run creates, so a teardown test can check it is gone. */
function logDatabase(name: string) {
  const log = process.env.INTAKE_TEST_DATABASE_LOG
  if (log) {
    appendFileSync(log, `${name}\n`)
  }
}

/** Test-only: names a role before it is created, so a killed fixture can still drop it. */
export function logTestRole(name: string) {
  const log = process.env.INTAKE_TEST_DATABASE_LOG
  if (log) {
    appendFileSync(log, `role ${name}\n`)
  }
}

/**
 * Clones migrated databases from one template per migrations digest instead of replaying every
 * migration per database. Historical-upgrade fixtures pass `migrate: false` for an empty database.
 */
export async function isolatedDatabase(
  options: { migrate?: boolean; restore?: true; retainedDev?: true } = {},
) {
  const parsed = testAdminUrl()
  let prefix = 'intake_test'
  if (options.restore) {
    prefix = 'intake_restore'
  } else if (options.retainedDev) {
    prefix = 'intake_dev'
  }
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`
  const provisioning = provisioningFor(options)

  const admin = adminPool(parsed)
  logDatabase(name)
  try {
    if (provisioning === 'cloned') {
      await cloneMigratedTemplate(admin, parsed, name)
    } else {
      await admin.query(`CREATE DATABASE ${name}`)
    }
  } catch (error) {
    await rethrowAfter(error, () => admin.end())
  }

  const url = new URL(parsed)
  url.pathname = `/${name}`
  const db = database(url.toString())

  async function dispose() {
    await disposeClosedDatabase(db, admin, async () => {
      await admin.query(`DROP DATABASE ${name}`)
    })
  }

  /**
   * Closes this database and keeps it, under `templateName`, with no sessions. `roleNames` are the
   * roles its grants name; they stay until the database is dropped. Later `cloneFormedTemplate`
   * copies it, and the copy grants its own roles.
   */
  async function retainAsTemplate(templateName: string, roleNames: readonly string[]) {
    const template = formedTemplateName(templateName)
    const roles = roleNames.map((role) => {
      if (!FORMED_ROLE_NAME.test(role)) {
        throw new Error('invalid_runtime_role')
      }
      return role
    })
    await db.close()
    // TODO(#1079): a failed retain after the pool is closed can leave the lead's roles.
    await statementWithoutOtherSessions(
      admin,
      name,
      `ALTER DATABASE ${escapeIdentifier(name)} RENAME TO ${template}`,
    )
    await admin.query(
      `COMMENT ON DATABASE ${template} IS ${escapeLiteral(`roles:${roles.join(',')}`)}`,
    )
    await admin.end()
  }

  try {
    if (provisioning === 'migrated') {
      await migrate(db.pool)
    } else if (provisioning === 'cloned') {
      await regenerateMediaStoreIdentity(url)
    }
  } catch (error) {
    await rethrowAfter(error, dispose)
  }
  return { ...db, url: url.toString(), name, dispose, retainAsTemplate }
}

export async function seedAuthority(
  pool: Pool,
  options: {
    profile?: 'protected-read-only' | 'owned-disposable' | 'designated-inventree'
    contextHash?: Buffer
  } = {},
) {
  const actor = randomUUID(),
    target = randomUUID(),
    context = randomUUID()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('INSERT INTO operator VALUES ($1,$2,$3)', [
      actor,
      'development',
      `fixture-${actor}`,
    ])
    await client.query('INSERT INTO target(id,current_context_id,profile) VALUES ($1,$2,$3)', [
      target,
      context,
      options.profile ?? 'owned-disposable',
    ])
    await client.query('INSERT INTO target_context VALUES ($1,$2,1,$3)', [
      context,
      target,
      options.contextHash ?? Buffer.alloc(32),
    ])
    await client.query('COMMIT')
  } finally {
    client.release()
  }
  return { actor, target, context }
}

/**
 * Applies the reviewed migrations before `stop` that the database doesn't have yet, as one
 * deployed before it.
 */
export async function migrateBefore(pool: Pool, stop: string) {
  const directory = new URL('../../migrations/', import.meta.url)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
  )
  const applied = await pool.query<{ name: string }>('SELECT name FROM schema_migration')
  const known = new Set(applied.rows.map((row) => row.name))
  const names = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name) && name < stop && !known.has(name))
    .sort()
  for (const name of names) {
    const sql = await readFile(new URL(name, directory), 'utf8')
    await pool.query(sql)
    await pool.query('INSERT INTO schema_migration VALUES ($1,$2)', [
      name,
      createHash('sha256').update(sql).digest('hex'),
    ])
  }
}
