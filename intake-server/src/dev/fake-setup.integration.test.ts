import { useSystemClock } from '#test/support/clocks.ts'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, describe, test, vi } from 'vitest'
import { ownedResources } from '@invimport/test-kit/owned'
import { database } from '#/db/database.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { testAdminUrl } from '#test/support/database.ts'
import { dropLoggedAllocations } from '#test/support/dev-allocations.ts'
import { fakeState } from './fake-setup.ts'
import { readDevState } from './state.ts'

useSystemClock()

describe('fake-setup', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test(
    'the deployment setup saves is the one its gate lets write and its runner is bound to',
    { timeout: 60000 },
    async (t) => {
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'fake-setup-')))
      own(() => rm(root, { recursive: true, force: true }))
      await mkdir(join(root, 'retained'), { mode: 0o700 })

      const log = join(root, 'allocations.log')
      vi.stubEnv('INTAKE_TEST_DATABASE_LOG', log)
      own(() => dropLoggedAllocations(log))

      const state = await fakeState(root, testAdminUrl())
      await writeFile(join(root, 'app.json'), JSON.stringify(state), { mode: 0o600 })
      assert.deepEqual(await readDevState(root), state)

      const activation = await new ExternalGate(state.runnerConfig.gateRoot).activation()
      const runner = database(state.runnerConfig.runnerDatabaseUrl, 1)
      try {
        const saved = await runner.pool.query('SELECT * FROM executor_deployment')
        assert.deepEqual(saved.rows, [
          {
            id: activation.deploymentId,
            epoch: activation.epoch,
            target_id: state.identity.target,
            context_id: state.identity.context,
            origin: state.runnerConfig.profile.origin,
            continuity: activation.continuity,
            build: activation.build,
            capability: activation.capability,
          },
        ])
      } finally {
        await runner.close()
      }
      assert.strictEqual(state.runnerConfig.deploymentId, activation.deploymentId)
    },
  )
})
