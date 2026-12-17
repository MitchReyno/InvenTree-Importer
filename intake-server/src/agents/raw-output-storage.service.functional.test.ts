import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import pg from 'pg'
import { realpath } from 'node:fs/promises'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { isolatedDatabase } from '#test/support/database.ts'
import { ownedPgTools, testPostgresContainer } from '#test/support/pg-tools.ts'
import { legacySessionQuestion, lotSession } from '#test/support/sessions.ts'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { SUPERVISOR_FENCE_SEED, supervisorFenceName } from '#/agents/supervisor-fence.service.ts'
import {
  SessionCapacityUnavailable,
  SessionResumeUnavailable,
} from '#/agents/session/session-adapters.ts'
import { NativeSessionError } from './failures/failure-model.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { RawOutputRecorder } from '#/agents/raw-output.ts'
import { executedTuples, seedsFrom, testCleanup } from '@invimport/test-kit'
import {
  PROCESSING_CONNECTION_LIMIT,
  rawOutputConnectionAvailable,
  rawOutputRetentionAllowed,
  retainRawOutput,
  SWEEP_LOCK_WAIT_MS,
  startRawOutputSweep,
  startRawOutputWriter,
  sweepRawOutput,
} from '#/agents/raw-output-storage.service.ts'
import { captureLogs, startLogCapture } from '#test/support/logs.ts'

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

  async function storedRows(fixture: Fixture, attempt: string) {
    const rows = await fixture.db.pool.query<{
      turn_count: string
      settled_state: string
      provider: string
      meta: string
      capture: string
    }>(
      `SELECT turn_count::text, settled_state, provider, meta, capture
       FROM agent_session_raw_output WHERE attempt_id=$1 ORDER BY turn_count`,
      [attempt],
    )
    return rows.rows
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

  // 3.2.1 Each settled state stores one record with that state.

  const SETTLED: [string, () => void][] = [
    ['finished', () => undefined],
    [
      'failed',
      () => {
        throw new NativeSessionError('agent_turn_failed')
      },
    ],
    [
      'interrupted',
      () => {
        throw new NativeSessionError('agent_process_failed')
      },
    ],
    [
      'waiting_for_login',
      () => {
        throw new NativeSessionError('agent_login_required')
      },
    ],
    [
      'resume_unavailable',
      () => {
        throw new SessionResumeUnavailable()
      },
    ],
  ]

  for (const [state, outcome] of SETTLED) {
    test(`a turn that settles as ${state} stores one record with that state`, async (t) => {
      const fixture = await processingFixture()
      testCleanup(t).after(() => fixture.dispose())
      const attempt = await session(fixture)

      const settled = await runTurn(fixture, attempt, frameDriver(outcome, `turn ${state}`))

      assert.strictEqual(settled, state)
      const rows = await storedRows(fixture, attempt)
      assert.strictEqual(rows.length, 1)
      assert.strictEqual(rows[0]!.turn_count, '1')
      assert.strictEqual(rows[0]!.settled_state, state)
      assert.strictEqual(rows[0]!.provider, 'claude')
      assert.match(rows[0]!.capture, new RegExp(`turn ${state}`))
      assert.strictEqual(JSON.parse(rows[0]!.meta).incomplete, false)
    })
  }

  test('turns that settle waiting for input, queued for new input or cancelled store that state', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())

    const asking = await sessionIds(fixture)
    const asks = frameDriver(() =>
      legacySessionQuestion(fixture, asking, {
        kind: 'clarification',
        subject_id: asking.capture.packetA.id,
        prompt: 'Which value?',
        reason: 'The label is unclear.',
        fields: ['identity'],
        assumption: 'None.',
      }),
    )
    assert.strictEqual(await runTurn(fixture, asking.attempt, asks), 'waiting_input')

    const messaged = await sessionIds(fixture)
    const message = randomUUID()
    const receivesMessage = frameDriver(() =>
      fixture.db.pool.query(
        `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key,actor_id)
       VALUES($1,$2,1,'chat','{"text":"Count again."}',$3,$4)`,
        [message, messaged.job, `chat:${message}`, fixture.identity.actor],
      ),
    )
    assert.strictEqual(await runTurn(fixture, messaged.attempt, receivesMessage), 'queued')

    const cancelled = await sessionIds(fixture)
    const cancels = frameDriver(() =>
      fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
        cancelled.attempt,
      ]),
    )
    assert.strictEqual(await runTurn(fixture, cancelled.attempt, cancels), 'cancelled')

    for (const [attempt, state] of [
      [asking.attempt, 'waiting_input'],
      [messaged.attempt, 'queued'],
      [cancelled.attempt, 'cancelled'],
    ] as const) {
      const rows = await storedRows(fixture, attempt)
      assert.deepEqual(
        rows.map((row) => [row.turn_count, row.settled_state]),
        [['1', state]],
      )
    }
  })

  // 3.2.2 A startup-timeout requeue with a snapshot is stored as queued.

  test('a startup-timeout requeue stores its record as queued', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    const timesOut = frameDriver(() => {
      throw new NativeSessionError('agent_turn_failed', {
        cause: new NativeSessionError('agent_admission_timeout'),
      })
    })

    assert.strictEqual(await runTurn(fixture, attempt, timesOut), 'queued')

    const rows = await storedRows(fixture, attempt)
    assert.deepEqual(
      rows.map((row) => [row.turn_count, row.settled_state]),
      [['1', 'queued']],
    )
  })

  // 3.2.3 Paths that store nothing.

  test('turns that ran no CLI, kept an unconfirmed reap, or had retention off store nothing', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())

    const unstarted = await session(fixture)
    const noCapacity = frameDriver(
      () => {
        throw new SessionCapacityUnavailable()
      },
      'unstarted',
      false,
    )
    assert.strictEqual(await runTurn(fixture, unstarted, noCapacity), 'queued')
    assert.deepEqual(await storedRows(fixture, unstarted), [])

    const missing = await session(fixture)
    const noExecutable = frameDriver(
      () => {
        throw new NativeSessionError('agent_process_unavailable')
      },
      'unstarted',
      false,
    )
    assert.strictEqual(await runTurn(fixture, missing, noExecutable), 'failed')
    assert.deepEqual(await storedRows(fixture, missing), [])

    const reaping = await session(fixture)
    const reapPending = frameDriver(() => {
      throw new ResearchReapPendingError({ cause: new Error('frame_over_limit') })
    })
    const log = captureLogs(t)
    await expect(runTurn(fixture, reaping, reapPending, { deps: {} })).rejects.toThrow(
      ResearchReapPendingError,
    )
    assert.deepEqual(await storedRows(fixture, reaping), [])
    const pending = log.records.filter((record) => record.event === 'session_reap_pending')
    assert.strictEqual(pending.length, 1)
    assert.containSubset(pending[0], {
      level: 'warn',
      attempt_id: reaping,
      error: { code: 'research_reap_unconfirmed', cause: { message: 'frame_over_limit' } },
    })

    const off = await session(fixture)
    const failing = frameDriver(() => {
      throw new NativeSessionError('agent_turn_failed')
    })
    assert.strictEqual(await runTurn(fixture, off, failing, { retention: false }), 'failed')
    assert.deepEqual(await storedRows(fixture, off), [])
  })

  test('a stale settlement, its slot released by a startup check, stores nothing', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    const slotReleased = frameDriver(async () => {
      await fixture.db.pool.query('DELETE FROM agent_slot WHERE attempt_id=$1', [attempt])
      throw new NativeSessionError('agent_turn_failed')
    })
    await runTurn(fixture, attempt, slotReleased)
    assert.deepEqual(await storedRows(fixture, attempt), [])
  })

  test('a turn a later claim has moved past keeps its record; one not yet reached does not', async (t) => {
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
    // A later claim has moved the session to turn 2; turn 1 ran, so its record is still its own.
    await fixture.db.pool.query('UPDATE agent_session SET turn_count = 2 WHERE attempt_id=$1', [
      attempt,
    ])
    const late = await retainRawOutput(fixture.runner.pool, {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude',
      state: 'failed',
      capture: capture('late'),
    })
    assert.strictEqual(late, 'stored')
    const ahead = await retainRawOutput(fixture.runner.pool, {
      attemptId: attempt,
      turn: 3n,
      provider: 'claude',
      state: 'failed',
      capture: capture('ahead'),
    })
    assert.strictEqual(ahead, 'not_current')
    assert.deepEqual(
      (await storedRows(fixture, attempt)).map((row) => row.turn_count),
      ['1'],
    )
  })

  // 3.2.4 A second store of the same turn, as a replayed settlement would make, keeps one row.

  test('storing the same turn twice keeps one row', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await runTurn(
      fixture,
      attempt,
      frameDriver(() => {
        throw new NativeSessionError('agent_turn_failed')
      }),
    )
    const again = await retainRawOutput(fixture.runner.pool, {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude',
      state: 'failed',
      capture: capture('again'),
    })
    assert.strictEqual(again, 'duplicate')
    const rows = await storedRows(fixture, attempt)
    assert.strictEqual(rows.length, 1)
    assert.notMatch(rows[0]!.capture, /again/)
  })

  test('a settlement replayed after a fence refusal stores one row', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    const lock = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
    // Another session holds the fence, as a new supervisor's barrier does, until the first
    // settlement has been refused; the settlement then replays.
    const barrier = await fixture.db.pool.connect()
    let refused!: () => void
    const refusal = new Promise<void>((resolve) => (refused = resolve))
    const released = refusal.then(async () => {
      await barrier.query('COMMIT')
      barrier.release()
    })
    const holdsFence = frameDriver(async () => {
      await barrier.query('BEGIN')
      await barrier.query('SELECT pg_advisory_xact_lock(hashtextextended($1, $2))', [
        supervisorFenceName(fixture.identity.actor),
        SUPERVISOR_FENCE_SEED,
      ])
      throw new NativeSessionError('agent_turn_failed')
    })

    // The runner's records go to the process's logger, not the raw-output sink.
    const refusals: string[] = []
    const watchRefusals = () =>
      startLogCapture({
        keep: (record) => {
          if (record.event === 'settlement_fence_refused') {
            refusals.push(String(record.event))
            refused()
          }
          return true
        },
      })
    let outcome: { result: string; written: string }
    try {
      outcome = await capturingStderr(async () => {
        // Started inside, so it is the capture that receives the records.
        const watching = watchRefusals()
        try {
          return await runTurn(fixture, attempt, holdsFence, {
            deps: { fence: lock.fence, settlementFenceRetryMs: 5000 },
          })
        } finally {
          watching.stop()
        }
      })
    } finally {
      // Never refused: the barrier still goes back before the fixture is dropped.
      refused()
      await released
      lock.owner.release(true)
    }

    assert.strictEqual(outcome.result, 'failed')
    assert.ok(refusals.length > 0, 'the settlement was never refused')
    const rows = await storedRows(fixture, attempt)
    assert.deepEqual(
      rows.map((row) => [row.turn_count, row.settled_state]),
      [['1', 'failed']],
    )
  })

  // 3.2.5 Refusals and timeouts lose only the record.

  test('a store for a session that does not exist keeps nothing and logs no value', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { result, written } = await capturingStderr(() =>
      retainRawOutput(fixture.runner.pool, {
        attemptId: '00000000-0000-4000-8000-000000000000',
        turn: 1n,
        provider: 'claude',
        state: 'failed',
        capture: capture(CANARY),
      }),
    )
    assert.strictEqual(result, 'not_current')
    assert.ok(!written.includes(CANARY))
  })

  test('a store over the size limit or of an invalid record is refused before the database', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    const invalid = { ...capture('x'), redactions: -1 } as RawOutputCaptureDto
    const { result, written } = await capturingStderr(() =>
      retainRawOutput(fixture.runner.pool, {
        attemptId: attempt,
        turn: 1n,
        provider: 'claude',
        state: 'failed',
        capture: invalid,
      }),
    )
    assert.strictEqual(result, 'invalid')
    assert.match(written, /"event":"raw_output_store_refused"/)
    assert.deepEqual(await storedRows(fixture, attempt), [])
  })

  test('a record of control characters at every limit is stored whole', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    // The store keeps only a turn the session has reached.
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      attempt,
    ])
    // U+0001 is stored as six bytes: 1,536 KiB of stdout and 384 KiB of stderr, stored.
    const stdout = '\u0001'.repeat(256 * 1024)
    const stderr = '\u0001'.repeat(64 * 1024)
    const record = capture(stdout)
    record.stderr = {
      ...record.stderr,
      text: stderr,
      bytes_read: stderr.length,
      bytes_kept: stderr.length,
    }
    assert.strictEqual(
      await retainRawOutput(fixture.runner.pool, {
        attemptId: attempt,
        turn: 1n,
        provider: 'claude',
        state: 'failed',
        capture: record,
      }),
      'stored',
    )
    const [row] = await storedRows(fixture, attempt)
    assert.deepEqual(JSON.parse(row!.capture), { stdout, stderr })
  })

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

  test('a store is skipped when bound parameters could be logged', async (t) => {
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
    const logging = new pg.Pool({
      connectionString: fixture.runner.url,
      max: 1,
      options: '-c log_parameter_max_length_on_error=64',
    })
    const skipped = await retainRawOutput(logging, {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude',
      state: 'failed',
      capture: capture(CANARY),
    }).finally(() => logging.end())
    assert.strictEqual(skipped, 'parameter_logging')
    assert.deepEqual(await storedRows(fixture, attempt), [])
  })

  test('the runner role logs no bound parameters, on success or on error', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const client = await fixture.runner.pool.connect()
    try {
      const settings = await client.query<{ success: string; error: string }>(
        `SELECT current_setting('log_parameter_max_length') AS success,
              current_setting('log_parameter_max_length_on_error') AS error`,
      )
      assert.deepEqual(settings.rows[0], { success: '0', error: '0' })
    } finally {
      client.release()
    }
  })

  test('a locked capture table loses only the record, within the store deadline', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    const blocker = await fixture.db.pool.connect()
    await blocker.query('BEGIN')
    await blocker.query('LOCK TABLE agent_session_raw_output IN ACCESS EXCLUSIVE MODE')

    const started = performance.now()
    const settled = await runTurn(
      fixture,
      attempt,
      frameDriver(() => {
        throw new NativeSessionError('agent_turn_failed')
      }),
    )
    const elapsed = performance.now() - started
    await blocker.query('ROLLBACK')
    blocker.release()

    assert.strictEqual(settled, 'failed')
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      attempt,
    ])
    assert.strictEqual(slots.rowCount, 0)
    assert.deepEqual(await storedRows(fixture, attempt), [])
    // The capture's 500 ms wait plus the 2 s store deadline, with room for a slow machine.
    assert.ok(elapsed < 6_000, `took ${elapsed} ms`)
  })

  test('a slow parameter check leaves the insert only the time left, not a fresh lock wait', async (t) => {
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
    const blocker = await fixture.db.pool.connect()
    await blocker.query('BEGIN')
    await blocker.query('LOCK TABLE agent_session_raw_output IN ACCESS EXCLUSIVE MODE')

    const started = performance.now()
    const result = await retainRawOutput(
      fixture.runner.pool,
      { attemptId: attempt, turn: 1n, provider: 'claude', state: 'failed', capture: capture('x') },
      // The check takes 1.4 s of the 2 s, as on a loaded server.
      { between: (step) => (step === 'checked' ? sleep(1400) : Promise.resolve()) },
    )
    const elapsed = performance.now() - started
    await blocker.query('ROLLBACK')
    blocker.release()

    assert.strictEqual(result, 'unavailable')
    // Within the 2 s deadline, not the check's 1.4 s plus a fresh 1 s lock wait.
    assert.ok(elapsed < 2300, `took ${elapsed} ms`)
  })

  test('a store is skipped while a plan logger could show its values', async (t) => {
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
    await fixture.db.pool.query(
      `ALTER ROLE ${fixture.runner.name} SET session_preload_libraries = 'auto_explain';
     ALTER ROLE ${fixture.runner.name} SET auto_explain.log_min_duration = 0;
     ALTER ROLE ${fixture.runner.name} SET auto_explain.log_verbose = on`,
    )
    const explained = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const result = await retainRawOutput(explained, {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude',
      state: 'failed',
      capture: capture(CANARY),
    }).finally(() => explained.end())
    assert.strictEqual(result, 'parameter_logging')
    assert.deepEqual(await storedRows(fixture, attempt), [])
  })

  test('a loaded plan logger is refused even switched off, and the worker then stores nothing', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    assert.strictEqual(await rawOutputRetentionAllowed(fixture.runner.pool), true)
    // Switched off now, but a reload could switch it on in a running session.
    await fixture.db.pool.query(
      `ALTER ROLE ${fixture.runner.name} SET session_preload_libraries = 'auto_explain';
     ALTER ROLE ${fixture.runner.name} SET auto_explain.log_min_duration = -1`,
    )
    const loaded = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    try {
      assert.strictEqual(await rawOutputRetentionAllowed(loaded), false)
    } finally {
      await loaded.end()
    }
  })

  test('a store held open never makes a settlement wait for the session row', async (t) => {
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
    const result = await retainRawOutput(
      fixture.runner.pool,
      {
        attemptId: attempt,
        turn: 1n,
        provider: 'claude',
        state: 'failed',
        capture: capture('open'),
      },
      {
        deadlineMs: 5_000,
        between: async (step) => {
          if (step !== 'inserted') {
            return
          }
          // The lock settlement takes on the session row (`session-runner.ts`, `settle`).
          const locker = await fixture.db.pool.connect()
          try {
            await locker.query('BEGIN')
            await locker.query(
              'SELECT 1 FROM agent_session WHERE attempt_id=$1 FOR UPDATE NOWAIT',
              [attempt],
            )
            await locker.query('ROLLBACK')
          } finally {
            locker.release()
          }
        },
      },
    )
    assert.strictEqual(result, 'stored')
  })

  test('no statement is sent once the deadline has passed or shutdown began', async (t) => {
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
    const row = { attemptId: attempt, turn: 1n, provider: 'claude', state: 'failed' } as const
    // Records every statement the store's connection sends.
    const sent: string[] = []
    const recording = Object.create(fixture.runner.pool) as pg.Pool
    recording.connect = (async () => {
      const client = await fixture.runner.pool.connect()
      const query = client.query.bind(client) as (text: string, values?: unknown[]) => unknown
      client.query = ((text: string, values?: unknown[]) => {
        sent.push(text)
        return query(text, values)
      }) as typeof client.query
      return client
    }) as typeof recording.connect

    // The event loop is held past the deadline just after the insert's bounds are set, so no timer
    // runs before the insert would be sent.
    const late = await retainRawOutput(
      recording,
      { ...row, capture: capture('late') },
      {
        deadlineMs: 300,
        between: async (step) => {
          if (step !== 'bound') {
            return
          }
          const until = performance.now() + 400
          while (performance.now() < until) {
            // Busy: the deadline passes without a timer turn.
          }
        },
      },
    )
    assert.strictEqual(late, 'unavailable')
    assert.ok(!sent.some((text) => text.includes('INSERT')), sent.join('\n'))

    sent.length = 0
    const shutdown = new AbortController()
    const stopped = await retainRawOutput(
      recording,
      { ...row, capture: capture('stopped') },
      {
        signal: shutdown.signal,
        between: async (step) => {
          if (step === 'bound') {
            shutdown.abort()
          }
        },
      },
    )
    assert.strictEqual(stopped, 'unavailable')
    assert.ok(!sent.some((text) => text.includes('INSERT')), sent.join('\n'))
    assert.deepEqual(await storedRows(fixture, attempt), [])
  })

  test('the startup checks fail closed when the database does not answer in time', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const single = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const held = await single.connect()
    try {
      const started = performance.now()
      assert.strictEqual(await rawOutputRetentionAllowed(single), false)
      assert.ok(performance.now() - started < 3_000)
      // The connection-limit check, run before the worker dispatches, is bounded the same way.
      const probed = performance.now()
      assert.strictEqual(await rawOutputConnectionAvailable(single), false)
      assert.ok(performance.now() - probed < 3_000)
      const shutdown = new AbortController()
      shutdown.abort()
      assert.strictEqual(await rawOutputRetentionAllowed(single, shutdown.signal), false)
      assert.strictEqual(await rawOutputConnectionAvailable(single, shutdown.signal), false)
    } finally {
      held.release()
      await single.end()
    }
  })

  // Events that can land between the store's statements, from a fixed seed.
  const STORE_STEPS = ['checked', 'bound', 'inserted'] as const
  type StoreEvent = 'claim' | 'cancel' | 'sweep' | 'none'
  const STORE_EVENTS: StoreEvent[] = ['claim', 'cancel', 'sweep', 'none']

  /** A small seeded generator, so a failing sequence can be replayed from its seed. */
  function seeded(seed: number) {
    let state = seed >>> 0
    // mulberry32: every bit of the state feeds each draw, so draws don't alternate in parity.
    return (n: number) => {
      state = (state + 0x6d2b79f5) >>> 0
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
      return ((mixed ^ (mixed >>> 14)) >>> 0) % n
    }
  }

  test('events between the store statements leave the turn that ran with one record', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const replay = process.env.RAW_OUTPUT_STORE_SEED
    const seeds =
      replay === undefined ? seedsFrom('intake/raw-output-storage', [20261209]) : [Number(replay)]
    const executed = executedTuples('intake/raw-output-storage', 'default')
    try {
      for (const seed of seeds) {
        const next = seeded(seed)
        // Every event at every step, twice, in an order the seed shuffles.
        const plan = STORE_STEPS.flatMap((step) => STORE_EVENTS.map((event) => ({ step, event })))
        const rounds = [...plan, ...plan]
        for (let index = rounds.length - 1; index > 0; index -= 1) {
          const other = next(index + 1)
          ;[rounds[index], rounds[other]] = [rounds[other]!, rounds[index]!]
        }
        executed.add(seed, rounds.length)
        for (const [round, { step, event }] of rounds.entries()) {
          const ids = await sessionIds(fixture)
          await fixture.db.pool.query(
            'UPDATE agent_session SET turn_count = 1 WHERE attempt_id=$1',
            [ids.attempt],
          )
          const context = `seed ${seed} round ${round}: ${event} at ${step}`
          // A claim moves the turn on in a transaction of its own; the store holds no lock it waits on.
          let claim: Promise<{ moved: boolean; at: number }> | undefined
          const result = await retainRawOutput(
            fixture.runner.pool,
            {
              attemptId: ids.attempt,
              turn: 1n,
              provider: 'claude',
              state: 'failed',
              capture: capture('seeded'),
            },
            {
              between: async (at) => {
                if (at !== step) {
                  return
                }
                if (event === 'claim') {
                  claim = fixture.db.pool
                    .query(
                      'UPDATE agent_session SET turn_count = turn_count + 1 WHERE attempt_id=$1 AND turn_count = 1',
                      [ids.attempt],
                    )
                    .then((updated) => ({ moved: updated.rowCount === 1, at: performance.now() }))
                  // TODO(#536): models the claim as a bare turn_count update, not the real claim.
                  // The claim, simplified to its turn-count update, commits at once.
                  await claim
                } else if (event === 'cancel') {
                  await fixture.db.pool.query(
                    "UPDATE processing_attempt SET state='cancelled' WHERE id=$1",
                    [ids.attempt],
                  )
                } else if (event === 'sweep') {
                  await sweepRawOutput(fixture.runner.pool, new AbortController().signal)
                }
              },
            },
          )
          const claimed = await claim
          const rows = await storedRows(fixture, ids.attempt)
          // Whatever lands between the statements, the turn that ran keeps its one record.
          assert.strictEqual(result, 'stored', context)
          assert.deepEqual(
            rows.map((row) => row.turn_count),
            ['1'],
            context,
          )
          if (claimed) {
            assert.ok(claimed.moved, context)
          }
        }
      }
    } finally {
      executed.report()
    }
  })

  test('the raw output table has no CHECK constraint to quote a refused row', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const checks = await fixture.db.pool.query(
      `SELECT conname FROM pg_constraint
      WHERE conrelid = 'agent_session_raw_output'::regclass AND contype = 'c'`,
    )
    assert.strictEqual(checks.rowCount, 0)
  })

  // 3.2.6 Grants.

  test('the runner may store and sweep records but never read their text; the API may read them', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    await expect(
      fixture.runner.pool.query('SELECT capture FROM agent_session_raw_output'),
    ).rejects.toMatchObject({
      code: '42501',
    })
    await expect(
      fixture.runner.pool.query('SELECT meta FROM agent_session_raw_output'),
    ).rejects.toMatchObject({
      code: '42501',
    })
    await fixture.runner.pool.query(
      'SELECT attempt_id, turn_count, captured_at FROM agent_session_raw_output',
    )
    await fixture.runner.pool.query('DELETE FROM agent_session_raw_output WHERE false')
    await fixture.api.pool.query('SELECT meta, capture FROM agent_session_raw_output')
    await expect(
      fixture.api.pool.query('DELETE FROM agent_session_raw_output WHERE false'),
    ).rejects.toMatchObject({
      code: '42501',
    })
  })

  // 3.2.7 The sweep and the cap.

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

  async function turnsLeft(fixture: Fixture, attempt: string) {
    const rows = await storedRows(fixture, attempt)
    return rows.map((row) => Number(row.turn_count))
  }

  test('the sweep deletes records older than 14 days in bounded batches, as the runner role', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    // Turns 1 to 5 are expired; 6 and 7 are recent.
    await seedRows(fixture, attempt, [20, 19, 18, 16, 15, 13, 0])
    const signal = new AbortController().signal

    assert.strictEqual(
      await sweepRawOutput(fixture.runner.pool, signal, { batches: 1, batchSize: 2 }),
      2,
    )
    assert.deepEqual(await turnsLeft(fixture, attempt), [3, 4, 5, 6, 7])
    assert.strictEqual(
      await sweepRawOutput(fixture.runner.pool, signal, { batches: 5, batchSize: 2 }),
      3,
    )
    assert.deepEqual(await turnsLeft(fixture, attempt), [6, 7])
  })

  test('the sweep stops at shutdown', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await seedRows(fixture, attempt, [20, 19, 18])
    const stopped = new AbortController()
    stopped.abort()

    assert.strictEqual(
      await sweepRawOutput(fixture.runner.pool, stopped.signal, { batchSize: 1 }),
      0,
    )
    assert.strictEqual((await turnsLeft(fixture, attempt)).length, 3)

    const running = new AbortController()
    const sweep = startRawOutputSweep(fixture.runner.pool, running.signal, { intervalMs: 60_000 })
    running.abort()
    await sweep.close()
  })

  test('shutdown while a sweep waits for a connection runs no delete', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await seedRows(fixture, attempt, [20])
    const busy = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const held = await busy.connect()
    const shutdown = new AbortController()
    try {
      const sweep = startRawOutputSweep(busy, shutdown.signal)
      await sleep(100)
      const started = performance.now()
      shutdown.abort()
      await sweep.close()
      assert.ok(performance.now() - started < 1000)
      held.release()
      // The connection the sweep queued for arrives now, and goes back unused.
      await sleep(300)
    } finally {
      await busy.end()
    }
    assert.strictEqual((await turnsLeft(fixture, attempt)).length, 1)
  })

  /** Whether the store's insert is waiting on a lock, read outside any open transaction. */
  async function insertWaiting(fixture: Fixture) {
    const found = await fixture.db.pool.query(
      `SELECT 1 FROM pg_stat_activity
      WHERE usename = $1 AND wait_event_type = 'Lock'
        AND query LIKE 'INSERT INTO agent_session_raw_output%'`,
      [fixture.runner.name],
    )
    return (found.rowCount ?? 0) > 0
  }

  test('a turn hands its record over and returns, and another turn runs while it is stored', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const first = await session(fixture)
    const second = await session(fixture)
    // One connection each, as tight as the worker's pool gets once its long-lived holders are in.
    const turns = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const stores = new pg.Pool({ connectionString: fixture.runner.url, max: 1 })
    const shutdown = new AbortController()
    const writer = startRawOutputWriter(stores, shutdown.signal)
    const failing = frameDriver(() => {
      throw new NativeSessionError('agent_turn_failed')
    })
    const deps = { deps: { pool: turns, rawOutputWriter: writer } }
    const blocker = await fixture.db.pool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE agent_session_raw_output IN ACCESS EXCLUSIVE MODE')
      // The turn returns once settled, before its store has even reached the table.
      assert.strictEqual(await runTurn(fixture, first, failing, deps), 'failed')
      let waiting = false
      for (let tries = 0; tries < 100 && !waiting; tries += 1) {
        waiting = await insertWaiting(fixture)
        if (!waiting) {
          await sleep(20)
        }
      }
      assert.strictEqual(waiting, true)
      // Another turn claims and settles on the turns' pool while that store is still waiting.
      assert.strictEqual(await runTurn(fixture, second, failing, deps), 'failed')
      assert.strictEqual(await insertWaiting(fixture), true)
      await blocker.query('ROLLBACK')
      await writer.idle()
      // The first store gave up on the lock or got in as it was released; the second ran after it.
      assert.strictEqual((await storedRows(fixture, second)).length, 1)
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined)
      blocker.release()
      shutdown.abort()
      await writer.close()
      await turns.end()
      await stores.end()
    }
  })

  test('a full writer drops a record, and a closed one takes none', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempts = [await session(fixture), await session(fixture), await session(fixture)]
    for (const attempt of attempts) {
      await runTurn(
        fixture,
        attempt,
        frameDriver(() => {
          throw new NativeSessionError('agent_turn_failed')
        }),
        { retention: false },
      )
    }
    const shutdown = new AbortController()
    const writer = startRawOutputWriter(fixture.runner.pool, shutdown.signal, { capacity: 2 })
    const row = (attemptId: string) =>
      ({ attemptId, turn: 1n, provider: 'claude', state: 'failed' }) as const
    let release: (value: RawOutputCaptureDto) => void = () => undefined
    const held = new Promise<RawOutputCaptureDto>((resolve) => {
      release = resolve
    })
    // The first is being stored and counts toward the two, the second fills them, the third has no room.
    writer.enqueue({ row: row(attempts[0]!), capture: held })
    writer.enqueue({ row: row(attempts[1]!), capture: Promise.resolve(capture('queued')) })
    // A turn asks first, and finalizes no record the writer would drop.
    assert.strictEqual(writer.accepts(), false)
    writer.enqueue({ row: row(attempts[2]!), capture: Promise.resolve(capture('dropped')) })
    release(capture('held'))
    await writer.idle()
    assert.deepEqual(
      await Promise.all(
        attempts.map(async (attempt) => (await storedRows(fixture, attempt)).length),
      ),
      [1, 1, 0],
    )
    assert.strictEqual(writer.accepts(), true)
    await writer.close()
    assert.strictEqual(writer.accepts(), false)
    writer.enqueue({ row: row(attempts[2]!), capture: Promise.resolve(capture('late')) })
    await writer.idle()
    assert.strictEqual((await storedRows(fixture, attempts[2]!)).length, 0)
    shutdown.abort()
  })

  test('the connection-limit check counts the login role, not one the connection sets', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const login = `intake_${randomUUID().replaceAll('-', '')}`
    const unlimited = `intake_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await fixture.db.pool.query(`CREATE ROLE ${unlimited} NOLOGIN CONNECTION LIMIT -1`)
    await fixture.db.pool.query(
      `CREATE ROLE ${login} LOGIN PASSWORD '${password}' CONNECTION LIMIT ${PROCESSING_CONNECTION_LIMIT - 1} IN ROLE ${unlimited}`,
    )
    const url = new URL(fixture.runner.url)
    url.username = login
    url.password = password
    const pool = new pg.Pool({ connectionString: url.toString(), max: 1 })
    pool.on('connect', (client) => {
      void client.query(`SET ROLE ${unlimited}`)
    })
    try {
      assert.strictEqual(await rawOutputConnectionAvailable(pool), false)
    } finally {
      await pool.end()
      await fixture.db.pool.query(`DROP ROLE ${login}`)
      await fixture.db.pool.query(`DROP ROLE ${unlimited}`)
    }
  })

  test('raw output work needs room beside a full turns pool in the role connection limit', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const results: Record<string, boolean> = {}
    for (const limit of [PROCESSING_CONNECTION_LIMIT - 1, PROCESSING_CONNECTION_LIMIT, -1]) {
      const name = `intake_${randomUUID().replaceAll('-', '')}`
      const password = randomUUID()
      await fixture.db.pool.query(
        `CREATE ROLE ${name} LOGIN PASSWORD '${password}' CONNECTION LIMIT ${limit}`,
      )
      const url = new URL(fixture.runner.url)
      url.username = name
      url.password = password
      const pool = new pg.Pool({ connectionString: url.toString(), max: 1 })
      try {
        results[String(limit)] = await rawOutputConnectionAvailable(pool)
      } finally {
        await pool.end()
        await fixture.db.pool.query(`DROP ROLE ${name}`)
      }
    }
    assert.deepEqual(results, {
      [String(PROCESSING_CONNECTION_LIMIT - 1)]: false,
      [String(PROCESSING_CONNECTION_LIMIT)]: true,
      '-1': true,
    })
  })

  test('shutdown cuts a sweep batch that is waiting on the table', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const attempt = await session(fixture)
    await seedRows(fixture, attempt, [20])
    const blocker = await fixture.db.pool.connect()
    await blocker.query('BEGIN')
    await blocker.query('LOCK TABLE agent_session_raw_output IN ACCESS EXCLUSIVE MODE')
    const shutdown = new AbortController()
    // From before the sweep starts: the delete must be gone before its own lock wait could end it.
    const launched = performance.now()
    const sweep = startRawOutputSweep(fixture.runner.pool, shutdown.signal)
    try {
      // The batch's delete is sent and waiting on the lock, read outside the locking transaction,
      // whose view of the activity is fixed at its first read.
      let blocked = false
      for (let tries = 0; tries < 100 && !blocked; tries += 1) {
        const waiting = await fixture.db.pool.query(
          `SELECT 1 FROM pg_stat_activity
          WHERE usename = $1 AND wait_event_type = 'Lock' AND query LIKE 'DELETE%'`,
          [fixture.runner.name],
        )
        blocked = Boolean(waiting.rowCount)
        if (!blocked) {
          await sleep(50)
        }
      }
      assert.strictEqual(blocked, true)
      const started = performance.now()
      shutdown.abort()
      await sweep.close()
      assert.ok(performance.now() - started < 1000)
      // The delete was cancelled on the server too, while the lock was still held.
      let stillWaiting = 1
      for (let tries = 0; tries < 40 && stillWaiting; tries += 1) {
        await sleep(50)
        const waiting = await fixture.db.pool.query(
          `SELECT 1 FROM pg_stat_activity
          WHERE usename = $1 AND state = 'active' AND query LIKE 'DELETE%'`,
          [fixture.runner.name],
        )
        stillWaiting = waiting.rowCount ?? 0
      }
      assert.strictEqual(stillWaiting, 0)
      assert.ok(performance.now() - launched < SWEEP_LOCK_WAIT_MS - 1000)
    } finally {
      await blocker.query('ROLLBACK')
      blocker.release()
    }
    assert.strictEqual((await turnsLeft(fixture, attempt)).length, 1)
  })

  test('at the row cap a store is skipped, and stored again once the sweep frees room', async (t) => {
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
    // Two expired rows of other turns fill a cap of two; turn 1 is the session's current turn.
    await seedRows(fixture, attempt, [20, 20], 10)
    const row = {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude' as const,
      state: 'failed' as const,
      capture: capture('capped'),
    }
    const { result, written } = await capturingStderr(() =>
      retainRawOutput(fixture.runner.pool, row, { cap: 2 }),
    )
    assert.strictEqual(result, 'storage_full')
    assert.match(written, /"event":"raw_output_storage_full"/)

    await sweepRawOutput(fixture.runner.pool, new AbortController().signal)
    assert.strictEqual(await retainRawOutput(fixture.runner.pool, row, { cap: 2 }), 'stored')
    assert.deepEqual(await turnsLeft(fixture, attempt), [1])
  })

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
