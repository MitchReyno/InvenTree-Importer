import { useSystemClock } from '#test/support/clocks.ts'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assert, describe, test } from 'vitest'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { escapeIdentifier } from 'pg'
import { database } from '#/db/database.ts'
import { readDevState } from './state.ts'
import {
  EFFECTS_CAPABILITY,
  FOURTH_EFFECTS_BUILD,
  OWNED_FOURTH_EFFECTS_CAPABILITY,
  STAGE_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import {
  namespaceSnapshot,
  writeEarlierMockNamespace,
} from '#test/support/earlier-mock-namespace.ts'

useSystemClock()

describe('setup', () => {
  const intake = fileURLToPath(new URL('../../', import.meta.url))

  /** Setup's environment. Its test-support code logs each database and fixture role it creates. */
  function environment(root: string) {
    return {
      INTAKE_TEST_DATABASE_LOG: join(root, '..', `${basename(root)}.databases.log`),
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

  /**
   * Drops what setup made on the test server, read from its database log rather than its state,
   * so a setup that failed before saving `app.json` or wrote one no reader accepts leaves nothing.
   * Roles are those the log names, those holding privileges or objects in a logged database
   * (`pg_shdepend`) and its agent writer; `DROP ROLE` refuses one still used elsewhere.
   */
  async function owned(admin: ReturnType<typeof database>, root: string) {
    const log = environment(root).INTAKE_TEST_DATABASE_LOG
    const lines = (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean)
    const databases = lines.filter((line) => /^intake_dev_[a-f0-9]{32}$/.test(line))
    const roles = new Set(
      lines.flatMap((line) => /^role (intake_[a-z0-9_]+)$/.exec(line)?.[1] ?? []),
    )
    for (const name of databases) {
      const held = await admin.pool.query<{ rolname: string }>(
        `SELECT DISTINCT r.rolname FROM pg_shdepend d
           JOIN pg_roles r ON r.oid=d.refobjid
           JOIN pg_database db ON db.datname=$1
          WHERE d.refclassid='pg_authid'::regclass
            AND (d.dbid=db.oid OR (d.classid='pg_database'::regclass AND d.objid=db.oid))
         UNION
         SELECT rolname FROM pg_roles WHERE shobj_description(oid,'pg_authid')=$2`,
        [name, `bench-intake-agent-writer:${name}`],
      )
      for (const { rolname } of held.rows) {
        if (/^intake_[a-z0-9_]+$/.test(rolname)) {
          roles.add(rolname)
        }
      }
    }
    return { log, databases, roles }
  }

  /** Drops what `owned` finds, then checks none of it is left. */
  async function dropOwned(root: string) {
    const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
    try {
      const { log, databases, roles } = await owned(admin, root)
      for (const name of databases) {
        await admin.pool.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`)
      }
      for (const role of roles) {
        await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(role)}`)
      }
      const left = await admin.pool.query(
        'SELECT datname AS name FROM pg_database WHERE datname=ANY($1) UNION ALL SELECT rolname FROM pg_roles WHERE rolname=ANY($2)',
        [databases, [...roles]],
      )
      assert.deepEqual(left.rows, [], 'setup left a database or role behind')
      await rm(log, { force: true })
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
      own(() => dropOwned(root))
      await setup(own, root)
      const logged = await readFile(environment(root).INTAKE_TEST_DATABASE_LOG, 'utf8')

      const state = await readDevState(root)
      assert.strictEqual(state.version, 1)
      if (state.version !== 1) {
        return
      }
      assert.include(
        logged.split('\n'),
        state.databaseName,
        'cleanup finds the database by its log',
      )
      // Every role the namespace names is one cleanup finds without reading its state.
      const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
      try {
        const { roles } = await owned(admin, root)
        const writer = JSON.parse(await readFile(join(root, 'agent-writer.json'), 'utf8'))
        for (const url of [
          state.apiUrl,
          state.processingUrl,
          state.mediaUrl,
          state.fakeUrl,
          state.runnerConfig.runnerDatabaseUrl,
          state.runnerConfig.applyDatabaseUrl,
          state.runnerConfig.schedulerDatabaseUrl,
          writer.url,
        ]) {
          assert.isTrue(roles.has(new URL(url).username), 'cleanup finds every namespace role')
        }
      } finally {
        await admin.close()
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

  // INTAKE_DEV_ADMIN_URL names the test server, which the shared-server reset never reaches, so the
  // remedy is a new INTAKE_APP_STATE (`setup-refusal.test.ts` covers the shared server's).
  for (const capability of [EFFECTS_CAPABILITY, STAGE_EFFECTS_CAPABILITY] as const) {
    test(
      `a retained mock namespace on ${capability} is refused unchanged, naming a new INTAKE_APP_STATE`,
      { timeout: 60000 },
      async (t) => {
        assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
        const own = ownedResources(t)
        const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-earlier-')))
        own(() => rm(root, { recursive: true, force: true }))
        own(() => dropOwned(root))
        await writeEarlierMockNamespace(root, capability, `intake_dev_${'b'.repeat(32)}`)
        const before = await namespaceSnapshot(root)

        const refused = await setup(own, root).then(
          () => assert.fail('setup accepted an earlier effects build'),
          (error: { code?: number; stderr?: string }) => error,
        )
        assert.notStrictEqual(refused.code, 0)
        assert.include(refused.stderr, 'development_state_earlier_effects_build')
        assert.include(refused.stderr, 'new INTAKE_APP_STATE')
        assert.notInclude(refused.stderr, 'reset')
        assert.deepEqual(await namespaceSnapshot(root), before)
        assert.strictEqual(
          await readFile(environment(root).INTAKE_TEST_DATABASE_LOG, 'utf8').catch(() => ''),
          '',
          'a refused setup creates no database',
        )
      },
    )
  }
})
