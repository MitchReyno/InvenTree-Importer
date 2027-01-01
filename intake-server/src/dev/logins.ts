import { randomUUID } from 'node:crypto'
import { escapeIdentifier, type Pool } from 'pg'
import { grantAccess } from '#/access/grants.ts'
import { PROCESSING_CONNECTION_LIMIT } from '#/agents/raw-output/storage.service.ts'
import { grantCapture, grantCaptureRead } from '#/capture/grants.ts'
import { grantMedia } from '#/media/grants.ts'
import { grantFoundation, grantProjection } from '#/operations/grants.ts'
import { grantProcessing, reportProcessingGrant } from '#/processing/grants.ts'
import { generatePassword, rolePasswordSql } from '#/redaction/secrets.ts'
import { grantManual } from '#/review/grants.ts'
import { logRole } from './allocation-log.ts'
import { WEB_CONNECTION_LIMIT } from './connection-limit.ts'
import { grantFake } from './fake-grants.ts'

/** The processes that connect as a role of their own. */
export type LoginPurpose =
  'api' | 'processing' | 'media' | 'runner' | 'apply' | 'scheduler' | 'fake'

const CONNECTION_LIMITS: Readonly<Record<LoginPurpose, number>> = {
  api: WEB_CONNECTION_LIMIT,
  processing: PROCESSING_CONNECTION_LIMIT,
  media: 6,
  runner: 6,
  apply: 6,
  // The runner's own pool and DBOS's share it.
  scheduler: 12,
  fake: 4,
}

/** Gives a role what its process needs on `pool`'s database. Applying it again changes nothing. */
export async function grantLogin(pool: Pool, name: string, purpose: LoginPurpose) {
  switch (purpose) {
    case 'api':
      await grantFoundation(pool, name)
      await grantAccess(pool, name)
      await grantCapture(pool, name)
      await grantManual(pool, name, 'api')
      await grantMedia(pool, name, 'api')
      await grantProcessing(pool, name)
      return
    case 'processing':
      reportProcessingGrant(name, await grantProcessing(pool, name, 'runner'))
      return
    case 'media':
      await grantMedia(pool, name, 'decoder')
      await grantProjection(pool, name)
      await grantCaptureRead(pool, name)
      await pool.query(`GRANT UPDATE(revision) ON media_batch TO ${escapeIdentifier(name)}`)
      return
    case 'runner':
    case 'apply':
      await grantManual(pool, name, purpose)
      return
    case 'scheduler': {
      const current = await pool.query<{ name: string }>('SELECT current_database() AS name')
      await pool.query(
        `GRANT CREATE ON DATABASE ${escapeIdentifier(current.rows[0]!.name)} TO ${escapeIdentifier(name)}`,
      )
      return
    }
    case 'fake':
      await grantFake(pool, name)
  }
}

/** A new restricted role with no grants, and its own URL for the database `databaseUrl` names. */
export async function createLogin(pool: Pool, databaseUrl: string, connectionLimit: number) {
  const name = `intake_${randomUUID().replaceAll('-', '')}`
  const password = generatePassword()
  logRole(name)
  await pool.query(
    `CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${connectionLimit}; ${rolePasswordSql(name, password)}`,
  )
  const url = new URL(databaseUrl)
  url.username = name
  url.password = password
  return { name, url: url.toString() }
}

/** A new role for one of the app's processes, with its grants. Returns its URL. */
export async function provisionLogin(pool: Pool, databaseUrl: string, purpose: LoginPurpose) {
  const login = await createLogin(pool, databaseUrl, CONNECTION_LIMITS[purpose])
  await grantLogin(pool, login.name, purpose)
  return login.url
}
