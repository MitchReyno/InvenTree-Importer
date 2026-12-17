import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import {
  RAW_OUTPUT_APPLICATION,
  RawOutputConnection,
  RawOutputUnavailable,
  rawOutputConnectionAvailable,
  retainRawOutput,
  sweepRawOutput,
} from '#/agents/raw-output-storage.service.ts'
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
      'SELECT pid FROM pg_stat_activity WHERE application_name = $1',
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

  test('a store cut at its deadline ends raw output, and a sweep queued before it never dials', async (t) => {
    const fixture = await fixtureFor(t)
    const connection = await open(fixture)
    // Released here, not in a later hook: the fixture's cleanup runs first and waits for its clients.
    const blocker = await fixture.db.pool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE agent_session_raw_output IN ACCESS EXCLUSIVE MODE')
      const seen = new Set<number>()
      let watching = true
      const watch = (async () => {
        while (watching) {
          for (const pid of await rawOutputBackends(fixture)) {
            seen.add(pid)
          }
          await sleep(20)
        }
      })()
      const store = retainRawOutput(
        connection,
        { attemptId: randomUUID(), turn: 1n, provider: 'claude', state: 'finished', capture },
        { deadlineMs: 300 },
      )
      // Queued behind the store, before the cut.
      const sweep = sweepRawOutput(connection, new AbortController().signal)
      assert.strictEqual(await store, 'unavailable')
      await expect(sweep).rejects.toThrow(RawOutputUnavailable)
      await sleep(300)
      watching = false
      await watch
      assert.strictEqual(connection.available, false)
      await expect(connection.connect()).rejects.toThrow(RawOutputUnavailable)
      // Raw output never had more than its one backend.
      assert.strictEqual(seen.size, 1)
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined)
      blocker.release()
      await connection.close()
    }
  })
})
