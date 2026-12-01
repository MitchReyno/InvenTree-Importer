import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { escapeIdentifier, Pool, type PoolClient } from 'pg'
import { database } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.ts'

export const TEMPLATE_PREFIX = 'intake_template_'
const TEMPLATE_BUILD_LOCK = "hashtextextended('bench-intake-test-template',0)"
const MIGRATIONS = new URL('../../migrations/', import.meta.url)
const MIGRATION_RUNNER = new URL('../../src/operations/migrate.ts', import.meta.url)
let migratedTemplate: Promise<string> | undefined

/** The owned loopback admin URL that PG and process tests allocate databases through. */
export function testAdminUrl(): URL {
  const url = process.env.INTAKE_TEST_ADMIN_URL
  if (!url || process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE !== 'owned-sandbox') {
    throw new Error('explicit_owned_test_database_required')
  }
  const parsed = new URL(url)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (!loopback || parsed.pathname !== '/postgres') {
    throw new Error('test_database_must_be_local_admin')
  }
  return parsed
}

/** Names the template after the migrations and their runner, so any schema change builds a new one. */
export async function migratedTemplateName(): Promise<string> {
  const digest = createHash('sha256')
  const names = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort()
  for (const name of names) {
    digest.update(name)
    digest.update(await readFile(new URL(name, MIGRATIONS)))
  }
  digest.update(await readFile(MIGRATION_RUNNER))
  return `${TEMPLATE_PREFIX}${digest.digest('hex').slice(0, 32)}`
}

async function migrateNewTemplate(client: PoolClient, adminUrl: URL, name: string) {
  const building = `${name}_building`
  await client.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(building)}`)
  await client.query(`CREATE DATABASE ${escapeIdentifier(building)}`)

  const buildingUrl = new URL(adminUrl)
  buildingUrl.pathname = `/${building}`
  const template = database(buildingUrl.toString(), 1)
  try {
    await migrate(template.pool)
  } finally {
    await template.close()
  }

  // Cloning fails while anything is connected to the template, so it refuses connections.
  await client.query(
    `ALTER DATABASE ${escapeIdentifier(building)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`,
  )
  // Renaming last means no test can clone a partly migrated template.
  await client.query(
    `ALTER DATABASE ${escapeIdentifier(building)} RENAME TO ${escapeIdentifier(name)}`,
  )
}

async function buildMigratedTemplate(adminUrl: URL, name: string) {
  const admin = new Pool({ connectionString: adminUrl.toString(), max: 1 })
  try {
    const client = await admin.connect()
    try {
      // Test files run in parallel processes; the first to take the lock builds the template.
      await client.query(`SELECT pg_advisory_lock(${TEMPLATE_BUILD_LOCK})`)
      const existing = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])
      if (!existing.rowCount) {
        await migrateNewTemplate(client, adminUrl, name)
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock(${TEMPLATE_BUILD_LOCK})`)
      client.release()
    }
  } finally {
    await admin.end()
  }
}

async function ensureMigratedTemplate(adminUrl: URL): Promise<string> {
  migratedTemplate ??= migratedTemplateName().then(async (name) => {
    await buildMigratedTemplate(adminUrl, name)
    return name
  })
  try {
    return await migratedTemplate
  } catch (error) {
    migratedTemplate = undefined
    throw error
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
  let createDatabase = `CREATE DATABASE ${name}`
  if (options.migrate !== false) {
    const template = await ensureMigratedTemplate(parsed)
    createDatabase = `CREATE DATABASE ${name} TEMPLATE ${escapeIdentifier(template)}`
  }

  const admin = new Pool({ connectionString: parsed.toString(), max: 1 })
  try {
    await admin.query(createDatabase)
  } catch (error) {
    await admin.end()
    throw error
  }
  parsed.pathname = `/${name}`
  const db = database(parsed.toString())
  return {
    ...db,
    url: parsed.toString(),
    name,
    async dispose() {
      await db.close()
      await admin.query(`DROP DATABASE ${name}`)
      await admin.end()
    },
  }
}
export async function seedAuthority(
  pool: Pool,
  options: { profile?: 'protected-read-only' | 'owned-disposable'; contextHash?: Buffer } = {},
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
