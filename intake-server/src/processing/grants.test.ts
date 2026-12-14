import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Pool } from 'pg'
import { grantProcessing } from '#/processing/grants.ts'
import { describe } from 'node:test'

describe('grants', () => {
  /**
   * A provisioner that may grant on the tables but not set a superuser parameter: PostgreSQL refuses
   * `ALTER ROLE ... SET log_parameter_max_length` with 42501 for a role without that right.
   */
  function delegatedProvisioner() {
    const statements: string[] = []
    const pool = {
      query: async (sql: string) => {
        statements.push(sql)
        if (sql.includes('log_parameter_max_length')) {
          throw Object.assign(new Error('permission denied to set parameter'), { code: '42501' })
        }
        return { rows: [], rowCount: 0 }
      },
    }
    return { pool: pool as unknown as Pool, statements }
  }

  test('a provisioner that cannot set the log limits still grants the runner everything else', async () => {
    const { pool, statements } = delegatedProvisioner()
    const outcome = await grantProcessing(pool, 'intake_delegated', 'runner')
    // The refused settings come last, after every grant.
    assert.match(statements.at(-1)!, /log_parameter_max_length/)
    assert.ok(statements.slice(0, -1).some((sql) => sql.includes('agent_session_raw_output')))
    assert.equal((outcome.parameterLoggingUnset as { code?: string }).code, '42501')
  })

  test('any other provisioning failure of the log limits is not hidden', async () => {
    const pool = {
      query: async (sql: string) => {
        if (sql.includes('log_parameter_max_length')) {
          throw Object.assign(new Error('connection lost'), { code: '08006' })
        }
        return { rows: [], rowCount: 0 }
      },
    } as unknown as Pool
    await assert.rejects(grantProcessing(pool, 'intake_delegated', 'runner'), {
      message: 'connection lost',
    })
  })
})
