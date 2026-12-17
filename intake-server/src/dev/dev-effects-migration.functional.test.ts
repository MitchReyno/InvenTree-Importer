import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomBytes } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical } from '@invimport/contracts/json'
import { migrateDevEffects } from '#/dev/effects-migration.ts'
import { readDevState, type FakeDevState } from '#/dev/state.ts'
import { EFFECTS_CAPABILITY, STAGE_EFFECTS_CAPABILITY } from '#/execution/effects/effects-plan.ts'
import { EFFECTS_ACTIVATION_ENABLED } from '#/operations/effects-activation.service.ts'
import { readRunnerConfig } from '#/review/runner-config.ts'
import { manualFixture } from '#test/support/manual.ts'
import { approved, dispatch, prepared, recover, run, start } from '#test/support/effects-cutover.ts'

useSystemClock()

describe('dev-effects-migration', () => {
  /**
   * A stock `owned-fake-effects/1` development state, as `dev/setup.ts`'s first setup writes it, over
   * a disposable fixture database and owned fake.
   */
  async function stockDevState(options: { symlinkedRetained?: boolean } = {}) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-dev-effects-')))
    const retained = join(root, 'retained')
    await mkdir(retained, { mode: 0o700 })
    const fixture = await manualFixture({ media: true, effects: true, retainedRoot: retained })
    const state: FakeDevState = {
      version: 1,
      databaseName: fixture.db.name,
      identity: fixture.identity,
      apiUrl: fixture.api.url,
      processingUrl: fixture.api.url,
      mediaUrl: fixture.api.url,
      fakeUrl: fixture.api.url,
      runnerConfig: fixture.runnerConfig,
      runnerConfigPath: fixture.runnerConfigPath,
      blobRoot: join(retained, 'blobs'),
      channelSecret: randomBytes(32).toString('hex'),
    }
    await writeFile(join(root, 'app.json'), JSON.stringify(state), { mode: 0o600 })
    try {
      if (options.symlinkedRetained) {
        // Retained data moved to another volume after setup, reached through a symlink.
        await rename(retained, join(root, 'retained-volume'))
        await symlink(join(root, 'retained-volume'), retained)
      }
      const read = (await readDevState(root)) as FakeDevState
      assert.strictEqual(read.runnerConfig.profile.effectsCapability, EFFECTS_CAPABILITY)
    } catch (error) {
      // The fixture's servers would otherwise keep the test process alive.
      await fixture.dispose()
      throw error
    }
    return {
      root,
      fixture,
      migrate: (enabled = true) => migrateDevEffects(fixture.db.pool, root, { enabled }),
      async files() {
        const names = (await readdir(retained)).filter((name) => name.endsWith('.json')).sort()
        const contents: Record<string, string> = {
          'app.json': await readFile(join(root, 'app.json'), 'utf8'),
          'gate/activation.json': await readFile(join(retained, 'gate', 'activation.json'), 'utf8'),
        }
        for (const name of names) {
          contents[`retained/${name}`] = await readFile(join(retained, name), 'utf8')
        }
        return contents
      },
      async rows() {
        const query = async (sql: string) => (await fixture.db.pool.query(sql)).rows
        return {
          deployments: await query('SELECT * FROM executor_deployment ORDER BY id'),
          cutovers: await query('SELECT * FROM executor_effects_cutover ORDER BY id'),
          switches: await query('SELECT * FROM executor_effects_switch ORDER BY cutover_id'),
          // A fresh state starts unbound; only the enabled migration binds it.
          claims: await query('SELECT * FROM executor_target_claim ORDER BY target_id'),
        }
      },
      async dispose() {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      },
    }
  }

  test(
    'disabling effects activation leaves the dev state byte-identical',
    {
      timeout: 120000,
    },
    async () => {
      assert.strictEqual(EFFECTS_ACTIVATION_ENABLED, true)
      const dev = await stockDevState()
      try {
        const files = await dev.files()
        const rows = await dev.rows()
        await expect(dev.migrate(false)).rejects.toThrow(/effects_activation_disabled/)
        assert.deepEqual(await dev.files(), files)
        assert.deepEqual(await dev.rows(), rows)
      } finally {
        await dev.dispose()
      }
    },
  )

  test(
    'enabled, a retained stock /1 dev state with a settled run moves to /3, and that run stays verifiable',
    { timeout: 180000 },
    async () => {
      const dev = await stockDevState()
      const { fixture } = dev
      try {
        const capture = await fixture.seedCapture()
        const runId = await approved(fixture, await prepared(fixture, capture.batch, capture.a.id))
        await start(fixture, runId)
        assert.strictEqual((await dispatch(fixture, runId)).state, 'settled_complete')
        const earlierDeploymentId = fixture.runnerConfig.deploymentId

        assert.strictEqual(await dev.migrate(), 'migrated')
        const state = await readDevState(dev.root)
        assert.strictEqual(state.version, 1)
        const migrated = state as FakeDevState
        assert.strictEqual(
          migrated.runnerConfig.profile.effectsCapability,
          STAGE_EFFECTS_CAPABILITY,
        )
        assert.notStrictEqual(migrated.runnerConfig.deploymentId, earlierDeploymentId)
        assert.strictEqual(migrated.runnerConfig.gateRoot, fixture.runnerConfig.gateRoot)
        assert.strictEqual(
          canonical(await readRunnerConfig(migrated.runnerConfigPath)),
          canonical(migrated.runnerConfig),
        )
        const cutover = (await dev.rows()).cutovers[0]
        assert.strictEqual(cutover.deployment_id, migrated.runnerConfig.deploymentId)
        assert.strictEqual((await dev.rows()).switches.length, 1)
        assert.strictEqual(
          JSON.parse(await readFile(join(fixture.gateRoot, 'activation.json'), 'utf8'))
            .deploymentId,
          migrated.runnerConfig.deploymentId,
        )

        // The earlier deployment's runner is kept verify-only beside the /3 writer.
        assert.ok(migrated.verifyRunnerConfigPath, 'the verify-only runner is recorded')
        const verifyConfig = await readRunnerConfig(migrated.verifyRunnerConfigPath)
        assert.strictEqual(
          canonical(verifyConfig),
          canonical({ ...fixture.runnerConfig, verifyOnly: true }),
        )
        const stock = (await run(fixture, runId)).supported_effects!.find(
          (effect) => effect.kind === 'create_stock',
        )!
        const selected = await recover(fixture, runId, { assessment_keys: [stock.operation_key] })
        assert.strictEqual(selected.status, 200, JSON.stringify(selected.value))
        await dispatch(fixture, runId, verifyConfig)
        assert.strictEqual(
          (await run(fixture, runId)).supported_effects!.find(
            (effect) => effect.kind === 'create_stock',
          )!.verification,
          'matches',
        )
      } finally {
        await dev.dispose()
      }
    },
  )

  test(
    'enabled, a fresh dev state starts on /3, and a rerun changes nothing',
    {
      timeout: 120000,
    },
    async () => {
      const dev = await stockDevState()
      try {
        assert.strictEqual(await dev.migrate(), 'migrated')
        const state = (await readDevState(dev.root)) as FakeDevState
        assert.strictEqual(state.runnerConfig.profile.effectsCapability, STAGE_EFFECTS_CAPABILITY)
        const files = await dev.files()
        const rows = await dev.rows()
        assert.strictEqual(await dev.migrate(), 'current')
        assert.deepEqual(await dev.files(), files)
        assert.deepEqual(await dev.rows(), rows)
      } finally {
        await dev.dispose()
      }
    },
  )

  test(
    'enabled, a dev state naming owned-fake-effects/2 is refused unchanged',
    {
      timeout: 120000,
    },
    async () => {
      const dev = await stockDevState()
      try {
        // dev/state.ts has never written /2; a state naming it is not one this migration knows.
        const runnerConfig = {
          ...dev.fixture.runnerConfig,
          profile: {
            ...dev.fixture.runnerConfig.profile,
            effectsCapability: 'owned-fake-effects/2',
          },
        }
        const app = JSON.parse(await readFile(join(dev.root, 'app.json'), 'utf8'))
        await writeFile(join(dev.root, 'app.json'), JSON.stringify({ ...app, runnerConfig }), {
          mode: 0o600,
        })
        await writeFile(dev.fixture.runnerConfigPath, JSON.stringify(runnerConfig), { mode: 0o600 })
        const files = await dev.files()
        const rows = await dev.rows()
        await expect(dev.migrate()).rejects.toThrow(/invalid_dev_profile/)
        assert.deepEqual(await dev.files(), files)
        assert.deepEqual(await dev.rows(), rows)
      } finally {
        await dev.dispose()
      }
    },
  )

  test(
    'enabled, a dev state whose retained/ is a symlink migrates to a state its own reader accepts',
    { timeout: 120000 },
    async () => {
      const dev = await stockDevState({ symlinkedRetained: true })
      try {
        assert.strictEqual(await dev.migrate(), 'migrated')
        const state = (await readDevState(dev.root)) as FakeDevState
        assert.strictEqual(state.runnerConfig.profile.effectsCapability, STAGE_EFFECTS_CAPABILITY)
        assert.ok(state.runnerConfigPath.startsWith(join(dev.root, 'retained') + '/'))
        assert.ok(state.verifyRunnerConfigPath?.startsWith(join(dev.root, 'retained') + '/'))
        assert.strictEqual(await dev.migrate(), 'current')
      } finally {
        await dev.dispose()
      }
    },
  )
})
