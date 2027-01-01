import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test, vi } from 'vitest'
import { logDatabase, logRole } from './allocation-log.ts'

describe('allocation-log', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('databases and roles are appended where a test asks, and nowhere otherwise', async () => {
    const root = await mkdtemp(join(tmpdir(), 'allocation-log-'))
    try {
      const log = join(root, 'allocations.log')
      vi.stubEnv('INTAKE_TEST_DATABASE_LOG', undefined)
      logDatabase('intake_dev_unlogged')
      vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
      logDatabase('intake_dev_one')
      logRole('intake_two')

      assert.strictEqual(await readFile(log, 'utf8'), 'intake_dev_one\nrole intake_two\n')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
