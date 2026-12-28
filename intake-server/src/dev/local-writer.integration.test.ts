import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, test, describe } from 'vitest'
import pg from 'pg'
import {
  ensureLocalWriter,
  localRoleName,
  removeLocalRunnerConfig,
  saveDevState,
  startLocalWriter,
} from '#/dev/local-writer.ts'
import { requireLocalApp } from '#/dev/qualification/local-app.ts'
import { setupRefusal } from '#/dev/setup-refusal.ts'
import type { LocalDevState } from '#/dev/state.ts'
import { applyTarget } from '#/operations/apply-target.service.ts'
import { readRunnerConfig } from '#/review/runner/runner-config.ts'
import { transaction } from '#/db/database.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('local-writer', () => {
  const LOCAL = 'http://127.0.0.1:4320'
  const WRITER = 'inv-synthetic0writer0aaaa-20261211'
  const ROTATED = 'inv-synthetic0writer0bbbb-20261211'
  const READER = 'inv-synthetic0reader0aaaa-20261211'
  const INPUT = { writerToken: WRITER, readerToken: READER, publicOrigin: 'http://127.0.0.1:4310' }

  /**
   * The local stack's identity reads as recorded (`inventree-1.7.8/api_root.json`,
   * `user_me_writer.json`, `user_me_reader.json`, `user_me_roles_writer.json`, and 401 "Invalid
   * token." for any other token, `inventree-1.5.0/sequence_invalid_token.json`). A rotated writer token is the same
   * user, as `pnpm inventree:dev up` reissues it.
   */
  function localStack() {
    const calls: string[] = []
    const users: Record<string, { pk: number; username: string }> = {
      [WRITER]: { pk: 3, username: 'intake-writer' },
      [ROTATED]: { pk: 3, username: 'intake-writer' },
      [READER]: { pk: 2, username: 'intake-reader' },
    }
    const roles = {
      admin: ['view'],
      part_category: ['view', 'add', 'change'],
      part: ['view', 'add', 'change'],
      stock_location: ['view', 'add', 'change'],
      stock: ['view', 'add', 'change'],
      purchase_order: ['view', 'add', 'change'],
      build: null,
    }
    const send: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      const token = new Headers(init?.headers).get('authorization')?.replace(/^Token /, '') ?? ''
      const who = users[token]
      calls.push(`${init?.method} ${url.pathname}`)
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
      if (!who) {
        return new Response('{"detail":"Invalid token."}', { status: 401 })
      }
      if (url.pathname === '/api/') {
        return json({ server: 'InvenTree', version: '1.7.8', apiVersion: 570 })
      }
      if (url.pathname === '/api/user/me/') {
        return json({ pk: who.pk, username: who.username, is_staff: false })
      }
      if (url.pathname === '/api/user/me/roles/') {
        return json({ user: who.pk, username: who.username, roles })
      }
      return new Response('{}', { status: 404 })
    }
    return { calls, send }
  }

  async function exists(path: string) {
    return access(path).then(
      () => true,
      () => false,
    )
  }

  interface LocalFixture {
    db: Awaited<ReturnType<typeof isolatedDatabase>>
    root: string
    state: LocalDevState
    /** Roles the test created, dropped afterwards. */
    roles: string[]
  }

  /** A v3 local namespace as `readonlyState` leaves it, in an isolated database. */
  async function withLocalState(run: (fixture: LocalFixture) => Promise<void>) {
    const db = await isolatedDatabase()
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-local-writer-')))
    const roles: string[] = []
    try {
      await mkdir(join(root, 'retained'), { mode: 0o700 })
      const identity = await seedAuthority(db.pool, { profile: 'protected-read-only' })
      const scheduler = `intake_${randomUUID().replaceAll('-', '')}`
      roles.push(scheduler)
      await db.pool.query(`CREATE ROLE ${scheduler} LOGIN PASSWORD '${randomUUID()}'`)
      const schedulerUrl = new URL(db.url)
      schedulerUrl.username = scheduler
      const state = {
        version: 3,
        instanceId: '1'.repeat(32),
        databaseName: db.name,
        identity,
        target: { kind: 'local-inventree', origin: LOCAL, credentialRef: 'local_inventree_dev' },
        apiUrl: db.url,
        processingUrl: db.url,
        mediaUrl: db.url,
        schedulerUrl: schedulerUrl.toString(),
        blobRoot: join(root, 'retained/blobs'),
        channelSecret: 'f'.repeat(64),
      } as LocalDevState
      await run({ db, root, state, roles })
    } finally {
      // A refused start may have made the namespace's roles before it stopped.
      for (const purpose of ['runner', 'apply'] as const) {
        roles.push(localRoleName(db.name, purpose))
      }
      for (const name of new Set(roles)) {
        const found = await db.pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [name])
        if (found.rowCount) {
          await db.pool.query(`DROP OWNED BY ${name}`)
          await db.pool.query(`DROP ROLE ${name}`)
        }
      }
      await db.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }

  function writerRoles(state: LocalDevState) {
    assert.ok(state.writer)
    return [state.writer.runnerUrl, state.writer.applyUrl].map((url) => new URL(url).username)
  }

  test('a writable local start designates the stack once and gives only the runner the writer token', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      const stack = localStack()
      const writable = await ensureLocalWriter(db.pool, root, state, { ...INPUT, send: stack.send })
      assert.ok(writable.writer)
      roles.push(...writerRoles(writable))
      assert.deepEqual(stack.calls, [
        'GET /api/',
        'GET /api/user/me/',
        'GET /api/user/me/',
        'GET /api/user/me/roles/',
      ])
      assert.ok(await exists(join(root, 'retained/gate/activation.json')))
      // The app state keeps the runner's roles and deployment, never a token.
      for (const token of [WRITER, READER]) {
        assert.strictEqual(JSON.stringify(writable).includes(token), false)
      }
      const configPath = writable.writer.runnerConfigPath
      assert.strictEqual(configPath, join(root, 'retained/runner.json'))
      assert.strictEqual((await stat(configPath)).mode & 0o777, 0o600)
      const config = await readRunnerConfig(configPath)
      assert.strictEqual(config.deploymentId, writable.writer.deploymentId)
      assert.strictEqual(config.profile.kind, 'designated-inventree')
      assert.strictEqual(config.profile.credential, WRITER)
      assert.strictEqual(config.profile.effectsCapability, 'inventree-effects/2')
      assert.deepEqual(config.profile.protectedOrigins, [INPUT.publicOrigin])
      assert.strictEqual((await readFile(configPath, 'utf8')).includes(READER), false)
      assert.deepEqual(
        await applyTarget(db.pool, writable.writer.deploymentId, state.identity.target),
        {
          writes: 'local_inventree',
          label: 'Local development InvenTree',
          writer: 'intake-writer',
          stockDetails: true,
        },
      )

      // The qualification takes what setup leaves, under the names a real namespace has.
      const apiUrl = writable.schedulerUrl
      const named = JSON.stringify({ ...writable, apiUrl, processingUrl: apiUrl, mediaUrl: apiUrl })
        .replaceAll(db.name, `intake_dev_${'a'.repeat(32)}`)
        .replaceAll('@localhost:', '@127.0.0.1:')
      await saveDevState(root, JSON.parse(named) as LocalDevState)
      const running = { origin: INPUT.publicOrigin, children: [{ name: 'apply', pid: 700 }] }
      await writeFile(join(root, 'running.json'), JSON.stringify(running))
      assert.deepEqual(await requireLocalApp(root), { origin: INPUT.publicOrigin, runnerPid: 700 })

      // The next start reuses the designation and roles, and writes the reissued token.
      const again = localStack()
      const next = await ensureLocalWriter(db.pool, root, writable, {
        ...INPUT,
        writerToken: ROTATED,
        send: again.send,
      })
      assert.deepEqual(again.calls, [], 'a designated stack is not designated again')
      assert.deepEqual(next.writer, writable.writer)
      const rewritten = await readFile(configPath, 'utf8')
      assert.ok(rewritten.includes(ROTATED))
      assert.strictEqual(rewritten.includes(WRITER), false)
      const designations = await db.pool.query(
        'SELECT count(*)::int AS count FROM deployment_designation WHERE target_id=$1',
        [state.identity.target],
      )
      assert.strictEqual(designations.rows[0].count, 1)

      // A designation that stopped before its activation is finished by the next start.
      await rm(join(root, 'retained/gate/activation.json'))
      await ensureLocalWriter(db.pool, root, next, { ...INPUT, send: localStack().send })
      assert.ok(await exists(join(root, 'retained/gate/activation.json')))

      // A read-only start leaves no writer token on disk.
      await removeLocalRunnerConfig(root)
      assert.strictEqual(await exists(configPath), false)
    })
  })

  test('a namespace designated on the fourth effects version is refused, and left as it is', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      const input = { ...INPUT, send: localStack().send }
      const writable = await ensureLocalWriter(db.pool, root, state, input)
      roles.push(...writerRoles(writable))
      await removeLocalRunnerConfig(root)
      // As a build before the fifth version recorded it; the row is otherwise immutable.
      await transaction(db.pool, async (client) => {
        await client.query('SET LOCAL session_replication_role = replica')
        await client.query(
          "UPDATE executor_deployment SET build = 'bench-effects/4', capability = 'inventree-effects/1'",
        )
      })
      for (const activated of [true, false]) {
        if (!activated) {
          await rm(join(root, 'retained/gate/activation.json'))
        }
        const again = localStack()
        await expect(
          ensureLocalWriter(db.pool, root, writable, { ...INPUT, send: again.send }),
        ).rejects.toThrow(/^designation_exists$/)
        assert.deepEqual(again.calls, [])
        assert.strictEqual(await exists(writable.writer!.runnerConfigPath), false)
      }
    })
  })

  /** Files a write of runner.json leaves holding the token when it stops before its rename. */
  async function plantTemporaries(root: string) {
    for (const name of [randomUUID(), randomUUID()]) {
      await writeFile(join(root, `retained/runner.json.${name}.tmp`), WRITER, { mode: 0o600 })
    }
    await writeFile(join(root, 'retained/other.json.tmp'), 'kept')
  }

  async function filesHolding(root: string, token: string) {
    const found: string[] = []
    for (const name of await readdir(join(root, 'retained'))) {
      const path = join(root, 'retained', name)
      if ((await stat(path)).isFile() && (await readFile(path, 'utf8')).includes(token)) {
        found.push(name)
      }
    }
    return found
  }

  test('a write that stopped before its rename leaves no token behind on the next start', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      await plantTemporaries(root)
      const writable = await ensureLocalWriter(db.pool, root, state, {
        ...INPUT,
        send: localStack().send,
      })
      roles.push(...writerRoles(writable))
      assert.deepEqual(await filesHolding(root, WRITER), ['runner.json'])
      assert.ok(
        await exists(join(root, 'retained/other.json.tmp')),
        'only runner.json’s are removed',
      )

      await plantTemporaries(root)
      await removeLocalRunnerConfig(root)
      assert.deepEqual(await filesHolding(root, WRITER), [])
    })
  })

  test('a start that stopped before app.json kept its roles takes the same roles again', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      const lost = await ensureLocalWriter(db.pool, root, state, {
        ...INPUT,
        send: localStack().send,
      })
      roles.push(...writerRoles(lost))
      // app.json was never written, so the next start sees the state without its writer block.
      const kept = await ensureLocalWriter(db.pool, root, state, {
        ...INPUT,
        send: localStack().send,
      })
      roles.push(...writerRoles(kept))
      assert.deepEqual(writerRoles(kept), writerRoles(lost))
      const made = await db.pool.query(
        "SELECT count(*)::int AS count FROM pg_roles WHERE rolname LIKE 'intake\\_local\\_%' AND rolname = ANY($1)",
        [[...writerRoles(lost), ...writerRoles(kept)]],
      )
      assert.strictEqual(made.rows[0].count, 2, 'one runner and one apply role')
      assert.ok(kept.writer)
      // The kept URLs carry each role's current password.
      for (const url of [kept.writer.runnerUrl, kept.writer.applyUrl]) {
        const client = new pg.Client({ connectionString: url })
        await client.connect()
        await client.end()
      }
      const config = await readRunnerConfig(kept.writer.runnerConfigPath)
      assert.strictEqual(config.runnerDatabaseUrl, kept.writer.runnerUrl)
    })
  })

  test('setup’s refusals never print a token, whatever failed', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      const failures: unknown[] = []
      const attempt = async (input: typeof INPUT & { send: typeof fetch }) => {
        try {
          roles.push(...writerRoles(await ensureLocalWriter(db.pool, root, state, input)))
        } catch (error) {
          failures.push(error)
        }
      }
      // A transport error that quotes the request, token and all.
      await attempt({
        ...INPUT,
        send: async (_, init) => {
          throw new Error(`connect refused: ${new Headers(init?.headers).get('authorization')}`)
        },
      })
      // The reader is the writer's own token, so designation refuses.
      await attempt({ ...INPUT, readerToken: WRITER, send: localStack().send })
      // The runner's configuration can't be written.
      await mkdir(join(root, 'retained/runner.json/held'), { recursive: true })
      await attempt({ ...INPUT, send: localStack().send })

      assert.strictEqual(failures.length, 3)
      for (const error of failures) {
        const printed = setupRefusal(error)
        assert.match(printed, /^Development setup refused( \([a-z_]+\))?; /)
        for (const token of [WRITER, READER]) {
          assert.strictEqual(printed.includes(token), false, printed)
        }
      }
    })
  })

  /** app.json as setup reads and saves it, counting saves. */
  function stateStore(initial: LocalDevState) {
    let current = initial
    let saves = 0
    return {
      read: async () => current,
      save: async (next: LocalDevState) => {
        current = next
        saves += 1
      },
      get current() {
        return current
      },
      get saves() {
        return saves
      },
    }
  }

  test('two setups of one namespace at once leave app.json and the runner config agreeing', async () => {
    await withLocalState(async ({ db, root, state }) => {
      // An old setup child left running by a supervisor takeover, and the new one.
      const store = stateStore(state)
      await Promise.all(
        [1, 2].map(() =>
          startLocalWriter(
            db.pool,
            root,
            state.databaseName,
            { ...INPUT, send: localStack().send },
            store,
          ),
        ),
      )
      assert.strictEqual(store.saves, 1, 'the second setup reads the block the first one saved')
      assert.ok(store.current.writer)
      const config = await readRunnerConfig(store.current.writer.runnerConfigPath)
      assert.strictEqual(config.runnerDatabaseUrl, store.current.writer.runnerUrl)
      assert.strictEqual(config.applyDatabaseUrl, store.current.writer.applyUrl)
      for (const url of [store.current.writer.runnerUrl, store.current.writer.applyUrl]) {
        const client = new pg.Client({ connectionString: url })
        await client.connect()
        await client.end()
      }
    })
  })

  test('a setup refuses while another holds the namespace past the wait', async () => {
    await withLocalState(async ({ db, root, state }) => {
      const holder = await db.pool.connect()
      try {
        await holder.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [
          `local-writer:${state.databaseName}`,
        ])
        const store = stateStore(state)
        await expect(
          startLocalWriter(
            db.pool,
            root,
            state.databaseName,
            { ...INPUT, send: localStack().send },
            store,
            { lockTimeoutMs: 100 },
          ),
        ).rejects.toSatisfy((error) => /^Error: local_writer_setup_busy$/.test(String(error)))
        assert.strictEqual(store.saves, 0)
      } finally {
        await holder.query('SELECT pg_advisory_unlock_all()')
        holder.release()
      }
    })
  })

  test('a lock that could not be released leaves with its connection, not in the pool', async () => {
    await withLocalState(async ({ db, root, state }) => {
      const released: unknown[] = []
      let lockTaken = false
      // Only the lock's connection, the first one taken, fails its unlock; all else is the pool's.
      const failing = {
        query: db.pool.query.bind(db.pool),
        connect: async () => {
          const client = await db.pool.connect()
          if (lockTaken) {
            return client
          }
          lockTaken = true
          const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>
          const release = client.release.bind(client)
          return Object.assign(client, {
            query: (text: string, values?: unknown[]) =>
              text.includes('pg_advisory_unlock')
                ? Promise.reject(new Error('connection lost'))
                : query(text, values),
            release: (error?: Error | boolean) => {
              released.push(error)
              release(error)
            },
          })
        },
      } as unknown as typeof db.pool
      const store = stateStore(state)
      const input = { ...INPUT, send: localStack().send }
      await startLocalWriter(failing, root, state.databaseName, input, store)
      assert.strictEqual(released.length, 1)
      assert.ok(released[0] instanceof Error)
      // Had the connection gone back to the pool, it would still hold the lock.
      await startLocalWriter(db.pool, root, state.databaseName, input, store, {
        lockTimeoutMs: 1000,
      })
    })
  })
})
