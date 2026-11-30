import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { database } from '#/db/database.ts'
import { migrate } from '#/operations/migrate.ts'

/** Historical-upgrade fixtures may provision an empty random database explicitly. */
export async function isolatedDatabase(
  options: { migrate?: boolean; restore?: true; retainedDev?: true } = {},
) {
  const url = process.env.INTAKE_TEST_ADMIN_URL
  if (!url || process.env.INTAKE_TEST_ALLOW_CREATE_DATABASE !== 'owned-sandbox')
    throw new Error('explicit_owned_test_database_required')
  const parsed = new URL(url)
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
    parsed.pathname !== '/postgres'
  )
    throw new Error('test_database_must_be_local_admin')
  let prefix = 'intake_test'
  if (options.restore) {
    prefix = 'intake_restore'
  } else if (options.retainedDev) {
    prefix = 'intake_dev'
  }
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`
  const admin = new Pool({ connectionString: url, max: 1 })
  await admin.query(`CREATE DATABASE ${name}`)
  parsed.pathname = `/${name}`
  const db = database(parsed.toString())
  try {
    if (options.migrate !== false) {
      await migrate(db.pool)
    }
  } catch (error) {
    await db.close()
    await admin.query(`DROP DATABASE ${name}`)
    await admin.end()
    throw error
  }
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

/** Applies the reviewed migrations before `stop`, as a database deployed before it. */
export async function migrateBefore(pool: Pool, stop: string) {
  const directory = new URL('../../migrations/', import.meta.url)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
  )
  const names = (await readdir(directory))
    .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name) && name < stop)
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
