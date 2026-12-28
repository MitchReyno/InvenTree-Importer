import { useSystemClock } from '#test/support/clocks.ts'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assert, describe, expect, test } from 'vitest'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { escapeIdentifier } from 'pg'
import { database } from '#/db/database.ts'
import {
  IDENTITY_READER,
  IDENTITY_WRITER,
  inventreeIdentity,
} from '#test/support/inventree-identity.ts'
import { localRoleName } from './local-writer.ts'
import { readDevState } from './state.ts'
import { writerSetup } from './writer-setup.ts'
import {
  FIFTH_EFFECTS_BUILD,
  OWNED_FIFTH_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { MEDIA_CAPABILITY } from '#/execution/media-plan.ts'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'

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

  function setup(
    own: ReturnType<typeof ownedResources>,
    root: string,
    env: NodeJS.ProcessEnv = environment(root),
  ) {
    return ownedTask(own, (signal) =>
      promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/dev/setup.ts'], {
        cwd: intake,
        env,
        signal,
      }),
    )
  }

  /** The log's text; only a log not yet written, before setup allocates anything, is empty. */
  async function readLog(log: string) {
    try {
      return await readFile(log, 'utf8')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return ''
      }
      throw error
    }
  }

  /**
   * The databases and roles setup logged by name before creating each (`tests/support/database.ts`).
   * Cleanup reads only this, never `app.json`, so a setup that stopped before saving its state or
   * saved one no reader accepts still leaves nothing, and nothing setup didn't create is dropped.
   */
  async function owned(root: string) {
    const log = environment(root).INTAKE_TEST_DATABASE_LOG
    const lines = (await readLog(log)).split('\n').filter(Boolean)
    const databases = lines.filter((line) => /^intake_dev_[a-f0-9]{32}$/.test(line))
    const roles = lines.flatMap((line) => /^role (intake_[a-z0-9_]+)$/.exec(line)?.[1] ?? [])
    return { log, databases, roles }
  }

  /** Drops what `owned` finds, then checks none of it is left. */
  async function dropOwned(root: string) {
    const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
    try {
      const { log, databases, roles } = await owned(root)
      for (const name of databases) {
        await admin.pool.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`)
      }
      for (const role of roles) {
        await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(role)}`)
      }
      const left = await admin.pool.query(
        'SELECT datname AS name FROM pg_database WHERE datname=ANY($1) UNION ALL SELECT rolname FROM pg_roles WHERE rolname=ANY($2)',
        [databases, roles],
      )
      assert.deepEqual(left.rows, [], 'setup left a database or role behind')
      await rm(log, { force: true })
    } finally {
      await admin.close()
    }
  }

  test(
    'a new mock namespace starts on effects plan 5, with a fake that answers as InvenTree 1.7.8',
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
      const { roles } = await owned(root)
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
        assert.include(roles, new URL(url).username, 'cleanup finds every namespace role')
      }
      const profile = state.runnerConfig.profile
      assert.strictEqual(profile.effectsCapability, OWNED_FIFTH_EFFECTS_CAPABILITY)
      assert.strictEqual(profile.attachmentCapability, MEDIA_CAPABILITY)
      assert.strictEqual(profile.credential, FAKE_WRITER_TOKEN)
      assert.strictEqual(state.readKey, FAKE_READER_TOKEN)
      assert.notProperty(state, 'verifyRunnerConfigPath')
      const activation = JSON.parse(
        await readFile(join(state.runnerConfig.gateRoot, 'activation.json'), 'utf8'),
      )
      assert.deepEqual(
        [activation.build, activation.capability, activation.deploymentId],
        [FIFTH_EFFECTS_BUILD, OWNED_FIFTH_EFFECTS_CAPABILITY, state.runnerConfig.deploymentId],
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
            build: FIFTH_EFFECTS_BUILD,
            capability: OWNED_FIFTH_EFFECTS_CAPABILITY,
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
        version: '1.7.8',
        apiVersion: 570,
      })
      // The mock's own role reads the fake's views, which every list is.
      const suppliers = await fetch(
        `${profile.origin}/api/company/?is_supplier=true&limit=100&offset=0&ordering=name`,
        { headers: { authorization: `Token ${state.readKey}` } },
      )
      assert.strictEqual(suppliers.status, 200)
      const { results } = (await suppliers.json()) as { results: { name: string }[] }
      assert.deepEqual(
        results.map(({ name }) => name),
        ['Company 602', 'Company 603'],
      )
      // The earlier fake accepted any token; InvenTree refuses one it doesn't know.
      assert.strictEqual((await apiRoot('owned-fake-token')).status, 401)
    },
  )

  // Root ignores file modes, so the unreadable log below can't stand in for a read failure.
  const runningAsRoot = process.getuid?.() === 0

  test(
    'cleanup that cannot read its log fails and keeps the log, rather than dropping nothing',
    { skip: runningAsRoot /* 'an unreadable log does not stop root' */ },
    async (t) => {
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-log-')))
      own(() => rm(root, { recursive: true, force: true }))
      const log = environment(root).INTAKE_TEST_DATABASE_LOG
      // A log setup wrote but this process can't read: EACCES, not the ENOENT of no log yet.
      await writeFile(log, `intake_dev_${'0'.repeat(32)}\n`, { mode: 0o000 })
      own(() => rm(log, { force: true }))
      await expect(dropOwned(root)).rejects.toThrow(/EACCES/)
      assert.isTrue((await stat(log)).isFile(), 'the log is kept')
    },
  )

  test(
    'cleanup drops only what setup logged, not another role with privileges on its database',
    { timeout: 180000 },
    async (t) => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-cleanup-')))
      own(() => rm(root, { recursive: true, force: true }))
      own(() => dropOwned(root))
      await setup(own, root)
      const state = await readDevState(root)
      const bystander = `intake_${randomUUID().replaceAll('-', '')}`
      const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
      try {
        await admin.pool.query(`CREATE ROLE ${escapeIdentifier(bystander)} NOLOGIN`)
        own(async () => {
          const cleanup = database(process.env.INTAKE_TEST_ADMIN_URL!)
          try {
            await cleanup.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(bystander)}`)
          } finally {
            await cleanup.close()
          }
        })
        await admin.pool.query(
          `GRANT CONNECT ON DATABASE ${escapeIdentifier(state.databaseName)} TO ${escapeIdentifier(bystander)}`,
        )
        await dropOwned(root)
        const left = await admin.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [bystander])
        assert.strictEqual(left.rowCount, 1, 'cleanup dropped a role setup did not create')
      } finally {
        await admin.close()
      }
    },
  )

  /** The runner's roles, which the test process made, so setup's log has no line for them. */
  async function dropRoles(names: string[]) {
    const admin = database(process.env.INTAKE_TEST_ADMIN_URL!)
    try {
      for (const name of names) {
        await admin.pool.query(`DROP ROLE IF EXISTS ${escapeIdentifier(name)}`)
      }
    } finally {
      await admin.close()
    }
  }

  const LIVE_ORIGIN = 'https://inventory.example.invalid'

  /** Setup's environment for an external server, which no process here can reach. */
  function externalEnvironment(root: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      ...environment(root),
      INTAKE_TARGET_PROFILE: 'read-only',
      INTAKE_READ_ORIGIN: LIVE_ORIGIN,
      INTAKE_CREDENTIAL_REF: 'synthetic',
      ...extra,
    }
  }

  test(
    'a live app is designated by its own command, starts only after it, and shares its state with no other start',
    { timeout: 180000 },
    async (t) => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-live-')))
      own(() => rm(root, { recursive: true, force: true }))
      // Dropped after the database, in which they hold grants.
      const runnerRoles: string[] = []
      own(() => dropRoles(runnerRoles))
      own(() => dropOwned(root))
      const tokenFile = join(root, '..', `${basename(root)}.token`)
      await writeFile(tokenFile, `${IDENTITY_WRITER}\n`, { mode: 0o600 })
      own(() => rm(tokenFile, { force: true }))

      const live = { INTAKE_LIVE_APP: '1', INTAKE_INVENTREE_WRITER_TOKEN_FILE: tokenFile }
      const reading = externalEnvironment(root)
      const starting = externalEnvironment(root, {
        ...live,
        INTAKE_INVENTREE_WRITABLE: '1',
        INTAKE_ORIGIN: 'http://127.0.0.1:4330',
      })
      const designating = externalEnvironment(root, {
        ...live,
        INTAKE_DEV_API_KEY: IDENTITY_READER,
        INTAKE_DESIGNATE_ORIGIN: LIVE_ORIGIN,
        INTAKE_DESIGNATE_LABEL: 'Workshop InvenTree',
      })
      const runner = join(root, 'retained/runner.json')
      const refused = async (env: NodeJS.ProcessEnv, code: string) => {
        await expect(setup(own, root, env)).rejects.toSatisfy((error) => {
          const { stdout, stderr } = error as { stdout: string; stderr: string }
          assert.include(stderr, `(${code})`)
          assert.notMatch(stdout + stderr, /inv-synthetic|example\.invalid/)
          return true
        })
      }

      await refused(starting, 'live_app_not_designated')
      assert.deepEqual(await readdir(root), [], 'a refused start prepares nothing')

      // No server answers, so the command prepares the app and stops before designating it.
      await refused(designating, 'designation_server_unreadable')
      const unfinished = await readDevState(root)
      assert.ok(unfinished.version === 2 && unfinished.target.live && !unfinished.writer)
      await refused(starting, 'live_app_not_designated')

      // The same step with a server that answers, as running the command again would find it.
      const url = new URL(process.env.INTAKE_TEST_ADMIN_URL!)
      url.pathname = `/${unfinished.databaseName}`
      for (const purpose of ['runner', 'apply'] as const) {
        runnerRoles.push(localRoleName(unfinished.databaseName, purpose))
      }
      const db = database(url.toString())
      try {
        await writerSetup(db.pool, root, unfinished, designating, inventreeIdentity().send)
      } finally {
        await db.close()
      }
      const state = await readDevState(root)
      assert.ok(state.version === 2 && state.writer)
      const designated = await readFile(join(root, 'app.json'), 'utf8')
      assert.notMatch(designated, /inv-synthetic/)
      await expect(stat(runner)).rejects.toThrow(/ENOENT/)

      await refused(designating, 'designation_exists')
      await refused(reading, 'development_target_binding_changed')

      await setup(own, root, starting)
      const config = JSON.parse(await readFile(runner, 'utf8'))
      assert.strictEqual(config.profile.credential, IDENTITY_WRITER)
      assert.strictEqual(config.profile.origin, LIVE_ORIGIN)

      // A check of held agent slots runs setup too, and leaves no token behind.
      await setup(own, root, externalEnvironment(root, live))
      await expect(stat(runner)).rejects.toThrow(/ENOENT/)

      await rm(join(root, 'retained/gate'), { recursive: true })
      await refused(starting, 'live_app_gate_missing')
      await refused(designating, 'live_app_gate_missing')
      await expect(stat(join(root, 'retained/gate'))).rejects.toThrow(/ENOENT/)
      assert.strictEqual(await readFile(join(root, 'app.json'), 'utf8'), designated)
    },
  )

  test(
    'an app that only reads an external server never becomes a live one',
    { timeout: 180000 },
    async (t) => {
      assert.ok(process.env.INTAKE_TEST_ADMIN_URL)
      const own = ownedResources(t)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'dev-setup-read-')))
      own(() => rm(root, { recursive: true, force: true }))
      own(() => dropOwned(root))
      await setup(own, root, externalEnvironment(root))
      const saved = await readFile(join(root, 'app.json'), 'utf8')
      assert.notInclude(saved, 'live')
      for (const extra of [{}, { INTAKE_DESIGNATE_LABEL: 'Workshop' }]) {
        await expect(
          setup(own, root, externalEnvironment(root, { INTAKE_LIVE_APP: '1', ...extra })),
        ).rejects.toThrow(/development_target_binding_changed/)
      }
      assert.strictEqual(await readFile(join(root, 'app.json'), 'utf8'), saved)
    },
  )
})
