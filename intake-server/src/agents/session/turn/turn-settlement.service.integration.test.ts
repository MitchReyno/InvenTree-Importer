import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { testCleanup } from '@invimport/test-kit'
import type { SessionFailureDto, SessionStateDto } from '@invimport/contracts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { RawOutputRecorder } from '#/agents/raw-output/raw-output.ts'
import type { RawOutputWriter } from '#/agents/raw-output/storage.service.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import {
  interruptSession,
  runSessionTurn,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { transaction } from '#/db/database.ts'

useSystemClock()

describe('turn-settlement', () => {
  /**
   * What each way a turn can end leaves behind: its stored failure, the session, its slot and
   * capability, what is published, and whether its raw output may be stored.
   */

  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** How many startup timeouts in a row go back to the queue. */
  const STARTUP_RETRIES = 2

  const admissionTimeout = () =>
    new NativeSessionError('agent_turn_failed', {
      cause: new NativeSessionError('agent_admission_timeout'),
    })

  async function world(t: TestContext) {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'turn-settlement-'))
    testCleanup(t).after(async () => {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    })
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    return { fixture, root, capture, session }
  }

  type World = Awaited<ReturnType<typeof world>>

  const cancel = (fixture: Fixture, attempt: string) =>
    fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [attempt])

  async function events(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ kind: string }>(
      'SELECT kind FROM ui_event ORDER BY sequence',
    )
    return rows.rows.map((row) => row.kind)
  }

  async function failures(fixture: Fixture, attempt: string) {
    const rows = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1 ORDER BY turn_count',
      [attempt],
    )
    return rows.rows.map((row) => row.diagnostic)
  }

  async function left(fixture: Fixture, attempt: string) {
    const rows = await fixture.db.pool.query<{
      state: SessionStateDto
      turns: string
      capability: boolean
      slots: number
    }>(
      `SELECT session_state AS state, turn_count::text AS turns,
              capability_sha256 IS NOT NULL AS capability,
              (SELECT count(*)::int FROM agent_slot WHERE attempt_id=$1) AS slots
         FROM agent_session WHERE attempt_id=$1`,
      [attempt],
    )
    const codes = (await failures(fixture, attempt)).map((failure) => failure.code)
    return { ...rows.rows[0], failures: codes }
  }

  /**
   * Runs one turn whose driver prints a frame, runs `during`, then throws `error`. Every driver
   * has a record, so whether it is stored is settlement's decision alone.
   */
  async function endTurn(
    { fixture, root, session }: World,
    error: Error,
    during: () => unknown = () => undefined,
    more: Partial<SessionRunnerDeps> = {},
  ) {
    const stored: SessionStateDto[] = []
    const observed: SessionStateDto[] = []
    let before = 0
    const rawOutputWriter: RawOutputWriter = {
      accepts: () => true,
      running: () => true,
      enqueue: ({ row }) => stored.push(row.state),
      idle: async () => undefined,
      close: async () => undefined,
    }
    const result = await runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'synthetic-session/1': async (_turn, context) => {
            const recorder = new RawOutputRecorder({
              provider: 'claude',
              route: { kind: 'text' },
              secrets: [],
            })
            recorder.providerStarted()
            context.rawOutput?.collect(recorder)
            await during()
            before = (await events(fixture)).length
            throw error
          },
        },
        onRawOutput: (_capture, turn) => observed.push(turn.next),
        rawOutputWriter,
        ...more,
      },
      session.attempt,
      new AbortController().signal,
    ).catch((thrown: unknown) => thrown)
    const published = (await events(fixture)).slice(before)
    return { result, stored, observed, published }
  }

  test('an unstarted turn goes back to the queue uncounted, with nothing kept', async (t) => {
    const run = await world(t)
    const ended = await endTurn(run, new SessionCapacityUnavailable())
    assert.deepEqual(ended, {
      result: 'queued',
      stored: [],
      observed: ['queued'],
      published: ['processing_changed'],
    })
    assert.deepEqual(await left(run.fixture, run.session.attempt), {
      state: 'queued',
      turns: '0',
      capability: false,
      slots: 0,
      failures: [],
    })
  })

  test('a startup timeout goes back to the queue counted, and only its output may be stored', async (t) => {
    const run = await world(t)
    const ended = await endTurn(run, admissionTimeout())
    assert.deepEqual(ended, {
      result: 'queued',
      stored: ['queued'],
      observed: ['queued'],
      published: ['processing_changed'],
    })
    assert.deepEqual(await left(run.fixture, run.session.attempt), {
      state: 'queued',
      turns: '1',
      capability: false,
      slots: 0,
      failures: [],
    })
  })

  test('a startup timeout with no retries left keeps the timeout and its output', async (t) => {
    const run = await world(t)
    await run.fixture.db.pool.query(
      'UPDATE agent_session SET startup_timeouts=$2 WHERE attempt_id=$1',
      [run.session.attempt, STARTUP_RETRIES],
    )
    const ended = await endTurn(run, admissionTimeout())
    assert.deepEqual(ended, {
      result: 'failed',
      stored: ['failed'],
      observed: ['failed'],
      published: ['processing_changed'],
    })
    assert.deepEqual(await left(run.fixture, run.session.attempt), {
      state: 'failed',
      turns: '1',
      capability: false,
      slots: 0,
      failures: ['agent_admission_timeout'],
    })
  })

  test('a failed turn keeps its failure and its output', async (t) => {
    const run = await world(t)
    const ended = await endTurn(run, new NativeSessionError('agent_tool_refused'))
    assert.deepEqual(ended, {
      result: 'failed',
      stored: ['failed'],
      observed: ['failed'],
      published: ['processing_changed'],
    })
    assert.deepEqual(await left(run.fixture, run.session.attempt), {
      state: 'failed',
      turns: '1',
      capability: false,
      slots: 0,
      failures: ['agent_tool_refused'],
    })
  })

  for (const { name, error } of [
    { name: 'a startup timeout', error: admissionTimeout },
    { name: 'an unstarted turn', error: () => new SessionCapacityUnavailable() },
  ]) {
    test(`${name} cancelled meanwhile settles as cancelled, with its output and no failure`, async (t) => {
      const run = await world(t)
      const ended = await endTurn(run, error(), () => cancel(run.fixture, run.session.attempt))
      assert.deepEqual(ended, {
        result: 'cancelled',
        stored: ['cancelled'],
        observed: ['cancelled'],
        published: ['processing_changed'],
      })
      assert.deepEqual(await left(run.fixture, run.session.attempt), {
        state: 'cancelled',
        turns: '1',
        capability: false,
        slots: 0,
        failures: [],
      })
    })
  }

  for (const diagnostic of ['kept', 'refused'] as const) {
    test(`an unconfirmed reap keeps its slot and no output, with its diagnostic ${diagnostic}`, async (t) => {
      const run = await world(t)
      if (diagnostic === 'refused') {
        await run.fixture.db.pool.query(
          'ALTER TABLE agent_session_failure ADD CONSTRAINT reject_diagnostic CHECK(false)',
        )
      }
      const { result, ...ended } = await endTurn(run, new ResearchReapPendingError())
      assert.ok(result instanceof ResearchReapPendingError)
      const kept = diagnostic === 'kept'
      assert.deepEqual(ended, {
        stored: [],
        observed: [],
        // An open panel is told only of a diagnostic it can read.
        published: kept ? ['session_changed'] : [],
      })
      assert.deepEqual(await left(run.fixture, run.session.attempt), {
        state: 'running',
        turns: '1',
        capability: true,
        slots: 1,
        failures: kept ? ['agent_reap_pending'] : [],
      })
      const stages = (await failures(run.fixture, run.session.attempt)).map(({ stage }) => stage)
      assert.deepEqual(stages, kept ? ['reap'] : [])
    })
  }

  test('an interrupted session keeps the interruption and leaves the slot to its caller', async (t) => {
    const { fixture, capture, session } = await world(t)
    await fixture.db.pool.query(
      `UPDATE agent_session SET session_state='running', turn_count=1,
              capability_sha256=decode(repeat('ab',32),'hex') WHERE attempt_id=$1`,
      [session.attempt],
    )
    await fixture.db.pool.query(
      `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child)
       VALUES($1,0,$2,now(),1,'none')`,
      [fixture.identity.actor, session.attempt],
    )
    const before = (await events(fixture)).length
    const interrupted = await transaction(fixture.runner.pool, (client) =>
      interruptSession(client, {
        attemptId: session.attempt,
        jobId: session.job,
        batchId: capture.batch.id,
        turnCount: 1n,
      }),
    )
    assert.strictEqual(interrupted, true)
    assert.deepEqual(await left(fixture, session.attempt), {
      state: 'interrupted',
      turns: '1',
      capability: false,
      slots: 1,
      failures: ['agent_worker_interrupted'],
    })
    assert.deepEqual((await events(fixture)).slice(before), ['processing_changed'])
  })

  /** What a replacement worker commits while the old one's turn is still ending. */
  const TAKEN_OVER = [
    {
      name: 'the next turn was claimed',
      // As a claim records its turn: on the session, and on the slot it holds.
      commit: ({ fixture, session }: World) =>
        transaction(fixture.db.pool, async (client) => {
          await client.query('UPDATE agent_session SET turn_count=2 WHERE attempt_id=$1', [
            session.attempt,
          ])
          await client.query('UPDATE agent_slot SET turn=2 WHERE attempt_id=$1', [session.attempt])
        }),
      left: { state: 'running', turns: '2', capability: true, slots: 1, failures: [] },
    },
    {
      name: 'its session was interrupted and its slot released',
      // As a held slot's release does (`held-capacity.service.ts`).
      commit: ({ fixture, session, capture }: World) =>
        transaction(fixture.db.pool, async (client) => {
          await interruptSession(client, {
            attemptId: session.attempt,
            jobId: session.job,
            batchId: capture.batch.id,
            turnCount: 1n,
          })
          await client.query('DELETE FROM agent_slot WHERE attempt_id=$1', [session.attempt])
        }),
      left: {
        state: 'interrupted',
        turns: '1',
        capability: false,
        slots: 0,
        failures: ['agent_worker_interrupted'],
      },
    },
  ] as const
  for (const taken of TAKEN_OVER) {
    test(`a stale settlement changes and keeps nothing once ${taken.name}`, async (t) => {
      const run = await world(t)
      const ended = await endTurn(run, new NativeSessionError('agent_tool_refused'), () =>
        taken.commit(run),
      )
      // The observer is told the session's own state, not the one this turn ended in.
      assert.deepEqual(ended, {
        result: taken.left.state,
        stored: [],
        observed: [taken.left.state],
        published: [],
      })
      assert.deepEqual(await left(run.fixture, run.session.attempt), {
        ...taken.left,
        failures: [...taken.left.failures],
      })
    })
  }

  test('a settlement replayed after a fence refusal stores one failure, built before the first try', async (t) => {
    const logs = captureLogs(t, { keep: ({ event }) => event === 'settlement_fence_refused' })
    const run = await world(t)
    const { fixture } = run
    const old = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
    let replacement: typeof old | undefined
    let refusedAt = 0
    const ending = endTurn(
      run,
      new NativeSessionError('agent_tool_refused'),
      async () => {
        old.owner.on('error', () => undefined)
        await fixture.db.pool.query('SELECT pg_terminate_backend($1, 5000)', [old.fence.backendPid])
        old.owner.release(true)
        replacement = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      },
      { fence: old.fence },
    )
    const until = Date.now() + 10_000
    while (!logs.records.length && Date.now() < until) {
      await delay(10)
    }
    refusedAt = Date.now()
    replacement!.owner.release(true)
    const ended = await ending

    assert.strictEqual(logs.records.length, 1, 'the first settlement was refused')
    assert.strictEqual(ended.result, 'failed')
    assert.deepEqual(ended.stored, ['failed'])
    const [failure, ...others] = await failures(fixture, run.session.attempt)
    assert.deepEqual(others, [])
    expect(Date.parse(failure.timestamp)).toBeLessThanOrEqual(refusedAt)
  })
})
