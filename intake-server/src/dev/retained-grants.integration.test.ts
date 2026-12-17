import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { migrate } from '#/operations/migrate.service.ts'
import { grantManual } from '#/review/grants.ts'
import { grantRetainedRunner } from '#/dev/retained-grants.ts'
import type { DevState } from '#/dev/state.ts'
import { isolatedDatabase, migrateBefore } from '#test/support/database.ts'

useSystemClock()

describe('dev-retained-grants', () => {
  test(
    'retained setup regrants the manual runner and apply roles for tables a later migration adds',
    { timeout: 60000 },
    async () => {
      const db = await isolatedDatabase({ migrate: false })
      const roles: string[] = []
      try {
        await migrateBefore(db.pool, '0065_effects_cutover.sql')
        const role = async (purpose: 'runner' | 'apply') => {
          const name = `intake_${randomUUID().replaceAll('-', '')}`
          roles.push(name)
          await db.pool.query(`CREATE ROLE ${name} LOGIN PASSWORD '${randomUUID()}'`)
          await grantManual(db.pool, name, purpose)
          const url = new URL(db.url)
          url.username = name
          return url.toString()
        }
        const runnerDatabaseUrl = await role('runner')
        const applyDatabaseUrl = await role('apply')
        await migrate(db.pool)
        const reads = async (name: string) =>
          (
            await db.pool.query(
              "SELECT has_table_privilege($1, 'executor_target_claim', 'SELECT') AS permitted",
              [name],
            )
          ).rows[0].permitted
        const [runner, apply] = roles
        assert.strictEqual(await reads(apply), false, 'migration alone grants nothing')
        const state = {
          version: 1,
          runnerConfig: { runnerDatabaseUrl, applyDatabaseUrl },
        } as unknown as DevState
        await grantRetainedRunner(db.pool, state)
        assert.strictEqual(await reads(runner), true)
        assert.strictEqual(await reads(apply), true)
        const binds = await db.pool.query(
          "SELECT has_table_privilege($1, 'executor_target_claim', 'INSERT') AS permitted",
          [apply],
        )
        assert.strictEqual(binds.rows[0].permitted, true, 'the apply role binds the claim location')
      } finally {
        for (const name of roles) {
          await db.pool.query(`DROP OWNED BY ${name}`)
          await db.pool.query(`DROP ROLE ${name}`)
        }
        await db.dispose()
      }
    },
  )
})
