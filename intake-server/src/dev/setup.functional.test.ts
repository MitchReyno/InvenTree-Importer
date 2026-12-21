import { useSystemClock } from '#test/support/clocks.ts'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assert, describe, test } from 'vitest'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { escapeIdentifier } from 'pg'
import { database } from '#/db/database.ts'
import { readDevState } from '#/dev/state.ts'
import {
  EFFECTS_CAPABILITY,
  FOURTH_EFFECTS_BUILD,
  OWNED_FOURTH_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'

useSystemClock()

describe('setup', () => {
  const intake = fileURLToPath(new URL('../../', import.meta.url))

  function environment(root: string) {
    return {
      INTAKE_DEV_ADMIN_URL: process.env.INTAKE_TEST_ADMIN_URL,
      INTAKE_APP_STATE: root,
      INTAKE_TARGET_PROFILE: 'fake',
      INTAKE_PROCESSING_PROFILE: 'synthetic-session/1',
      INTAKE_SYNTHETIC_ROUTE: 'local',
      PATH: process.env.PATH,
      HOME: root,
    }
  }

  function setup(own: ReturnType<typeof ownedResources>, root: string) {
    return ownedTask(own, (signal) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/dev/setup.ts'], {
        cwd: intake,
        env: environment(root),
        signal,
      }),
    )
  }

  /** Drops what first setup made on the test server: its database and every role it created. */
  async function dropNamespace(root: string) {
    // A setup that stopped before saving its state names nothing to drop.
    const saved = await readFile(join(root, 'app.json'), 'utf8').catch(() => undefined)
    if (saved === undefined) {
      return
    }
    const state = await readDevState(root)
    if (state.version !== 1) {
      return
    }
    const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
    try {
      const roles = new Set(
        [
          state.apiUrl,
          state.processingUrl,
          state.mediaUrl,
          state.fakeUrl,
          state.runnerConfig.runnerDatabaseUrl,
          state.runnerConfig.applyDatabaseUrl,
          state.runnerConfig.schedulerDatabaseUrl,
        ].map((url) => new URL(url).username),
      )
      const writers = await admin.pool.query<{ rolname: string }>(
        "SELECT rolname FROM pg_roles WHERE shobj_description(oid,'pg_authid')=$1",
        [`bench-intake-agent-writer:${state.databaseName}`],
      )
      for (const { rolname } of writers.rows) {
        roles.add(rolname)
      }
      await admin.pool.query(
        `DROP DATABASE IF EXISTS ${escapeIdentifier(state.databaseName)} WITH (FORCE)`,
      )
      for (const role of roles) {
        await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(role)}`)
      }
    } finally {
      await admin.close()
    }
  }

  test(
    'a new mock namespace starts on effects plan 4, with a fake that answers as InvenTree 1.5.0',
    { timeout: 180000 },
    async (t) => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-')))
      own(() => rm(root, { recursive: true, force: true }))
      own(() => dropNamespace(root))
      await setup(own, root)

      const state = await readDevState(root)
      assert.strictEqual(state.version, 1)
      if (state.version !== 1) {
        return
      }
      const profile = state.runnerConfig.profile
      assert.strictEqual(profile.effectsCapability, OWNED_FOURTH_EFFECTS_CAPABILITY)
      assert.strictEqual(profile.attachmentCapability, MEDIA_CAPABILITY)
      assert.strictEqual(profile.credential, FAKE_WRITER_TOKEN)
      assert.strictEqual(state.readKey, FAKE_READER_TOKEN)
      assert.notProperty(state, 'verifyRunnerConfigPath')
      const activation = JSON.parse(
        await readFile(join(state.runnerConfig.gateRoot, 'activation.json'), 'utf8'),
      )
      assert.deepEqual(
        [activation.build, activation.capability, activation.deploymentId],
        [FOURTH_EFFECTS_BUILD, OWNED_FOURTH_EFFECTS_CAPABILITY, state.runnerConfig.deploymentId],
      )
      const url = new URL(process.env.INTAKE_TEST_ADMIN_URL!)
      url.pathname = `/${state.databaseName}`
      const db = database(url.toString())
      try {
        const deployments = await db.pool.query<{ id: string; build: string; capability: string }>(
          'SELECT id,build,capability FROM executor_deployment',
        )
        assert.deepEqual(deployments.rows, [
          {
            id: state.runnerConfig.deploymentId,
            build: FOURTH_EFFECTS_BUILD,
            capability: OWNED_FOURTH_EFFECTS_CAPABILITY,
          },
        ])
      } finally {
        await db.close()
      }

      // A second setup, as every later start runs, keeps the namespace as it is.
      const saved = await readFile(join(root, 'app.json'), 'utf8')
      await setup(own, root)
      assert.strictEqual(await readFile(join(root, 'app.json'), 'utf8'), saved)

      const fake = spawn(process.execPath, ['--import', 'tsx', 'src/dev/fake-main.ts'], {
        cwd: intake,
        env: environment(root),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      own(async () => {
        if (fake.exitCode === null && fake.signalCode === null) {
          const closed = once(fake, 'close', { signal: AbortSignal.timeout(10000) })
          fake.kill('SIGTERM')
          await closed
        }
      })
      let output = ''
      const ready = new Promise<void>((resolve, reject) => {
        fake.stdout.on('data', (bytes: Buffer) => {
          output += bytes.toString()
          if (output.includes('DEV_FAKE_READY')) {
            resolve()
          }
        })
        fake.once('exit', () => reject(new Error(`fake exited: ${output}`)))
      })
      await ready
      const apiRoot = (token: string) =>
        fetch(`${profile.origin}/api/`, { headers: { authorization: `Token ${token}` } })
      const reader = await apiRoot(state.readKey)
      assert.strictEqual(reader.status, 200)
      assert.deepEqual(await reader.json(), {
        server: 'InvenTree',
        version: '1.5.0',
        apiVersion: 530,
      })
      // The earlier fake accepted any token; InvenTree 1.5.0 refuses one it doesn't know.
      assert.strictEqual((await apiRoot('owned-fake-token')).status, 401)
    },
  )

  for (const capability of [EFFECTS_CAPABILITY, STAGE_EFFECTS_CAPABILITY]) {
    test(
      `a retained mock namespace on ${capability} is refused unchanged, naming the reset that wipes it`,
      { timeout: 60000 },
      async (t) => {
        assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
        const own = ownedResources(t)
        const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-earlier-')))
        own(() => rm(root, { recursive: true, force: true }))
        await mkdir(join(root, 'retained'), { mode: 0o700 })
        const databaseName = `intake_dev_${'b'.repeat(32)}`
        const runtime = (role: string) =>
          `postgres://intake_${role}:p@127.0.0.1:55433/${databaseName}`
        const runnerConfig = {
          runnerDatabaseUrl: runtime('runner'),
          schedulerDatabaseUrl: runtime('scheduler'),
          applyDatabaseUrl: runtime('apply'),
          gateRoot: join(root, 'retained/gate'),
          deploymentId: '00000000-0000-4000-8000-000000000004',
          profile: {
            kind: 'owned-disposable',
            targetId: '00000000-0000-4000-8000-000000000002',
            contextId: '00000000-0000-4000-8000-000000000003',
            origin: 'http://127.0.0.1:4351',
            protectedOrigins: ['https://protected.invalid'],
            credential: 'owned-fake-token',
            attachmentCapability: MEDIA_CAPABILITY,
            effectsCapability: capability,
          },
          mediaBlobRoot: join(root, 'retained/blobs'),
        }
        const state = {
          version: 1,
          databaseName,
          identity: {
            actor: '00000000-0000-4000-8000-000000000001',
            target: runnerConfig.profile.targetId,
            context: runnerConfig.profile.contextId,
          },
          apiUrl: runtime('api'),
          processingUrl: runtime('processing'),
          mediaUrl: runtime('media'),
          fakeUrl: runtime('fake'),
          runnerConfig,
          runnerConfigPath: join(root, 'retained/runner.json'),
          blobRoot: join(root, 'retained/blobs'),
          channelSecret: 'c'.repeat(64),
        }
        await writeFile(state.runnerConfigPath, JSON.stringify(runnerConfig), { mode: 0o600 })
        const saved = JSON.stringify(state)
        await writeFile(join(root, 'app.json'), saved, { mode: 0o600 })
        const before = (await readdir(root, { recursive: true })).sort()

        const refused = await setup(own, root).then(
          () => assert.fail('setup accepted an earlier effects build'),
          (error: { code?: number; stderr?: string }) => error,
        )
        assert.notStrictEqual(refused.code, 0)
        assert.include(refused.stderr, 'development_state_earlier_effects_build')
        assert.include(refused.stderr, 'pnpm inventree:dev reset --yes --database-server')
        assert.strictEqual(await readFile(join(root, 'app.json'), 'utf8'), saved)
        assert.deepEqual((await readdir(root, { recursive: true })).sort(), before)
      },
    )
  }
})
