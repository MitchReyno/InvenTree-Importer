import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Pool } from 'pg'
import { RAW_OUTPUT_STDOUT_MAX_BYTES } from '@invimport/contracts'
import type { RawOutputMetaDto, RawOutputTurnDto, RawOutputTurnListDto } from '@invimport/contracts'
import { processingFixture, type ProcessingFixtureOptions } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { runSessionTurn, type SessionRunnerDeps } from '#/agents/session/session-runner.service.ts'
import { NativeSessionError } from './failures/failure-model.ts'
import { readRawOutputList, readRawOutputTurn } from '#/agents/raw-output-reads.service.ts'
import { RawOutputRecorder } from '#/agents/raw-output.ts'
import { retainRawOutput } from '#/agents/raw-output-storage.service.ts'
import { retainedSince } from '#/agents/raw-output.repository.ts'

useSystemClock()

describe('raw-output-reads', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function fixtureFor(t: TestContext, options?: ProcessingFixtureOptions) {
    const fixture = await processingFixture(options)
    testCleanup(t).after(() => fixture.dispose())
    return fixture
  }

  const META: RawOutputMetaDto = {
    stdout: {
      bytes_read: 9,
      bytes_kept: 9,
      bytes_omitted: 0,
      bytes_refused: 0,
      lines_read: 1,
      lines_omitted: 0,
    },
    stderr: { bytes_read: 4, bytes_kept: 4, bytes_omitted: 0, bytes_refused: 0 },
    redactions: 1,
    incomplete: false,
  }

  async function attemptWithTurns(fixture: Fixture, turns: number) {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=$2 WHERE attempt_id=$1', [
      session.attempt,
      turns,
    ])
    return session.attempt
  }

  /** Writes a row as the runner would, `daysAgo` days back; `capture` may be malformed on purpose. */
  async function store(
    fixture: Fixture,
    attempt: string,
    turn: number,
    options: {
      daysAgo?: number
      minutesAgo?: number
      capture?: string
      meta?: string
      capturedAt?: string
      provider?: string
      state?: string
    } = {},
  ) {
    await fixture.db.pool.query(
      `
    INSERT INTO agent_session_raw_output
      (attempt_id, turn_count, provider, settled_state, meta, capture, captured_at)
    VALUES ($1, $2, $7, $8, $3, $4,
      COALESCE($6::timestamptz, now() - make_interval(hours => $5::int * 24, mins => $9)))`,
      [
        attempt,
        turn,
        options.meta ?? JSON.stringify(META),
        options.capture ?? JSON.stringify({ stdout: `stdout ${turn}`, stderr: `err ${turn}` }),
        options.daysAgo ?? 0,
        options.capturedAt ?? null,
        options.provider ?? 'claude',
        options.state ?? 'failed',
        options.minutesAgo ?? 0,
      ],
    )
  }

  async function list(fixture: Fixture, attempt: string) {
    const read = await fixture.http(`/agent-sessions/${attempt}/raw-output`)
    assert.strictEqual(read.status, 200)
    return read.value as RawOutputTurnListDto
  }

  async function turn(fixture: Fixture, attempt: string, number: string) {
    const read = await fixture.http(`/agent-sessions/${attempt}/raw-output/${number}`)
    assert.strictEqual(read.status, 200)
    return read.value as RawOutputTurnDto
  }

  test('the list gives known turns newest first, with metadata and no text', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 3)
    await store(fixture, attempt, 1)
    await store(fixture, attempt, 3)

    const read = await list(fixture, attempt)

    assert.strictEqual(read.turn_count, '3')
    assert.strictEqual(read.failure_turn, undefined)
    assert.deepEqual(
      read.turns.map((item) => [item.turn, item.available]),
      [
        ['3', true],
        ['2', false],
        ['1', true],
      ],
    )
    const newest = read.turns[0]
    assert.ok(newest.available)
    assert.deepEqual(newest.meta, META)
    assert.strictEqual(newest.provider, 'claude')
    assert.strictEqual(newest.settled_state, 'failed')
    assert.ok(!Number.isNaN(Date.parse(newest.captured_at)))
    assert.strictEqual(JSON.stringify(read).includes('stdout 3'), false)
  })

  test("the list never selects a row's text, so a malformed capture still lists", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)
    await store(fixture, attempt, 1, { capture: 'not json' })
    const statements: string[] = []
    const spied = spyOnQueries(fixture.api.pool, statements)

    const read = await readRawOutputList(spied, fixture.config, attempt)

    assert.deepEqual(
      read.turns.map((item) => item.available),
      [true],
    )
    assert.ok(statements.length > 0)
    for (const statement of statements) {
      assert.notMatch(statement, /\bcapture\b/i)
    }
    assert.deepEqual(await turn(fixture, attempt, '1'), { turn: '1', available: false })
  })

  test("a turn read gives the turn's text and metadata", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 2)
    await store(fixture, attempt, 2)

    const read = await turn(fixture, attempt, '2')

    assert.ok(read.available)
    assert.strictEqual(read.stdout, 'stdout 2')
    assert.strictEqual(read.stderr, 'err 2')
    assert.deepEqual(read.meta, META)
    assert.deepEqual(await turn(fixture, attempt, '1'), { turn: '1', available: false })
  })

  test('a record older than 14 days reads as unavailable before the sweep removes it', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 2)
    await store(fixture, attempt, 1, { daysAgo: 15 })
    await store(fixture, attempt, 2, { daysAgo: 13 })

    const read = await list(fixture, attempt)

    assert.deepEqual(
      read.turns.map((item) => [item.turn, item.available]),
      [
        ['2', true],
        ['1', false],
      ],
    )
    assert.deepEqual(await turn(fixture, attempt, '1'), { turn: '1', available: false })
  })

  test('an attempt from before raw output was kept reads as unavailable, not as an error', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 2)

    const read = await list(fixture, attempt)

    assert.deepEqual(read.turns, [
      { turn: '2', available: false },
      { turn: '1', available: false },
    ])
    assert.deepEqual(await turn(fixture, attempt, '2'), { turn: '2', available: false })
  })

  test('an attempt with no turns lists none', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 0)

    assert.deepEqual(await list(fixture, attempt), { turn_count: '0', turns: [] })
  })

  test('the list holds the newest 50 turns, and an older turn is still readable', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 51)
    await store(fixture, attempt, 1)

    const read = await list(fixture, attempt)

    assert.strictEqual(read.turn_count, '51')
    assert.strictEqual(read.turns.length, 50)
    assert.strictEqual(read.turns[0].turn, '51')
    assert.strictEqual(read.turns.at(-1)?.turn, '2')
    const oldest = await turn(fixture, attempt, '1')
    assert.ok(oldest.available)
  })

  test('turn 0, a turn past the attempt and reads outside scope are not found', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 2)
    await store(fixture, attempt, 2)

    for (const path of [`${attempt}/raw-output/0`, `${attempt}/raw-output/3`]) {
      assert.strictEqual((await fixture.http(`/agent-sessions/${path}`)).status, 404, path)
    }
    const unknown = randomUUID()
    assert.strictEqual((await fixture.http(`/agent-sessions/${unknown}/raw-output`)).status, 404)
    assert.strictEqual((await fixture.http(`/agent-sessions/${unknown}/raw-output/1`)).status, 404)
    for (const field of ['actorId', 'targetId', 'targetContextId'] as const) {
      const other = { ...fixture.config, [field]: randomUUID() }
      await expect(readRawOutputList(fixture.api.pool, other, attempt)).rejects.toThrow(
        /raw_output_not_found/,
      )
      await expect(readRawOutputTurn(fixture.api.pool, other, attempt, 2n)).rejects.toThrow(
        /raw_output_not_found/,
      )
    }
  })

  test('malformed arguments are refused before any read', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)

    for (const path of [
      'not-an-id/raw-output',
      'not-an-id/raw-output/1',
      `${attempt}/raw-output/01`,
      `${attempt}/raw-output/-1`,
      `${attempt}/raw-output/one`,
      `${attempt}/raw-output/99999999999999999999`,
    ]) {
      assert.strictEqual((await fixture.http(`/agent-sessions/${path}`)).status, 400, path)
    }
  })

  test('the failure turn comes only from a diagnostic for the current turn', async (t) => {
    const fixture = await fixtureFor(t, { profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'raw-output-reads-'))
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'synthetic-session/1': async () => {
            throw new NativeSessionError('agent_tool_refused')
          },
        },
      } as unknown as SessionRunnerDeps
      assert.strictEqual(
        await runSessionTurn(deps, session.attempt, new AbortController().signal),
        'failed',
      )

      // The failed turn is current, and has no record.
      const failed = await list(fixture, session.attempt)
      assert.strictEqual(failed.failure_turn, '1')
      assert.deepEqual(failed.turns, [{ turn: '1', available: false }])

      await fixture.db.pool.query(
        'UPDATE agent_session SET turn_count=turn_count+1 WHERE attempt_id=$1',
        [session.attempt],
      )
      const later = await list(fixture, session.attempt)
      assert.strictEqual(
        later.failure_turn,
        undefined,
        "An earlier turn's failure is not the default",
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  /** A pool whose clients record each statement's SQL, for checking which columns a read selects. */
  function spyOnQueries(pool: Pool, statements: string[]): Pool {
    return new Proxy(pool, {
      get(target, property, receiver) {
        if (property !== 'connect') {
          const value = Reflect.get(target, property, receiver) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        }
        return async () => {
          const client = await target.connect()
          return new Proxy(client, {
            get(inner, name, innerReceiver) {
              const value = Reflect.get(inner, name, innerReceiver) as unknown
              if (name !== 'query' || typeof value !== 'function') {
                return typeof value === 'function' ? value.bind(inner) : value
              }
              return (sql: unknown, ...rest: unknown[]) => {
                statements.push(typeof sql === 'string' ? sql : JSON.stringify(sql))
                return (value as (...args: unknown[]) => unknown).call(inner, sql, ...rest)
              }
            },
          })
        }
      },
    })
  }

  test("a stored record reads back with the provider's message kept and a known value replaced", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)
    // Shares no 10-character piece with the message, which the leak check would withhold whole.
    const secret = 'inert-secret-4b9d02e7f1a3c5'
    const recorder = new RawOutputRecorder({
      provider: 'claude',
      route: { kind: 'text' },
      secrets: [{ value: secret, label: 'CANARY_SECRET' }],
    })
    recorder.providerStarted()
    // The assistant error frame a rate-limited Claude turn prints before its failing result.
    const frame = {
      type: 'assistant',
      error: 'rate_limit',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `quota canary-7f3a exceeded for token ${secret}` }],
      },
    }
    const line = Buffer.from(JSON.stringify(frame))
    recorder.stdoutChunk(line.length + 1)
    recorder.stdoutLine(line, frame)
    const capture = await recorder.finalize(new AbortController().signal, performance.now() + 5_000)
    assert.ok(capture)
    const stored = await retainRawOutput(fixture.runner.pool, {
      attemptId: attempt,
      turn: 1n,
      provider: 'claude',
      state: 'failed',
      capture,
    })
    assert.strictEqual(stored, 'stored')

    const read = await turn(fixture, attempt, '1')

    assert.ok(read.available)
    assert.match(read.stdout, /quota canary-7f3a exceeded for token \[redacted: CANARY_SECRET\]/)
    assert.strictEqual(JSON.stringify(read).includes(secret), false)
    assert.strictEqual(read.meta.redactions, 1)
  })

  test('rows the writer would never store read as unavailable, never as an error', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 8)
    // PostgreSQL takes `infinity`, which passes the cutoff and isn't a date.
    await store(fixture, attempt, 1, { capturedAt: 'infinity' })
    const withheld = { ...META, withheld: 'credentials_unestablished' }
    await store(fixture, attempt, 2, { meta: JSON.stringify(withheld) })
    // Within the schema's UTF-16 length, over the writer's stored-byte limit.
    const wide = '€'.repeat(Math.floor(RAW_OUTPUT_STDOUT_MAX_BYTES / 3) + 1)
    await store(fixture, attempt, 3, { capture: JSON.stringify({ stdout: wide, stderr: '' }) })
    // Valid once parsed, but larger than the writer ever stores: JSON whitespace pads each.
    await store(fixture, attempt, 4, { meta: JSON.stringify(META) + ' '.repeat(5 * 1024) })
    const valid = JSON.stringify({ stdout: 'printed', stderr: '' })
    await store(fixture, attempt, 5, { capture: valid + ' '.repeat(2100 * 1024) })
    await store(fixture, attempt, 6, {
      capture: JSON.stringify({ stdout: 'printed', stderr: '', capture: 'unexpected' }),
    })
    // A provider column no writer would fill, and a state the writer never stores.
    await store(fixture, attempt, 7, { provider: 'claude'.repeat(1000) })
    await store(fixture, attempt, 8, { state: 'running' })

    const read = await list(fixture, attempt)

    assert.deepEqual(
      read.turns.map((item) => [item.turn, item.available]),
      [
        ['8', false],
        ['7', false],
        ['6', true],
        ['5', true],
        ['4', false],
        ['3', true],
        ['2', true],
        ['1', false],
      ],
    )
    for (const number of ['1', '2', '3', '4', '5', '6', '7', '8']) {
      assert.deepEqual(await turn(fixture, attempt, number), { turn: number, available: false })
    }
  })

  test('a row an older writer stored, heavy in newlines and control characters, reads whole', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)
    // Within the older writer's limits: 240 KiB of stdout and 16 KiB of stderr as UTF-8, and
    // under its 768 KiB serialized, though escaping makes them 640 KiB and 96 KiB stored.
    const stdout = '\n'.repeat(200 * 1024) + '\u0001'.repeat(40 * 1024)
    const stderr = '\u0001'.repeat(16 * 1024)
    const capture = JSON.stringify({ stdout, stderr })
    assert.ok(Buffer.byteLength(capture) <= 768 * 1024)
    await store(fixture, attempt, 1, { capture })

    const read = await turn(fixture, attempt, '1')

    assert.ok(read.available)
    assert.strictEqual(read.stdout, stdout)
    assert.strictEqual(read.stderr, stderr)
  })

  test("an older guest's full 64 KiB of NUL stderr reads whole", async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)
    // The older stderr limit exactly, as UTF-8; escaped, it is the 384 KiB stored limit exactly.
    const stderr = '\u0000'.repeat(64 * 1024)
    await store(fixture, attempt, 1, { capture: JSON.stringify({ stdout: 'printed', stderr }) })

    const read = await turn(fixture, attempt, '1')

    assert.ok(read.available)
    assert.strictEqual(read.stderr, stderr)
  })

  test('the cutoff is 14 days of elapsed time', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 2)
    await store(fixture, attempt, 1, { daysAgo: 14, minutesAgo: 1 })
    await store(fixture, attempt, 2, { daysAgo: 14, minutesAgo: -1 })

    const read = await list(fixture, attempt)

    assert.deepEqual(
      read.turns.map((item) => [item.turn, item.available]),
      [
        ['2', true],
        ['1', false],
      ],
    )
  })

  test('a record dated in the future reads as unavailable', async (t) => {
    const fixture = await fixtureFor(t)
    const attempt = await attemptWithTurns(fixture, 1)
    await store(fixture, attempt, 1, { daysAgo: -1 })

    assert.deepEqual((await list(fixture, attempt)).turns, [{ turn: '1', available: false }])
    assert.deepEqual(await turn(fixture, attempt, '1'), { turn: '1', available: false })
  })

  test('the cutoff counts elapsed hours across a clock change', async (t) => {
    const fixture = await fixtureFor(t)
    const client = await fixture.db.pool.connect()
    try {
      // New York left daylight saving on 1 November 2026, inside the 14 days before this clock.
      await client.query("SET TIME ZONE 'America/New_York'")
      const clock = '2026-11-10T12:00:00-05:00'

      const result = await client.query<{ cutoff: Date; calendar: Date }>(
        `SELECT ${retainedSince('$1::timestamptz', '$2')} AS cutoff,
         $1::timestamptz - make_interval(days => 14) AS calendar`,
        [clock, 336],
      )

      const elapsed = new Date(Date.parse(clock) - 336 * 60 * 60 * 1000)
      assert.strictEqual(result.rows[0].cutoff.toISOString(), elapsed.toISOString())
      // Calendar days would keep a record an hour longer here.
      assert.notStrictEqual(result.rows[0].calendar.toISOString(), elapsed.toISOString())
    } finally {
      // Released before the fixture's own cleanup, which waits for its clients.
      client.release()
    }
  })
})
