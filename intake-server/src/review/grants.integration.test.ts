import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { isolatedDatabase } from '#test/support/database.ts'
import { grantManual } from './grants.ts'

useSystemClock()

describe('grants', () => {
  test('only the API keeps a preparation’s basis and answers given by hand, and only the runner ends a request for files', async (t) => {
    const db = await isolatedDatabase()
    const roles = new Map<string, string>()
    testCleanup(t).after(async () => {
      for (const role of roles.values()) {
        await db.pool.query(`DROP OWNED BY ${role}`)
        await db.pool.query(`DROP ROLE ${role}`)
      }
      await db.dispose()
    })
    for (const purpose of ['api', 'runner', 'apply'] as const) {
      const role = `intake_${randomUUID().replaceAll('-', '')}`
      await db.pool.query(`CREATE ROLE ${role}`)
      roles.set(purpose, role)
      await grantManual(db.pool, role, purpose)
    }
    const holders = async (table: string, column: string, privilege: string) => {
      const held: string[] = []
      for (const [purpose, role] of roles) {
        const { rows } = await db.pool.query('SELECT has_column_privilege($1,$2,$3,$4) AS held', [
          role,
          table,
          column,
          privilege,
        ])
        if (rows[0].held) {
          held.push(purpose)
        }
      }
      return held
    }
    const basis = 'manual_preparation_record_basis'
    const archive = 'manual_preparation_archive'
    const request = 'executor_record_file_request'
    const byHand = 'manual_hand_record'

    assert.deepEqual(await holders(basis, 'basis_bytes', 'INSERT'), ['api'])
    assert.deepEqual(await holders(basis, 'basis_bytes', 'SELECT'), ['api', 'runner', 'apply'])
    assert.deepEqual(await holders(archive, 'list_bytes', 'INSERT'), ['api'])
    assert.deepEqual(await holders(archive, 'list_bytes', 'SELECT'), ['api', 'runner', 'apply'])
    assert.deepEqual(await holders(byHand, 'answer', 'INSERT'), ['api'])
    assert.deepEqual(await holders(byHand, 'answer', 'SELECT'), ['api', 'runner', 'apply'])
    assert.deepEqual(await holders(byHand, 'answer', 'UPDATE'), [])
    assert.deepEqual(await holders(request, 'run_id', 'INSERT'), ['api', 'runner'])
    assert.deepEqual(await holders(request, 'state', 'UPDATE'), ['runner'])
    assert.deepEqual(await holders(request, 'stop_requested', 'UPDATE'), ['api'])
  })
})
