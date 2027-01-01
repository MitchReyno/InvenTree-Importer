import { useSystemClock } from '#test/support/clocks.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ownedResources } from '@invimport/test-kit/owned'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { migrate } from '#/operations/migrate.service.ts'
import { testAdminUrl } from '#test/support/database.ts'
import {
  dropLoggedAllocations,
  loggedAllocations,
  remainingAllocations,
} from '#test/support/dev-allocations.ts'
import { createRetainedDatabase } from './retained-database.ts'

vi.mock('#/operations/migrate.service.ts', async (original) => {
  const actual = await original<{ migrate: typeof migrate }>()
  return { ...actual, migrate: vi.fn(actual.migrate) }
})

useSystemClock()

describe('retained-database', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function allocationLog(t: Parameters<typeof ownedResources>[0]) {
    const own = ownedResources(t)
    const root = await mkdtemp(join(tmpdir(), 'retained-database-'))
    own(() => rm(root, { recursive: true, force: true }))
    const log = join(root, 'allocations.log')
    vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
    own(() => dropLoggedAllocations(log))
    return log
  }

  test('a new database is migrated, and one dropped is gone', { timeout: 60000 }, async (t) => {
    const log = await allocationLog(t)
    const db = await createRetainedDatabase(testAdminUrl())
    const allocations = await loggedAllocations(log)

    assert.deepEqual(allocations, { databases: [db.name], roles: [] })
    assert.strictEqual(new URL(db.url).pathname, `/${db.name}`)
    assert.strictEqual((await db.pool.query('SELECT 1 FROM executor_deployment')).rowCount, 0)
    assert.deepEqual(await remainingAllocations(allocations), [db.name])

    await db.drop()
    assert.deepEqual(await remainingAllocations(allocations), [])
  })

  test('a database whose migrations fail is dropped, and the failure reported', async (t) => {
    const log = await allocationLog(t)
    vi.mocked(migrate).mockRejectedValueOnce(new Error('migration_drift'))

    await expect(createRetainedDatabase(testAdminUrl())).rejects.toThrow('migration_drift')

    const allocations = await loggedAllocations(log)
    assert.strictEqual(allocations.databases.length, 1)
    assert.deepEqual(await remainingAllocations(allocations), [])
  })
})
