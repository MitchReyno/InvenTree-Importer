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
  designateLiveWriter,
  ensureLocalWriter,
  localRoleName,
  refreshLiveWriter,
  saveDevState,
  startLocalWriter,
} from '#/dev/local-writer.ts'
import {
  removeLocalRunnerConfig,
  requireDesignatedApp,
  requireUndesignatedApp,
} from '#/dev/writer-files.ts'
import { requireLocalApp } from '#/dev/qualification/local-app.ts'
import { setupRefusal } from '#/dev/setup-refusal.ts'
import type { LocalDevState, ReadOnlyDevState } from '#/dev/state.ts'
import { applyTarget } from '#/operations/apply-target.service.ts'
import { readRunnerConfig } from '#/review/runner/runner-config.ts'
import { transaction } from '#/db/database.ts'
import {
  IDENTITY_READER as READER,
  IDENTITY_REISSUED as ROTATED,
  IDENTITY_WRITER as WRITER,
  inventreeIdentity,
} from '#test/support/inventree-identity.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'

useSystemClock()

describe('local-writer', () => {
  const LOCAL = 'http://127.0.0.1:4320'
  const INPUT = { writerToken: WRITER, readerToken: READER, publicOrigin: 'http://127.0.0.1:4310' }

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
      const stack = inventreeIdentity()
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
          purchaseOrders: false,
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
      const again = inventreeIdentity()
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
      await ensureLocalWriter(db.pool, root, next, { ...INPUT, send: inventreeIdentity().send })
      assert.ok(await exists(join(root, 'retained/gate/activation.json')))

      // A read-only start leaves no writer token on disk.
      await removeLocalRunnerConfig(root)
      assert.strictEqual(await exists(configPath), false)
    })
  })

  test('a namespace designated on the fourth effects version is refused, and left as it is', async () => {
    await withLocalState(async ({ db, root, state, roles }) => {
      const input = { ...INPUT, send: inventreeIdentity().send }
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
        const again = inventreeIdentity()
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
        send: inventreeIdentity().send,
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
        send: inventreeIdentity().send,
      })
      roles.push(...writerRoles(lost))
      // app.json was never written, so the next start sees the state without its writer block.
      const kept = await ensureLocalWriter(db.pool, root, state, {
        ...INPUT,
        send: inventreeIdentity().send,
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
      await attempt({ ...INPUT, readerToken: WRITER, send: inventreeIdentity().send })
      // The runner's configuration can't be written.
      await mkdir(join(root, 'retained/runner.json/held'), { recursive: true })
      await attempt({ ...INPUT, send: inventreeIdentity().send })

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
            { ...INPUT, send: inventreeIdentity().send },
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
            { ...INPUT, send: inventreeIdentity().send },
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
      const input = { ...INPUT, send: inventreeIdentity().send }
      await startLocalWriter(failing, root, state.databaseName, input, store)
      assert.strictEqual(released.length, 1)
      assert.ok(released[0] instanceof Error)
      // Had the connection gone back to the pool, it would still hold the lock.
      await startLocalWriter(db.pool, root, state.databaseName, input, store, {
        lockTimeoutMs: 1000,
      })
    })
  })

  const LIVE = 'https://inventory.example.invalid'
  const DESIGNATION = {
    confirmOrigin: LIVE,
    label: 'Workshop InvenTree',
    writerToken: WRITER,
    readerToken: READER,
  }

  interface LiveFixture extends Omit<LocalFixture, 'state'> {
    state: ReadOnlyDevState
  }

  /** The same namespace as a live app's: its target is an external server, marked live. */
  async function withLiveState(run: (fixture: LiveFixture) => Promise<void>) {
    await withLocalState(async ({ state: local, ...fixture }) => {
      const { instanceId: _instance, ...common } = local
      const target = { kind: 'read-only', origin: LIVE, credentialRef: 'synthetic', live: true }
      await run({ ...fixture, state: { ...common, version: 2, target } as ReadOnlyDevState })
    })
  }

  async function designations(db: LocalFixture['db']) {
    const found = await db.pool.query(
      `SELECT d.origin, g.label, g.kind FROM deployment_designation g
        JOIN executor_deployment d ON d.id = g.deployment_id`,
    )
    return found.rows
  }

  test('a live server is designated once, then each start writes the runner its current token', async () => {
    await withLiveState(async ({ db, root, state }) => {
      const server = inventreeIdentity()
      const live = await designateLiveWriter(db.pool, root, state, {
        ...DESIGNATION,
        send: server.send,
      })
      assert.ok(live.writer)
      assert.deepEqual(server.calls, [
        'GET /api/',
        'GET /api/user/me/',
        'GET /api/user/me/',
        'GET /api/user/me/roles/',
      ])
      assert.deepEqual(await designations(db), [
        { origin: LIVE, label: DESIGNATION.label, kind: 'external' },
      ])
      assert.deepEqual(await filesHolding(root, WRITER), [], 'designating saves no token')
      assert.strictEqual(JSON.stringify(live).includes(WRITER), false)

      for (const writerToken of [WRITER, ROTATED]) {
        await refreshLiveWriter(db.pool, root, live, {
          writerToken,
          publicOrigin: INPUT.publicOrigin,
        })
        const config = await readRunnerConfig(live.writer.runnerConfigPath)
        assert.strictEqual(config.profile.credential, writerToken)
        assert.strictEqual(config.profile.origin, LIVE)
        assert.strictEqual(config.deploymentId, live.writer.deploymentId)
      }
      assert.deepEqual(await filesHolding(root, WRITER), [])
      assert.deepEqual(await filesHolding(root, ROTATED), ['runner.json'])
      const target = await applyTarget(db.pool, live.writer.deploymentId, state.identity.target)
      assert.strictEqual(target?.label, DESIGNATION.label)
      assert.strictEqual(target?.writer, 'intake-writer')
    })
  })

  test('nothing is designated without the address retyped, or for an app that only reads', async () => {
    await withLiveState(async ({ db, root, state }) => {
      const server = inventreeIdentity()
      const attempt = (from: ReadOnlyDevState, confirmOrigin: string) =>
        designateLiveWriter(db.pool, root, from, {
          ...DESIGNATION,
          confirmOrigin,
          send: server.send,
        })
      await expect(attempt(state, 'https://another.example.invalid')).rejects.toThrow(
        /^designation_not_confirmed$/,
      )
      const { live: _live, ...reading } = state.target
      await expect(attempt({ ...state, target: reading }, LIVE)).rejects.toThrow(
        /^live_app_designation_refused$/,
      )
      await expect(
        refreshLiveWriter(db.pool, root, state, {
          writerToken: WRITER,
          publicOrigin: INPUT.publicOrigin,
        }),
      ).rejects.toThrow(/^live_app_not_designated$/)
      assert.deepEqual(server.calls, [])
      assert.deepEqual(await designations(db), [])
      assert.deepEqual(await filesHolding(root, WRITER), [])
    })
  })

  test('a designation that stopped at any step is finished by running it again, and stays one', async () => {
    const stops: Record<string, (root: string) => Promise<void>> = {
      'after it was recorded, before its gate': (root) =>
        rm(join(root, 'retained/gate'), { recursive: true }),
      'after its gate, before its activation': (root) =>
        rm(join(root, 'retained/gate/activation.json')),
      'after its activation, before app.json': async () => {},
    }
    for (const [name, stop] of Object.entries(stops)) {
      await withLiveState(async ({ db, root, state }) => {
        await saveDevState(root, state)
        const designating = (label: string) =>
          designateLiveWriter(db.pool, root, state, {
            ...DESIGNATION,
            label,
            send: inventreeIdentity().send,
          })
        const first = await designating(DESIGNATION.label)
        // app.json is saved last, so every earlier stop leaves it without its writer.
        await stop(root)
        await expect(requireDesignatedApp(root), name).rejects.toThrow(/^live_app_not_designated$/)
        await requireUndesignatedApp(root)
        await expect(designating('Another name'), name).rejects.toThrow(/^designation_exists$/)

        const finished = await designating(DESIGNATION.label)
        assert.strictEqual(finished.writer?.deploymentId, first.writer?.deploymentId, name)
        assert.strictEqual((await designations(db)).length, 1, name)
        await saveDevState(root, finished)
        await requireDesignatedApp(root)
      })
    }
  })

  test('a gate deleted after designation is never made again', async () => {
    await withLiveState(async ({ db, root, state }) => {
      const live = await designateLiveWriter(db.pool, root, state, {
        ...DESIGNATION,
        send: inventreeIdentity().send,
      })
      await saveDevState(root, live)
      await rm(join(root, 'retained/gate'), { recursive: true })
      await expect(requireDesignatedApp(root)).rejects.toThrow(/^live_app_gate_missing$/)
      await expect(requireUndesignatedApp(root)).rejects.toThrow(/^live_app_gate_missing$/)
      const server = inventreeIdentity()
      await expect(
        designateLiveWriter(db.pool, root, live, { ...DESIGNATION, send: server.send }),
      ).rejects.toThrow(/^live_app_designation_refused$/)
      assert.deepEqual(server.calls, [])
      assert.strictEqual(await exists(join(root, 'retained/gate')), false)
    })
  })
})
