import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, type TestContext, describe } from 'vitest'
import { executedTuples, seedsFrom, testCleanup } from '@invimport/test-kit'
import { rawOutputEvents } from './events.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { generator } from '#test/support/continuation.ts'
import { lotSession } from '#test/support/sessions.ts'
import {
  RAW_OUTPUT_APPLICATION,
  RawOutputConnection,
  RawOutputUnavailable,
  rawOutputConnectionAvailable,
  retainRawOutput,
  startRawOutputSweep,
  startRawOutputWriter,
  sweepRawOutput,
} from './storage.service.ts'
import { startLogCapture } from '#test/support/logs.ts'

useSystemClock()

describe('raw-output-connection', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function fixtureFor(t: TestContext) {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    return fixture
  }

  /** Raw output's backends, as the server sees them. */
  async function rawOutputBackends(fixture: Fixture) {
    const result = await fixture.db.pool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
        WHERE application_name = $1 AND datname = current_database()`,
      [RAW_OUTPUT_APPLICATION],
    )
    return result.rows.map((row) => row.pid)
  }

  /** The raw output events written to stderr while `work` runs. */
  async function events(work: () => Promise<void>) {
    const written: string[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      written.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    // Raw output events go through their sink; here it writes them where this helper reads.
    const capture = startLogCapture({ level: 'debug' })
    const disable = rawOutputEvents.enable()
    const restoreWriter = rawOutputEvents.useWriter((line, done) => {
      process.stderr.write(line)
      done(true)
    })
    try {
      await work()
    } finally {
      restoreWriter()
      disable()
      capture.stop()
      process.stderr.write = write
    }
    return written.flatMap((text) => text.split('\n').filter(Boolean))
  }

  function open(fixture: Fixture) {
    return RawOutputConnection.open(fixture.runner.url, performance.now() + 5_000)
  }

  const capture: RawOutputCaptureDto = {
    stdout: {
      text: 'printed',
      bytes_read: 8,
      bytes_kept: 7,
      bytes_omitted: 0,
      bytes_refused: 0,
      lines_read: 1,
      lines_omitted: 0,
    },
    stderr: { text: '', bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 },
    redactions: 0,
    incomplete: false,
  }

  test('raw output opens only with a connection to spare in the role and the database', async (t) => {
    const fixture = await fixtureFor(t)
    const name = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await fixture.db.pool.query(
      `CREATE ROLE ${name} LOGIN PASSWORD '${password}' CONNECTION LIMIT 5`,
    )
    const url = new URL(fixture.runner.url)
    url.username = name
    url.password = password
    const database = (
      await fixture.db.pool.query<{ name: string }>('SELECT current_database() AS name')
    ).rows[0]!.name
    const pool = new pg.Pool({ connectionString: url.toString(), max: 5 })
    const held: pg.PoolClient[] = []
    try {
      // Four of the role's five held, as a full turns' pool: one to spare.
      for (let count = 0; count < 3; count += 1) {
        held.push(await pool.connect())
      }
      assert.strictEqual(await rawOutputConnectionAvailable(pool), true)
      // All five in use, the check's own included: none to spare.
      held.push(await pool.connect())
      assert.strictEqual(await rawOutputConnectionAvailable(pool), false)
      held.pop()!.release()
    } finally {
      for (const client of held.splice(0)) {
        client.release()
      }
      await pool.end()
    }
    // A database of its own, so only this test's connections count against its limit.
    await fixture.db.pool.query(`CREATE DATABASE "${database}_room" CONNECTION LIMIT 4`)
    const room = new URL(url)
    room.pathname = `/${database}_room`
    const roomPool = new pg.Pool({ connectionString: room.toString(), max: 4 })
    try {
      for (let count = 0; count < 3; count += 1) {
        held.push(await roomPool.connect())
      }
      // The check's own connection makes four of four: none to spare.
      assert.strictEqual(await rawOutputConnectionAvailable(roomPool), false)
      // Another role's session, which this role can't see in pg_stat_activity, counts too.
      held.pop()!.release()
      const other = new URL(fixture.runner.url)
      other.pathname = `/${database}_room`
      other.username = new URL(fixture.db.url).username
      other.password = new URL(fixture.db.url).password
      const otherClient = new pg.Client({ connectionString: other.toString() })
      await otherClient.connect()
      try {
        assert.strictEqual(await rawOutputConnectionAvailable(roomPool), false)
      } finally {
        await otherClient.end()
      }
      held.push(await roomPool.connect())
      await fixture.db.pool.query(`ALTER DATABASE "${database}_room" CONNECTION LIMIT 5`)
      assert.strictEqual(await rawOutputConnectionAvailable(roomPool), true)
    } finally {
      for (const client of held) {
        client.release()
      }
      await roomPool.end()
      await fixture.db.pool.query(`DROP DATABASE "${database}_room"`)
      await fixture.db.pool.query(`DROP ROLE ${name}`)
    }
  })

  test('losing the connection fails waiting work, never reconnects, and is reported once', async (t) => {
    const fixture = await fixtureFor(t)
    const connection = await open(fixture)
    let lost = 0
    connection.onLost(() => {
      lost += 1
    })
    const logged = await events(async () => {
      const lease = await connection.connect()
      const waiting = connection.connect()
      // Handled at once: the loss below can reject it before the check further down is attached.
      waiting.catch(() => undefined)
      const [pid] = await rawOutputBackends(fixture)
      assert.ok(pid)
      // An idle disconnect, as the server sees it.
      await fixture.db.pool.query('SELECT pg_terminate_backend($1)', [pid])
      await expect(waiting).rejects.toThrow(RawOutputUnavailable)
      lease.release()
      await expect(connection.connect()).rejects.toThrow(RawOutputUnavailable)
      await sleep(200)
    })
    await connection.close()
    assert.strictEqual(connection.available, false)
    assert.strictEqual(lost, 1)
    assert.deepEqual(await rawOutputBackends(fixture), [])
    assert.strictEqual(logged.filter((line) => line.includes('raw_output_disabled')).length, 1)
  })

  /** A session that has run `turns` turns, so each may store a record. */
  async function sessionWithTurns(fixture: Fixture, turns: number) {
    const batch = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, batch, batch.packetA, { state: 'queued' })
    await fixture.db.pool.query('UPDATE agent_session SET turn_count = $2 WHERE attempt_id = $1', [
      attempt,
      turns,
    ])
    return attempt
  }

  function record(attemptId: string, turn: bigint) {
    return { attemptId, turn, provider: 'claude' as const, state: 'finished' as const, capture }
  }

  async function storedTurns(fixture: Fixture, attempt: string) {
    const stored = await fixture.db.pool.query<{ turn: string }>(
      `SELECT turn_count::text AS turn FROM agent_session_raw_output
        WHERE attempt_id = $1 ORDER BY turn_count`,
      [attempt],
    )
    return stored.rows.map((row) => Number(row.turn))
  }

  async function seedExpired(fixture: Fixture, attempt: string, turn: number) {
    await fixture.db.pool.query(
      `INSERT INTO agent_session_raw_output
         (attempt_id, turn_count, provider, settled_state, meta, capture, captured_at)
       VALUES ($1, $2, 'claude', 'finished', '{}', '{}', now() - interval '15 days')`,
      [attempt, turn],
    )
  }

  /** Runs `work` while another transaction holds the table in `mode`. */
  async function whileLocked(fixture: Fixture, mode: string, work: () => Promise<void>) {
    // Released here, not in a later hook: the fixture's cleanup runs first and waits for its clients.
    const blocker = await fixture.db.pool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query(`LOCK TABLE agent_session_raw_output IN ${mode} MODE`)
      await work()
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined)
      blocker.release()
    }
  }

  /**
   * A store behind a held lock that only the app's deadline can end: once the store has set the
   * server's own timeouts, they are put out of reach.
   */
  async function cutStore(connection: RawOutputConnection, row: ReturnType<typeof record>) {
    const started = performance.now()
    let lease: pg.PoolClient | undefined
    const source = {
      options: connection.options,
      connect: async () => (lease = await connection.connect()),
    }
    const result = await retainRawOutput(source, row, {
      deadlineMs: 300,
      between: async (step) => {
        if (step === 'bound') {
          await lease!.query(
            "SELECT set_config('statement_timeout', '60s', true), set_config('lock_timeout', '60s', true)",
          )
        }
      },
    })
    // The test server ends the blocker's idle transaction after 10 s, which would free the store too.
    assert.isBelow(performance.now() - started, 5_000)
    return result
  }

  // The lock `backupArchive` takes on every table (operations/archive.service.ts).
  const BACKUP_LOCK = 'SHARE'

  test("a store behind a backup's lock loses its record, and the next one is stored", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await sessionWithTurns(fixture, 2)
    const connection = await open(fixture)
    const writer = startRawOutputWriter(connection, new AbortController().signal)
    connection.onLost(() => void writer.close())
    try {
      const before = await rawOutputBackends(fixture)
      const logged = await events(async () => {
        await whileLocked(fixture, BACKUP_LOCK, async () => {
          writer.enqueue({ row: record(attempt, 1n), capture: Promise.resolve(capture) })
          await writer.idle()
        })
      })
      assert.ok(logged.some((line) => line.includes('raw_output_store_failed')))
      assert.ok(logged.some((line) => line.includes('"sqlstate":"55P03"')))
      assert.ok(!logged.some((line) => line.includes('raw_output_disabled')))
      assert.strictEqual(writer.running(), true)

      writer.enqueue({ row: record(attempt, 2n), capture: Promise.resolve(capture) })
      await writer.idle()
      assert.deepEqual(await storedTurns(fixture, attempt), [2])
      assert.deepEqual(await rawOutputBackends(fixture), before)
    } finally {
      await writer.close()
      await connection.close()
    }
  })

  test("a sweep behind a backup's lock fails its run, and the next scheduled run deletes", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await sessionWithTurns(fixture, 1)
    await seedExpired(fixture, attempt, 1)
    const connection = await open(fixture)
    const shutdown = new AbortController()
    let sweep: ReturnType<typeof startRawOutputSweep> | undefined
    try {
      const before = await rawOutputBackends(fixture)
      const logged = await events(async () => {
        await whileLocked(fixture, BACKUP_LOCK, async () => {
          sweep = startRawOutputSweep(connection, shutdown.signal, { intervalMs: 500 })
          // Longer than the sweep's 5 s lock wait, so its first run has failed.
          await sleep(5_500)
          assert.deepEqual(await storedTurns(fixture, attempt), [1])
        })
        await expect.poll(() => storedTurns(fixture, attempt), { timeout: 10_000 }).toEqual([])
      })
      assert.ok(logged.some((line) => line.includes('"sqlstate":"55P03"')))
      assert.ok(!logged.some((line) => line.includes('raw_output_disabled')))
      assert.strictEqual(connection.available, true)
      assert.deepEqual(await rawOutputBackends(fixture), before)
    } finally {
      await sweep?.close()
      await connection.close()
    }
  })

  test('a store cut at its deadline gives the connection to the sweep queued behind it', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await sessionWithTurns(fixture, 1)
    await seedExpired(fixture, attempt, 1)
    const connection = await open(fixture)
    try {
      const before = await rawOutputBackends(fixture)
      let sweep: Promise<number> | undefined
      await whileLocked(fixture, 'ACCESS EXCLUSIVE', async () => {
        const store = cutStore(connection, record(attempt, 1n))
        sweep = sweepRawOutput(connection, new AbortController().signal)
        sweep.catch(() => undefined)
        assert.strictEqual(await store, 'unavailable')
      })
      assert.strictEqual(await sweep, 1)
      assert.strictEqual(connection.available, true)
      assert.deepEqual(await rawOutputBackends(fixture), before)
    } finally {
      await connection.close()
    }
  })

  test('any order of locks, stores and sweeps leaves one usable connection', async (t) => {
    const fixture = await fixtureFor(t)
    const seeds = seedsFrom('intake/raw-output-connection', [20261223, 7, 688])
    const executed = executedTuples('intake/raw-output-connection', 'default')
    const EVENTS = ['lock', 'unlock', 'store', 'cut store', 'sweep', 'refused store'] as const
    const STEPS = 12
    try {
      for (const seed of seeds) {
        const { pick } = generator(seed)
        const attempt = await sessionWithTurns(fixture, STEPS)
        const connection = await open(fixture)
        const blocker = await fixture.db.pool.connect()
        const [backend] = await rawOutputBackends(fixture)
        const history: string[] = []
        const expected: number[] = []
        let locked = false
        try {
          for (let step = 1; step <= STEPS; step += 1) {
            const event = pick(EVENTS)
            history.push(event)
            const context = `seed ${seed}: ${history.join(', ')}`
            if (event === 'lock' && !locked) {
              await blocker.query('BEGIN')
              await blocker.query(`LOCK TABLE agent_session_raw_output IN ${BACKUP_LOCK} MODE`)
              locked = true
            } else if (event === 'unlock' && locked) {
              await blocker.query('ROLLBACK')
              locked = false
            } else if (event === 'store' || event === 'cut store') {
              const row = record(attempt, BigInt(step))
              // Behind the lock, PostgreSQL's lock timeout ends a store and the app ends a cut one.
              // Unlocked, both get the usual deadline.
              const result = await (locked && event === 'cut store'
                ? cutStore(connection, row)
                : retainRawOutput(connection, row))
              assert.strictEqual(result, locked ? 'unavailable' : 'stored', context)
              if (!locked) {
                expected.push(step)
              }
            } else if (event === 'refused store') {
              // A statement error of another kind, before or after the lock is released.
              const result = await retainRawOutput(connection, record('not-a-uuid', 1n))
              assert.strictEqual(result, 'unavailable', context)
            } else if (event === 'sweep') {
              const swept = sweepRawOutput(connection, new AbortController().signal, {
                batchDeadlineMs: locked ? 300 : undefined,
              })
              if (locked) {
                await expect(swept, context).rejects.toThrow()
              } else {
                assert.strictEqual(await swept, 0, context)
              }
            }
            const session = await fixture.db.pool.query<{ pid: number; state: string }>(
              `SELECT pid, state FROM pg_stat_activity
                WHERE application_name = $1 AND datname = current_database()`,
              [RAW_OUTPUT_APPLICATION],
            )
            assert.strictEqual(connection.available, true, context)
            // The same backend, holding no transaction or lock once its work has returned.
            assert.deepEqual(session.rows, [{ pid: backend!, state: 'idle' }], context)
            assert.deepEqual(await storedTurns(fixture, attempt), expected, context)
          }
          executed.add(seed, STEPS)
        } finally {
          await blocker.query('ROLLBACK').catch(() => undefined)
          blocker.release()
          await connection.close()
        }
        await expect.poll(() => rawOutputBackends(fixture)).toEqual([])
      }
    } finally {
      executed.report()
    }
  })
})
