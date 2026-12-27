import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { isolatedDatabase } from '#test/support/database.ts'
import { grantExecutor } from './grants.ts'

useSystemClock()

describe('grants', () => {
  test('approving asks for provenance files and applying writes them, neither the other’s', async (t) => {
    const db = await isolatedDatabase()
    const roles = new Map<string, string>()
    testCleanup(t).after(async () => {
      for (const role of roles.values()) {
        await db.pool.query(`DROP OWNED BY ${role}`)
        await db.pool.query(`DROP ROLE ${role}`)
      }
      await db.dispose()
    })
    for (const purpose of ['approval', 'apply'] as const) {
      const role = `intake_${randomUUID().replaceAll('-', '')}`
      await db.pool.query(`CREATE ROLE ${role}`)
      roles.set(purpose, role)
      await grantExecutor(db.pool, role, purpose)
    }
    const may = async (purpose: string, table: string, privilege: string) =>
      (
        await db.pool.query('SELECT has_table_privilege($1,$2,$3) AS held', [
          roles.get(purpose),
          table,
          privilege,
        ])
      ).rows[0].held as boolean

    assert.isTrue(await may('approval', 'executor_record_file_request', 'INSERT'))
    assert.isTrue(await may('apply', 'executor_record_file_intent', 'INSERT'))
    assert.isFalse(await may('approval', 'executor_record_file_intent', 'INSERT'))
    assert.isFalse(await may('apply', 'executor_record_file_request', 'INSERT'))
    assert.isFalse(await may('apply', 'executor_record_file', 'UPDATE'))
  })
})
