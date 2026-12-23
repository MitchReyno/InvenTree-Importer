import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe, expect } from 'vitest'
import { rawOutputEvents } from './events.ts'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pg from 'pg'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { ownedPgTools, testPostgresContainer } from '#test/support/pg-tools.ts'
import { lotSession } from '#test/support/sessions.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.service.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { RawOutputRecorder } from './raw-output.ts'
import { testCleanup } from '@invimport/test-kit'
import { retainRawOutput, startRawOutputWriter } from './storage.service.ts'
import { startLogCapture } from '#test/support/logs.ts'

useSystemClock()

describe('raw-output-storage', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** An inert value that must never reach a log or a stored row it wasn't meant for. */
  const CANARY = 'raw-output-storage-canary-7f3a'

  /**
   * A driver whose recorder saw one stdout frame, collected into the turn's sink as an adapter's
   * is, before `outcome` decides how the turn ends. Without `started`, the CLI never confirmed it ran.
   */
  function frameDriver(outcome: () => unknown, text = 'printed', started = true): SessionDriver {
    // Without `started` the CLI never ran, so it printed nothing either.
    return async (_turn, context) => {
      const recorder = new RawOutputRecorder({
        provider: 'claude',
        route: { kind: 'text' },
        secrets: [],
      })
      if (started) {
        recorder.providerStarted()
        const line = Buffer.from(JSON.stringify({ type: 'system', subtype: 'status', text }))
        recorder.stdoutChunk(line.length + 1)
        recorder.stdoutLine(line, JSON.parse(line.toString()))
      }
      context.rawOutput?.collect(recorder)
      await outcome()
    }
  }

  async function sessionIds(fixture: Fixture) {
    const capture = await fixture.seedCapture()
    return {
      capture,
      ...(await lotSession(fixture, capture, capture.packetA, { state: 'queued' })),
    }
  }

  async function session(fixture: Fixture) {
    return (await sessionIds(fixture)).attempt
  }

  async function runTurn(
    fixture: Fixture,
    attempt: string,
    driver: SessionDriver,
    options: {
      retention?: boolean
      signal?: AbortSignal
      deps?: Partial<SessionRunnerDeps>
    } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), 'raw-output-storage-'))
    const signal = options.signal ?? new AbortController().signal
    // A test that brings its own writer waits for it itself.
    const ownWriter = options.retention === false || options.deps?.rawOutputWriter !== undefined
    const writer = ownWriter ? undefined : startRawOutputWriter(fixture.runner.pool, signal)
    try {
      return await runSessionTurn(
        {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: {
            stateRoot: root,
            env: {},
            claudeExecutable: '/unused',
            codexExecutable: '/unused',
          },
          toolUrl: 'http://127.0.0.1:1',
          drivers: { 'synthetic-session/1': driver },
          rawOutputWriter: writer,
          ...options.deps,
        },
        attempt,
        signal,
      )
    } finally {
      // The turn has returned; its record is stored, or lost, once the writer is idle.
      await writer?.idle()
      await writer?.close()
      await rm(root, { recursive: true, force: true })
    }
  }

  function capture(text: string): RawOutputCaptureDto {
    return {
      stdout: {
        text,
        bytes_read: text.length,
        bytes_kept: text.length,
        bytes_omitted: 0,
        bytes_refused: 0,
        lines_read: 1,
        lines_omitted: 0,
      },
      stderr: { text: '', bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 },
      redactions: 0,
      incomplete: false,
    }
  }

  /** Collects the fixed events a call writes to stderr, so a test can check none holds a value. */
  async function capturingStderr<T>(action: () => Promise<T>) {
    const written: string[] = []
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      written.push(chunk.toString())
      return write(chunk as never, ...(rest as []))
    }) as typeof process.stderr.write
    // Raw output events go through their sink; here it writes them where this helper reads.
    const capture = startLogCapture({ level: 'debug' })
    const disable = rawOutputEvents.enable()
    const restoreWriter = rawOutputEvents.useWriter((line, done) => {
      process.stderr.write(line)
      done(true)
    })
    try {
      return { result: await action(), written: written.join('') }
    } finally {
      restoreWriter()
      disable()
      capture.stop()
      process.stderr.write = write
    }
  }

  const execute = promisify(execFile)

  /** The test server's log since `since`, read from its container. */
  async function serverLogSince(fixture: Fixture, since: Date) {
    const container = testPostgresContainer(fixture.db.url)
    const { stdout, stderr } = await execute(
      'docker',
      ['logs', '--since', since.toISOString(), container],
      { maxBuffer: 64 * 1024 * 1024 },
    )
    return stdout + stderr
  }

  test('neither a refused nor a logged insert puts a bound value in the server or app log', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await runTurn(
      fixture,
      attempt,
      frameDriver(() => {
        throw new NativeSessionError('agent_turn_failed')
      }),
      { retention: false },
    )
    // Every statement logged, as an operator chasing a slow query might set it.
    await fixture.db.pool.query(
      `ALTER ROLE ${fixture.runner.name} SET log_statement = 'all';
     ALTER ROLE ${fixture.runner.name} SET log_min_duration_statement = 0`,
    )
    const logged = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const since = new Date(Date.now() - 1000)

    const { written } = await capturingStderr(async () => {
      const stored = await retainRawOutput(logged, {
        attemptId: attempt,
        turn: 1n,
        provider: 'claude',
        state: 'failed',
        capture: capture(CANARY),
      })
      assert.strictEqual(stored, 'stored')
      // The same parameterized insert, unguarded, refused by the key alone.
      await expect(
        logged.query(
          `INSERT INTO agent_session_raw_output
           (attempt_id, turn_count, provider, settled_state, meta, capture)
         VALUES ($1, 1, 'claude', 'failed', '{}', $2)`,
          [attempt, CANARY],
        ),
      ).rejects.toMatchObject({ code: '23505' })
    }).finally(() => logged.end())

    assert.ok(!written.includes(CANARY))
    const log = await serverLogSince(fixture, since)
    assert.match(log, /agent_session_raw_output/)
    assert.ok(!log.includes(CANARY))
  })

  /** Rows aged `ages` days, for turns numbered from `firstTurn`. */
  async function seedRows(fixture: Fixture, attempt: string, ages: number[], firstTurn = 1) {
    for (const [index, days] of ages.entries()) {
      const turn = firstTurn + index
      await fixture.db.pool.query(
        `INSERT INTO agent_session_raw_output
         (attempt_id, turn_count, provider, settled_state, meta, capture, captured_at)
       VALUES ($1, $2, 'claude', 'failed', '{}', '{}', now() - make_interval(days => $3))`,
        [attempt, turn, days],
      )
    }
  }

  // 3.2.8 Archives keep the table and none of its rows.

  test('a dump and restore keeps the raw output table empty', { timeout: 60_000 }, async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await seedRows(fixture, attempt, [0])
    const restored = await isolatedDatabase({ migrate: false, restore: true })
    testCleanup(t).after(() => restored.dispose())
    const root = await realpath(await mkdtemp(join(tmpdir(), 'raw-output-dump-')))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))

    const exporter = await fixture.db.pool.connect()
    try {
      await exporter.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
      const snapshot = await exporter.query<{ id: string }>('SELECT pg_export_snapshot() AS id')
      await ownedPgTools.dump(fixture.db.url, snapshot.rows[0]!.id, join(root, 'database.dump'))
      await exporter.query('COMMIT')
    } finally {
      exporter.release()
    }
    await ownedPgTools.restore(restored.url, join(root, 'database.dump'))

    const kept = await restored.pool.query(
      'SELECT count(*)::int AS n FROM agent_session_raw_output',
    )
    assert.strictEqual(kept.rows[0].n, 0)
    const sessions = await restored.pool.query('SELECT count(*)::int AS n FROM agent_session')
    assert.ok(sessions.rows[0].n > 0)
  })
})
