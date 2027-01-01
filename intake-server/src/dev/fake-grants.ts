import type { Pool } from 'pg'

/** What the mock's role may do with each kind of relation the fake keeps, by `pg_class.relkind`. */
const PRIVILEGES: Readonly<Record<string, string>> = {
  r: 'SELECT, INSERT, UPDATE, DELETE ON',
  v: 'SELECT ON',
  S: 'USAGE, SELECT ON SEQUENCE',
}

/** Lets the mock's own role use the fake's tables, views and sequences, and nothing else. */
export async function grantFake(pool: Pool, role: string) {
  const relations = await pool.query<{ name: string; kind: string }>(
    `SELECT relname AS name, relkind AS kind FROM pg_class
     WHERE relnamespace = 'public'::regnamespace
       AND relname LIKE 'fake\\_%' AND relkind = ANY ($1)`,
    [Object.keys(PRIVILEGES)],
  )
  for (const { name, kind } of relations.rows) {
    if (!/^fake_[a-z_]+$/.test(name)) {
      throw new Error('invalid_fake_relation')
    }
    await pool.query(`GRANT ${PRIVILEGES[kind]} ${name} TO ${role}`)
  }
}
