import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  type AgentSessionListDto,
  type HeaderWorkDto,
  type ProcessingSnapshotDto,
  continuationAdvice,
  CRASHED_TURN_LIMIT,
  READ_LEVEL_HEADER,
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
} from '@invimport/contracts'
import type { Pool, PoolClient } from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { clientLevel } from '#test/support/client-level.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.ts'
import { countStageWork } from '#/processing/steps.ts'
import { testLatches } from '#test/support/latches.ts'
import { beforeCrashIssues } from '#test/support/read-level-schemas.ts'
import { checkSessionFixture } from '#test/support/session-fixture-check.ts'
import * as main from '#test/fixtures/main-level-2-classifier.ts'
import * as levelOneHeader from '#test/fixtures/main-level-1-header.ts'
import { createServer } from '#/api/server.ts'
import { devConfig } from '#/config.ts'
import { registerHeader } from '#/header/routes.ts'
import { photoWithNote, type Fixture } from '#test/support/lot-pipeline.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { landingAfterQuery, PLAN_READ } from '#test/support/landing.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.ts'
import { lockAgentSupervisor } from '#/agents/worker.ts'
import { deliverInstructions } from '#/agents/instructions.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import {
  MAX_STARTUP_RETRIES,
  queueSessionResume,
  WAKE_LOCK_TIMEOUT_MS,
  type SessionDriver,
} from '#/agents/session/session-runner.ts'
import { transaction } from '#/db/database.ts'
import { grantProcessing } from '#/processing/grants.ts'
import { crashStreakWritable } from '#/agents/session/crash-limit.ts'
import {
  generator,
  jobRevision,
  readContinuation,
  recordingScheduler,
  REPLACEABLE,
  replace,
  type Runner,
  scriptedRunner,
  send,
  sendItem,
  sessionState,
} from '#test/support/continuation.ts'
import { describe } from 'node:test'

describe('session-crash-wakes', () => {
  /** The sweep's page of waiting lineages (`wakePendingSessions`). */
  const WAITING_PAGE = 20

  const ITEM_ID = /Inbox item ([0-9a-f-]{36})/
  /** Every inbox item a text names. */
  const ITEMS = /Inbox item ([0-9a-f-]{36})/g

  /**
   * A turn whose CLI takes the pending items, reports their delivery and then stops, which a host
   * runner settles `interrupted` with the items still unread. Each turn's item IDs go to `offered`.
   */
  function crashesAfterReading(offered: string[][] = []): SessionDriver {
    return async (turn) => {
      const ids: string[] = []
      for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
        ids.push(ITEM_ID.exec(item.text)?.[1] ?? item.text)
        turn.onDelivered(item.seq)
      }
      offered.push(ids)
      throw new NativeSessionError('agent_process_failed')
    }
  }

  const crashes = crashesAfterReading()

  /** A turn whose provider CLI doesn't accept its setup in time; the runner puts it back in the queue. */
  const timesOut: SessionDriver = async () => {
    throw new NativeSessionError('agent_admission_timeout')
  }

  /**
   * A storage fault on the failure diagnostic, for the attempts listed: the insert raises, which
   * `retainSessionFailure` survives, so the turn settles with no failure row.
   */
  async function diagnosticFaults(fixture: Fixture) {
    await fixture.db.pool.query(`
    CREATE TABLE IF NOT EXISTS test_refused_failure(attempt_id uuid PRIMARY KEY);
    CREATE OR REPLACE FUNCTION test_refuse_failure() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_refused_failure r WHERE r.attempt_id = NEW.attempt_id) THEN
        RAISE EXCEPTION 'diagnostic refused';
      END IF;
      RETURN NEW;
    END $$;
    DROP TRIGGER IF EXISTS test_refuse_failure ON agent_session_failure;
    CREATE TRIGGER test_refuse_failure BEFORE INSERT ON agent_session_failure
      FOR EACH ROW EXECUTE FUNCTION test_refuse_failure();`)
    return async (attemptId: string, refused: boolean) => {
      await fixture.db.pool.query(
        refused
          ? 'INSERT INTO test_refused_failure VALUES($1) ON CONFLICT DO NOTHING'
          : 'DELETE FROM test_refused_failure WHERE attempt_id=$1',
        [attemptId],
      )
    }
  }

  async function failureRows(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query(
      'SELECT 1 FROM agent_session_failure WHERE attempt_id=$1',
      [attemptId],
    )
    return rows.rowCount
  }

  async function crashStreak(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ crash_streak: number; turn_count: string }>(
      'SELECT crash_streak, turn_count::text FROM agent_session WHERE attempt_id=$1',
      [attemptId],
    )
    return { streak: rows.rows[0].crash_streak, turns: Number(rows.rows[0].turn_count) }
  }

  /** A dev server's configuration, for the routes a test serves on its own. */
  const routeConfig = devConfig({
    INTAKE_ORIGIN: 'http://127.0.0.1:4333',
    INTAKE_CREDENTIAL_REF: 'crash-wakes',
    INTAKE_DEV_API_KEY: 'synthetic-only',
  })

  /** Every object in a read that has both a state and a session state: jobs, rows, attempts. */
  function sessionStates(value: unknown): { state: string; session_state: string }[] {
    if (Array.isArray(value)) {
      return value.flatMap(sessionStates)
    }
    if (value === null || typeof value !== 'object') {
      return []
    }
    const own = value as { state?: unknown; session_state?: unknown }
    const here =
      typeof own.state === 'string' && typeof own.session_state === 'string'
        ? [{ state: own.state, session_state: own.session_state }]
        : []
    return [...here, ...Object.values(value).flatMap(sessionStates)]
  }

  /** One sweep, then a claim with `driver` if the sweep woke the attempt; 'not woken' otherwise. */
  async function wakeAndClaim(
    fixture: Fixture,
    runner: Runner,
    attemptId: string,
    driver: SessionDriver,
  ) {
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    return enqueued.includes(attemptId) ? await runner.claim(attemptId, driver) : 'not woken'
  }

  /** A turn that reads everything delivered and finishes. */
  const finishes: SessionDriver = async (session) => {
    for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
      session.onDelivered(item.seq)
    }
  }

  test('the sweep stops waking a session whose turns keep crashing on the same message', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      const sent = await sendItem(fixture, batchId, session.job, session.attempt, 'Check again')
      assert.equal(sent.answer, 'accepted')
      const offered: string[][] = []
      const rounds: string[] = []
      for (let round = 0; round < CRASHED_TURN_LIMIT + 2; round += 1) {
        rounds.push(
          await wakeAndClaim(fixture, runner, session.attempt, crashesAfterReading(offered)),
        )
      }
      assert.deepEqual(rounds, [
        ...Array.from({ length: CRASHED_TURN_LIMIT }, () => 'interrupted'),
        'not woken',
        'not woken',
      ])
      // Each crashed turn took the same message and left it unread.
      assert.deepEqual(
        offered,
        Array.from({ length: CRASHED_TURN_LIMIT }, () => [sent.itemId]),
      )
      const failures = await fixture.db.pool.query(
        'SELECT turn_count FROM agent_session_failure WHERE attempt_id=$1',
        [session.attempt],
      )
      assert.equal(failures.rowCount, CRASHED_TURN_LIMIT)
      assert.deepEqual(
        await readContinuation(fixture, batchId, session.job, session.attempt, 'crash-looped'),
        { action: 'fresh', needs: [], stopped: 'crashed' },
      )
      // Tabs below read level 3 don't list `crashed`: a level-2 tab (as shipped on main) gets
      // `failed` and nothing else differs; a level-1 tab gets `failed` too. Both schemas take them.
      const reads = [
        ['AgentSessionList', `/agent-sessions?batch_id=${batchId}`],
        ['ProcessingSnapshot', `/batches/${batchId}/processing`],
        [
          'SessionHistory',
          `/batches/${batchId}/processing/${session.job}/history?attempt_id=${session.attempt}`,
        ],
      ] as const
      for (const [name, path] of reads) {
        const current = JSON.stringify((await fixture.http(path)).value)
        assert.ok(current.includes('"stopped":"crashed"'), `${path} names the crash limit`)
        // A build from before read levels gets no continuation, and the crash-limited session as
        // failed and can't-resume; otherwise today's read.
        const levelZero = await fixture.http(path, undefined, undefined, {
          [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
        })
        assert.equal(levelZero.status, 200, path)
        const zero = JSON.stringify(levelZero.value)
        assert.ok(!zero.includes('"continuation"'), `${path} at level 0`)
        for (const shown of sessionStates(levelZero.value)) {
          assert.deepEqual(shown, { state: 'failed', session_state: 'resume_unavailable' }, path)
        }
        assert.ok(sessionStates(levelZero.value).length > 0, path)
        for (const level of ['1', '2']) {
          const older = await fixture.http(path, undefined, undefined, {
            ...clientLevel,
            [READ_LEVEL_HEADER]: level,
          })
          assert.equal(older.status, 200, path)
          assert.deepEqual(beforeCrashIssues(name, older.value), [], `${path} at level ${level}`)
          const text = JSON.stringify(older.value)
          assert.ok(!text.includes('"crashed"'), `${path} at level ${level}`)
          assert.ok(text.includes('"stopped":"failed"'), `${path} at level ${level}`)
          if (level === '2') {
            // Only the crash vocabulary differs: `failed`, and the session read as can't-resume.
            assert.equal(
              text,
              current
                .replaceAll('"stopped":"crashed"', '"stopped":"failed"')
                .replaceAll('"session_state":"interrupted"', '"session_state":"resume_unavailable"')
                .replaceAll('"state":"interrupted"', '"state":"failed"'),
              path,
            )
          }
          // What an open tab of that build shows: its own selectors (main's, saved) all say failed.
          const shownStates = sessionStates(older.value)
          assert.ok(shownStates.length > 0, path)
          for (const shown of shownStates) {
            const label = `${path} at level ${level}: ${JSON.stringify(shown)}`
            assert.equal(main.workPill(shown.state, shown.session_state).state, 'failed', label)
            assert.equal(main.rowState(shown), 'failed', `${label}: Agents row`)
            assert.equal(main.needsRecovery(shown), true, `${label}: Agents recovery`)
            assert.equal(main.sessionRowPill(shown.session_state).state, 'failed', `${label}: row`)
            assert.equal(main.leadState(shown), 'failed', `${label}: lead summary`)
            assert.ok(main.FAILED_SESSION_STATES.has(shown.session_state), `${label}: page`)
            assert.ok(main.ENDED_SESSIONS.has(shown.session_state), `${label}: ended`)
            assert.ok(main.RECOVERABLE.has(shown.session_state), `${label}: Start fresh`)
          }
        }
      }
      // A further message is kept but wakes nothing, by the sweep or the gate it calls.
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.deepEqual(enqueued, [])
      assert.equal(
        await transaction(fixture.runner.pool, (client) => queueSessionResume(client, session.job)),
        undefined,
      )
      assert.equal(await sessionState(fixture, session.attempt), 'interrupted')
      // A saved instruction reaches it, but isn't counted as one that wakes it.
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [batchId, 'Keep the two resistor packets apart.', fixture.identity.actor],
      )
      assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
        sessions: 1,
        woken: 0,
      })
      // Start fresh continues it, and its first turn reads both messages and the instruction.
      assert.equal(await replace(fixture, batchId, session.job, session.attempt), 'accepted')
      const fresh = await fixture.db.pool.query<{ current_attempt_id: string }>(
        'SELECT current_attempt_id FROM processing_job WHERE id=$1',
        [session.job],
      )
      let read = 0
      const settled = await runner.claim(fresh.rows[0].current_attempt_id, async (turn) => {
        for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
          read += 1
          turn.onDelivered(item.seq)
        }
      })
      assert.equal(settled, 'finished')
      assert.equal(read, 3)
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('admission timeouts and refused diagnostics between crashes do not end the crash run', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const refuse = await diagnosticFaults(fixture)
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      const rounds = [
        await wakeAndClaim(fixture, runner, session.attempt, crashes),
        await wakeAndClaim(fixture, runner, session.attempt, timesOut),
        await wakeAndClaim(fixture, runner, session.attempt, crashes),
        await wakeAndClaim(fixture, runner, session.attempt, timesOut),
      ]
      await refuse(session.attempt, true)
      rounds.push(await wakeAndClaim(fixture, runner, session.attempt, crashes))
      await refuse(session.attempt, false)
      rounds.push(await wakeAndClaim(fixture, runner, session.attempt, crashes))
      assert.deepEqual(rounds, [
        'interrupted',
        'queued',
        'interrupted',
        'queued',
        'interrupted',
        'not woken',
      ])
      assert.deepEqual(await crashStreak(fixture, session.attempt), {
        streak: CRASHED_TURN_LIMIT,
        turns: 6,
      })
      assert.equal(await failureRows(fixture, session.attempt), CRASHED_TURN_LIMIT - 1)
      assert.deepEqual(
        await readContinuation(fixture, batchId, session.job, session.attempt, 'mixed run'),
        { action: 'fresh', needs: [], stopped: 'crashed' },
      )
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a clean turn that settles queued for a message sent during it ends the crash run', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash < CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      // The next turn reads everything and finishes, but a message arrives while it runs.
      const answersLate: SessionDriver = async (turn, context) => {
        await finishes(turn, context)
        assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      }
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, answersLate), 'queued')
      assert.equal((await crashStreak(fixture, session.attempt)).streak, 0)
      // So the limit takes three more crashes.
      assert.equal(await runner.claim(session.attempt, crashes), 'interrupted')
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'not woken')
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a turn the next supervisor recovers from a lost worker counts toward the crash run', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const latches = testLatches()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash < CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      // The third turn's worker stops answering while it holds the slot.
      const stopped = latches.latch()
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.deepEqual(enqueued, [session.attempt])
      const lost = latches.track(
        runner.claim(session.attempt, async (_turn, context) => {
          await stopped.wait(context.signal)
          throw new NativeSessionError('agent_process_failed')
        }),
      )
      for (
        let waited = 0;
        (await sessionState(fixture, session.attempt)) !== 'running';
        waited += 25
      ) {
        assert.ok(waited < 30_000, 'the third turn started')
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      // The next supervisor finds its slot started nothing outside a worker, releases it and
      // interrupts the session.
      const { owner } = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      try {
        const outcomes = await recoverHeldCapacity(owner, fixture.config)
        assert.deepEqual(
          outcomes.map((outcome) => [outcome.attemptId, outcome.released]),
          [[session.attempt, true]],
        )
      } finally {
        owner.release(true)
      }
      stopped.release()
      await lost
      assert.equal(await sessionState(fixture, session.attempt), 'interrupted')
      assert.equal((await crashStreak(fixture, session.attempt)).streak, CRASHED_TURN_LIMIT)
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'not woken')
    } finally {
      await latches.drain()
      await runner.dispose()
      await fixture.dispose()
    }
  })

  /** Waits until `work` has finished or some connection waits for a lock, so another can go on. */
  async function finishedOrBlocked(fixture: Fixture, work: Promise<unknown>) {
    let done = false
    void work.then(
      () => (done = true),
      () => (done = true),
    )
    for (let waited = 0; waited < 30_000; waited += 25) {
      if (done || (await lockWaiters(fixture)) > 0) {
        return done ? 'finished' : 'blocked'
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('the landing neither finished nor waited for a lock')
  }

  test("a turn that settles between a wake's decision and its write adds no turn past the limit", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash < CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      // Another worker's wake queues the session and its third turn crashes, all landing after the
      // first wake found the session owed a turn and before that wake writes.
      let other: Promise<string> | undefined
      let landing = ''
      const stale = landingAfterQuery(
        fixture.runner.pool,
        'AS limited FROM public.agent_session',
        async () => {
          other = (async () => {
            const queued = await transaction(fixture.runner.pool, (client) =>
              queueSessionResume(client, session.job),
            )
            return queued ? await runner.claim(session.attempt, crashes) : 'not queued'
          })()
          landing = await finishedOrBlocked(fixture, other)
        },
      )
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(stale.pool, fixture.config, scheduler)
      assert.equal(stale.state.landed, true, 'the other wake landed inside the first')
      const otherOutcome = await other!
      // The worker claims whatever the first wake queued.
      const firstOutcome = enqueued.includes(session.attempt)
        ? await runner.claim(session.attempt, crashes)
        : 'not woken'
      assert.deepEqual(
        [landing, otherOutcome, firstOutcome].sort(),
        landing === 'blocked'
          ? ['blocked', 'interrupted', 'not queued'].sort()
          : ['finished', 'interrupted', 'not woken'].sort(),
        'exactly one third turn ran',
      )
      assert.deepEqual(await crashStreak(fixture, session.attempt), {
        streak: CRASHED_TURN_LIMIT,
        turns: CRASHED_TURN_LIMIT + 1,
      })
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'not woken')
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  /**
   * How many of this test database's connections wait for a lock just now. Each test owns its
   * database, so another test's waiters never count.
   */
  async function lockWaiters(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
    return rows.rows[0].waiting
  }

  /** Waits, bounded, until `find` returns a value. */
  async function until<T>(find: () => Promise<T | undefined>, what: string): Promise<T> {
    for (let waited = 0; ; waited += 25) {
      const found = await find()
      if (found !== undefined) {
        return found
      }
      assert.ok(waited < 30_000, what)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  /** The advisory key `slotWritePause` holds paused slot writes on. */
  const SLOT_PAUSE_KEY = 527_052_7

  /** The connection in this test's database waiting at the slot-write pause, if one is. */
  async function pausedSlotWriter(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ pid: number }>(
      `SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE a.datname = current_database() AND l.locktype = 'advisory' AND NOT l.granted
       AND l.classid = 0 AND l.objid = $1`,
      [SLOT_PAUSE_KEY],
    )
    return rows.rows[0]?.pid
  }

  /** A connection in this test's database that `pid` blocks, if one is. */
  async function blockedBy(fixture: Fixture, pid: number) {
    const rows = await fixture.db.pool.query<{ pid: number }>(
      `SELECT a.pid FROM pg_stat_activity a
     WHERE a.datname = current_database() AND $1 = ANY(pg_blocking_pids(a.pid))`,
      [pid],
    )
    return rows.rows[0]?.pid
  }

  /**
   * Holds every claim of a slot just after its slot write, while `hold` is held: the write's foreign
   * key check has share-locked the attempt by then.
   */
  async function slotWritePause(fixture: Fixture) {
    const key = SLOT_PAUSE_KEY
    await fixture.db.pool.query(`
    CREATE OR REPLACE FUNCTION test_pause_slot_write() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN
      PERFORM pg_advisory_lock(${key});
      PERFORM pg_advisory_unlock(${key});
      RETURN NEW;
    END $$;
    DROP TRIGGER IF EXISTS test_pause_slot_write ON agent_slot;
    CREATE TRIGGER test_pause_slot_write AFTER UPDATE OF attempt_id ON agent_slot
      FOR EACH ROW WHEN (NEW.attempt_id IS NOT NULL) EXECUTE FUNCTION test_pause_slot_write();`)
    const holder = await fixture.db.pool.connect()
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [key])
    } catch (error) {
      holder.release()
      throw error
    }
    let held = true
    return {
      /** Lets paused slot writes go on; safe to call again, as a test's cleanup does. */
      release: async () => {
        if (!held) {
          return
        }
        held = false
        try {
          await holder.query('SELECT pg_advisory_unlock($1)', [key])
        } finally {
          // Returned even if the unlock fails, so the fixture's teardown never waits for it.
          holder.release()
        }
      },
    }
  }

  test("a wake planned before a claim waits for the claim's locks without a deadlock", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    let pause: Awaited<ReturnType<typeof slotWritePause>> | undefined
    // Operations the test starts, drained after the pause is released.
    const outstanding: Promise<unknown>[] = []
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      // Held from here, so cleanup always finds it: every later slot write waits on it.
      pause = await slotWritePause(fixture)
      // A stale wake plans from `interrupted`. Before it locks anything, another worker's wake
      // queues the session and its claim writes a slot, then pauses there.
      let claim: Promise<string> | undefined
      let claimPid: number | undefined
      let paused!: () => void
      const claimPaused = new Promise<void>((resolve) => (paused = resolve))
      const stale = landingAfterQuery(fixture.runner.pool, PLAN_READ, async () => {
        const queued = await transaction(fixture.runner.pool, (client) =>
          queueSessionResume(client, session.job),
        )
        assert.equal(queued, session.attempt)
        claim = runner.claim(session.attempt, finishes)
        outstanding.push(claim)
        claimPid = await until(
          () => pausedSlotWriter(fixture),
          'the claim paused after its slot write',
        )
        paused()
      })
      const wake = transaction(stale.pool, (client) =>
        queueSessionResume(client, session.job),
      ).then(
        (woken) => woken ?? 'not queued',
        (error: { code?: string }) => error.code ?? String(error),
      )
      outstanding.push(wake)
      // The stale wake now waits for a lock the paused claim holds; then the claim goes on.
      assert.equal(
        await within(
          claimPaused.then(() => 'paused'),
          30_000,
        ),
        'paused',
      )
      const claimer = claimPid!
      await until(() => blockedBy(fixture, claimer), 'the stale wake waits for the claim')
      assert.equal(await pausedSlotWriter(fixture), claimer, 'the claim is still paused')
      await pause.release()
      assert.deepEqual(
        { claim: await claim, wake: await wake },
        { claim: 'finished', wake: 'not queued' },
      )
      assert.equal(stale.state.landed, true)
      assert.equal(await sessionState(fixture, session.attempt), 'finished')
    } finally {
      // Released first, then whatever is still running drains, before teardown, which waits for
      // every checked-out client.
      await pause?.release()
      await Promise.allSettled(outstanding)
      await runner.dispose()
      await fixture.dispose()
    }
  })

  /** `work`'s outcome, or 'timed out' if it hasn't settled within `ms`. */
  async function within<T>(work: Promise<T>, ms: number) {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<'timed out'>((resolve) => {
      timer = setTimeout(() => resolve('timed out'), ms)
    })
    try {
      return await Promise.race([work, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  /** How long a message to one batch may wait while another batch's claim holds the slot lock. */
  const PROMPT_APPEND_MS = 2_000

  /**
   * A pool that notes when one of its transactions found the actor's slot lock held and then rolled
   * back, as a claim that only tries the lock does.
   */
  function slotLockRollbacks(pool: Pool) {
    let rolledBack!: () => void
    const seen = new Promise<void>((resolve) => (rolledBack = resolve))
    const wrapClient = (client: PoolClient) => {
      let busy = false
      return new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return async (...args: unknown[]) => {
              const result = (await (target.query as (...given: unknown[]) => Promise<unknown>)(
                ...args,
              )) as { rows?: { taken?: boolean }[] }
              const text =
                typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text
              if (
                text?.includes('pg_try_advisory_xact_lock') &&
                result.rows?.[0]?.taken === false
              ) {
                busy = true
              }
              if (busy && text === 'ROLLBACK') {
                busy = false
                rolledBack()
              }
              return result
            }
          }
          const value = Reflect.get(target, property, target) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }
    const wrapped = new Proxy(pool, {
      get(target, property) {
        if (property === 'connect') {
          return async () => wrapClient(await target.connect())
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return { pool: wrapped, seen }
  }

  test("a claim holding the slot lock doesn't hold up a message to another batch's session", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const tracked = slotLockRollbacks(fixture.runner.pool)
    const runner = await scriptedRunner({
      pool: tracked.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const latches = testLatches()
    let pause: Awaited<ReturnType<typeof slotWritePause>> | undefined
    try {
      const first = await fixture.seedCapture()
      const second = await fixture.seedCapture()
      const a = await lotSession(fixture, first, first.packetA, { state: 'queued' })
      const b = await lotSession(fixture, second, second.packetA, { state: 'queued' })
      // A's claim pauses just after its slot write, holding the actor's slot lock.
      pause = await slotWritePause(fixture)
      {
        let aSettled = false
        const claimA = latches.track(
          runner.claim(a.attempt, finishes).finally(() => (aSettled = true)),
        )
        await until(() => pausedSlotWriter(fixture), "A's claim paused holding the slot lock")
        // B's claim finds the slot lock held, and rolls back rather than waiting with B's job held.
        const claimB = latches.track(runner.claim(b.attempt, finishes))
        assert.equal(
          await within(
            tracked.seen.then(() => 'rolled back'),
            10_000,
          ),
          'rolled back',
          "B's claim tried the held slot lock and rolled back",
        )
        assert.equal(aSettled, false, "A's claim is still paused")
        const sent = await within(
          send(fixture, second.batch.id, b.job, b.attempt),
          PROMPT_APPEND_MS,
        )
        assert.equal(aSettled, false, "A's claim was still paused when the message was taken")
        await pause.release()
        assert.equal(
          sent,
          'accepted',
          "the message to B's session is taken while A's claim is open",
        )
        // B tries again once A commits; the limit leaves it a free slot.
        assert.deepEqual([await claimA, await claimB], ['finished', 'finished'])
      }
    } finally {
      // The pause first, then the claims drain, then teardown.
      await pause?.release()
      await latches.drain()
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test("a wake that can't get a held job's lock in time leaves it for the next sweep, and the pass goes on", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const holder = await fixture.db.pool.connect()
    try {
      const sessions = []
      for (const packet of ['packetA', 'packetB'] as const) {
        const capture = await fixture.seedCapture()
        const session = await lotSession(fixture, capture, capture[packet], { state: 'queued' })
        assert.equal(await runner.claim(session.attempt, crashes), 'interrupted')
        assert.equal(
          await send(fixture, capture.batch.id, session.job, session.attempt),
          'accepted',
        )
        sessions.push(session)
      }
      const [first, second] = [...sessions].sort((left, right) => left.job.localeCompare(right.job))
      // A stalled writer holds the first lineage's job.
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [first.job])
      const { enqueued, scheduler } = recordingScheduler()
      const started = performance.now()
      const pass = await within(
        wakePendingSessions(fixture.runner.pool, fixture.config, scheduler).then(() => 'done'),
        WAKE_LOCK_TIMEOUT_MS + 2_000,
      )
      assert.equal(pass, 'done', 'the pass ends well inside the statement timeout')
      assert.ok(performance.now() - started >= WAKE_LOCK_TIMEOUT_MS * 0.9, 'it waited for the lock')
      assert.ok(enqueued.includes(second.attempt), 'the next lineage is woken')
      assert.ok(!enqueued.includes(first.attempt), 'the held one is not')
      await holder.query('ROLLBACK')
      assert.equal(await sessionState(fixture, first.attempt), 'interrupted')
      // The next sweep wakes it.
      const next = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, next.scheduler)
      assert.ok(next.enqueued.includes(first.attempt))
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a wake that loses a deadlock leaves its session for the next sweep, and the sweep goes on', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      // A wake's record of the state it left fails for the listed attempts, with `code`.
      await fixture.db.pool.query(`
      CREATE TABLE test_contended_wake(attempt_id uuid PRIMARY KEY, code text NOT NULL);
      CREATE FUNCTION test_contend_wake() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER AS $$
      DECLARE
        failing text;
      BEGIN
        SELECT code INTO failing FROM test_contended_wake WHERE attempt_id = NEW.attempt_id;
        IF failing IS NOT NULL THEN
          RAISE EXCEPTION 'contended wake' USING ERRCODE = failing;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_contend_wake BEFORE INSERT ON agent_session_resume
        FOR EACH ROW EXECUTE FUNCTION test_contend_wake();`)
      /** Two idle sessions owed a turn; the first is the lineage the sweep takes first. */
      const twoIdle = async () => {
        const sessions = []
        for (const packet of ['packetA', 'packetB'] as const) {
          const capture = await fixture.seedCapture()
          const session = await lotSession(fixture, capture, capture[packet], { state: 'queued' })
          assert.equal(await runner.claim(session.attempt, crashes), 'interrupted')
          assert.equal(
            await send(fixture, capture.batch.id, session.job, session.attempt),
            'accepted',
          )
          sessions.push(session)
        }
        return [...sessions].sort((left, right) => left.job.localeCompare(right.job))
      }
      /** Makes only `attemptId`'s wake fail with `code`. */
      const contend = async (attemptId: string | null, code?: string) => {
        await fixture.db.pool.query('DELETE FROM test_contended_wake')
        if (attemptId) {
          await fixture.db.pool.query('INSERT INTO test_contended_wake VALUES($1,$2)', [
            attemptId,
            code,
          ])
        }
      }
      // For each contended code, the first lineage's wake fails and the same pass still moves the
      // second from `interrupted` to `queued`.
      for (const code of ['40P01', '40001', '55P03', '57014']) {
        const [first, second] = await twoIdle()
        await contend(first.attempt, code)
        assert.equal(await sessionState(fixture, second.attempt), 'interrupted', code)
        const { enqueued, scheduler } = recordingScheduler()
        await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
        assert.equal(
          await sessionState(fixture, second.attempt),
          'queued',
          `${code}: the next is woken`,
        )
        assert.ok(enqueued.includes(second.attempt), code)
        assert.ok(!enqueued.includes(first.attempt), `${code}: the contended one is not`)
        assert.equal(await sessionState(fixture, first.attempt), 'interrupted', code)
        // Archived, so neither stands in the sweep or the queue for the next case.
        await fixture.db.pool.query(
          `UPDATE capture_batch SET archived=true
         WHERE id IN (SELECT batch_id FROM processing_attempt WHERE id = ANY($1::uuid[]))`,
          [[first.attempt, second.attempt]],
        )
      }
      // Any other failure still ends the sweep.
      const [first, second] = await twoIdle()
      await contend(first.attempt, 'XX000')
      const { scheduler } = recordingScheduler()
      await assert.rejects(wakePendingSessions(fixture.runner.pool, fixture.config, scheduler), {
        code: 'XX000',
      })
      assert.equal(await sessionState(fixture, second.attempt), 'interrupted')
      // The next sweep wakes it.
      await contend(null)
      const { enqueued, scheduler: next } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, next)
      assert.ok(enqueued.includes(first.attempt))
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a turn cancelled before its lost worker is recovered adds nothing to the crash run', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const latches = testLatches()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash < CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      // The third turn's worker stops answering while it holds the slot, and the operator cancels.
      const stopped = latches.latch()
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.deepEqual(enqueued, [session.attempt])
      const lost = latches.track(
        runner.claim(session.attempt, async () => {
          // A lost worker hears nothing: not even the cancel's abort, which a live worker's
          // watcher would deliver, so recovery is what settles it. Released after recovery, or at
          // teardown.
          await stopped.wait()
          throw new NativeSessionError('agent_process_failed')
        }),
      )
      for (
        let waited = 0;
        (await sessionState(fixture, session.attempt)) !== 'running';
        waited += 25
      ) {
        assert.ok(waited < 30_000, 'the third turn started')
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${session.job}/cancellation`,
        { expected_revision: await jobRevision(fixture, session.job), attempt_id: session.attempt },
      )
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
      // The next supervisor releases the slot; the interruption commits `cancelled`.
      const { owner } = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      try {
        const outcomes = await recoverHeldCapacity(owner, fixture.config)
        assert.deepEqual(
          outcomes.map((outcome) => [outcome.attemptId, outcome.released]),
          [[session.attempt, true]],
        )
      } finally {
        owner.release(true)
      }
      stopped.release()
      await lost
      assert.equal(await sessionState(fixture, session.attempt), 'cancelled')
      assert.equal((await crashStreak(fixture, session.attempt)).streak, CRASHED_TURN_LIMIT - 1)
    } finally {
      await latches.drain()
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('cancelling a crash-limited idle session keeps its run, and Start fresh starts at none', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash <= CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${session.job}/cancellation`,
        { expected_revision: await jobRevision(fixture, session.job), attempt_id: session.attempt },
      )
      assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
      // The sweep settles the idle session as cancelled; the run it reached stays as it was.
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.deepEqual(enqueued, [])
      assert.equal(await sessionState(fixture, session.attempt), 'cancelled')
      assert.equal((await crashStreak(fixture, session.attempt)).streak, CRASHED_TURN_LIMIT)
      // Cancellation is why it stopped now, not the crashes.
      assert.deepEqual(
        await readContinuation(fixture, batchId, session.job, session.attempt, 'cancelled'),
        { action: 'fresh', needs: [], stopped: 'cancelled' },
      )
      assert.equal(await replace(fixture, batchId, session.job, session.attempt), 'accepted')
      const fresh = await fixture.db.pool.query<{ current_attempt_id: string }>(
        'SELECT current_attempt_id FROM processing_job WHERE id=$1',
        [session.job],
      )
      assert.equal((await crashStreak(fixture, fresh.rows[0].current_attempt_id)).streak, 0)
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a delivery replayed before the sweep counts no second wake', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [batchId, 'Keep the two resistor packets apart.', fixture.identity.actor],
      )
      assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
        sessions: 1,
        woken: 1,
      })
      // The same instruction again, before the sweep woke the session: this request gave nothing.
      assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
        sessions: 1,
        woken: 0,
      })
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test("a delivery that replays another's item counts no wake, though the session crashed meanwhile", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const latches = testLatches()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      // A turn running until told to crash.
      const crashed = latches.latch()
      const crash = crashed.release
      let entered!: () => void
      const started = new Promise<void>((resolve) => (entered = resolve))
      const turn = latches.track(
        runner.claim(session.attempt, async (_turn, context) => {
          entered()
          await crashed.wait(context.signal)
          throw new NativeSessionError('agent_process_failed')
        }),
      )
      // The driver's entry, raced against the claim ending without a turn and a deadline.
      const entry = await within(
        Promise.race([started.then(() => 'running'), turn.then((ended) => `ended ${ended}`)]),
        30_000,
      )
      assert.equal(entry, 'running', "the turn didn't start")
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [batchId, 'Keep the two resistor packets apart.', fixture.identity.actor],
      )
      // The retry finds no copy yet; before it appends, the other delivery inserts one and the
      // turn crashes, below the limit.
      const retry = landingAfterQuery(
        fixture.api.pool,
        "payload->>'instruction_id' = ANY",
        async () => {
          assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
            sessions: 1,
            woken: 0,
          })
          crash()
          assert.equal(await turn, 'interrupted')
        },
      )
      assert.deepEqual(await deliverInstructions(retry.pool, fixture.config, batchId), {
        sessions: 1,
        woken: 0,
      })
      assert.equal(retry.state.landed, true)
      assert.deepEqual(await crashStreak(fixture, session.attempt), { streak: 1, turns: 1 })
    } finally {
      await latches.drain()
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a delivery that reads a session before its third crash settles counts no wake for it', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      for (let crash = 1; crash < CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [batchId, 'Keep the two resistor packets apart.', fixture.identity.actor],
      )
      // Delivery reads the session idle one crash short of the limit; the third crash settles
      // before it writes.
      const third = landingAfterQuery(fixture.api.pool, 'ORDER BY lineage_id', async () => {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      })
      assert.deepEqual(await deliverInstructions(third.pool, fixture.config, batchId), {
        sessions: 1,
        woken: 0,
      })
      assert.equal(third.state.landed, true)
      assert.deepEqual(await crashStreak(fixture, session.attempt), {
        streak: CRASHED_TURN_LIMIT,
        turns: CRASHED_TURN_LIMIT + 1,
      })
      const continuation = await readContinuation(
        fixture,
        batchId,
        session.job,
        session.attempt,
        'lot',
      )
      assert.equal(continuation.action, 'fresh')
      assert.equal(continuation.stopped, 'crashed')
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a crash-limited interrupted session counts as failed, not waiting, in the header and the step counts', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(session.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
      const counts = async (label: string) => {
        const config = fixture.config as unknown as HeaderReadConfig
        const read = []
        // Inside the batch and from outside it, the job and its stage's counts agree.
        for (const open of [batchId, undefined]) {
          const header = await headerWork(fixture.db.pool, config, open)
          const item = header.work.find(
            (entry) => entry.kind === 'processing' && entry.id === session.job,
          )
          assert.equal(item?.kind === 'processing' && item.state, 'interrupted', label)
          const steps = header.batch_steps?.find((entry) => entry.batch_id === batchId)?.steps
          read.push({
            flag: item?.kind === 'processing' && item.resume_unavailable === true,
            failed: steps?.research.failed,
            waiting: steps?.research.waiting,
          })
        }
        // Attention and Review's records count the Processing read's jobs (`countStageWork`).
        const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
          .value as ProcessingSnapshotDto
        const live = new Set(
          snapshot.jobs.flatMap((job) => (job.subject_id ? [job.subject_id] : [])),
        )
        const research = countStageWork(snapshot.jobs, live).research
        read.push({ flag: undefined, failed: research.failed, waiting: research.waiting })
        return read
      }
      // Below the limit a message continues it, so it waits for the operator.
      assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      assert.deepEqual(await counts('below the limit'), [
        { flag: false, failed: 0, waiting: 1 },
        { flag: false, failed: 0, waiting: 1 },
        { flag: undefined, failed: 0, waiting: 1 },
      ])
      for (let crash = 2; crash <= CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, session.attempt, crashes), 'interrupted')
      }
      // At the limit only Start fresh continues it, as its continuation says: it counts as failed.
      assert.deepEqual(
        await readContinuation(fixture, batchId, session.job, session.attempt, 'limited'),
        { action: 'fresh', needs: [], stopped: 'crashed' },
      )
      // Older tabs' masthead reads the header work item by its own selectors, through the real
      // `/header-work` route: failed at every level, inside the batch and from outside it.
      // A finished job only the open batch's read lists: the route must pass the batch on.
      const done = await lotSession(fixture, capture, capture.packetB, { state: 'queued' })
      assert.equal(await runner.claim(done.attempt, finishes), 'finished')
      const app = createServer(routeConfig)
      const asked: (string | undefined)[] = []
      registerHeader(
        app,
        routeConfig,
        Object.assign(async () => Promise.reject(new Error('not read')), {
          check: async () => Promise.reject(new Error('not read')),
          reset: () => undefined,
        }),
        (open) => {
          asked.push(open)
          return headerWork(fixture.db.pool, fixture.config as unknown as HeaderReadConfig, open)
        },
      )
      try {
        for (const open of [batchId, undefined]) {
          for (const level of ['0', '1', '2', '3']) {
            const response = await app.inject({
              method: 'GET',
              url: `/api/v1/header-work${open ? `?batch_id=${open}` : ''}`,
              headers: {
                host: '127.0.0.1:4333',
                ...(level === '0' ? {} : { [READ_LEVEL_HEADER]: level }),
              },
            })
            assert.equal(response.statusCode, 200, response.body)
            const read = response.json() as HeaderWorkDto
            assert.equal(asked.at(-1), open, 'the route asks for the batch it was given')
            assert.equal(
              read.work.some((entry) => entry.kind === 'processing' && entry.id === done.job),
              open !== undefined,
              'only the open batch lists its finished job',
            )
            const item = read.work.find(
              (entry) => entry.kind === 'processing' && entry.id === session.job,
            )!
            const label = `level ${level}, ${open ? 'inside' : 'outside'} the batch`
            const select = level < '2' ? levelOneHeader : main
            assert.equal(select.jobState(item), 'failed', label)
            assert.deepEqual(select.stepStates(item), ['failed'], label)
            // A build at level 2 or later reads the flag; the state itself stays as retained.
            assert.equal(item.state, level < '2' ? 'failed' : 'interrupted', label)
          }
        }
      } finally {
        await app.close()
      }
      assert.deepEqual(await counts('at the limit'), [
        { flag: true, failed: 1, waiting: 0 },
        { flag: true, failed: 1, waiting: 0 },
        { flag: undefined, failed: 1, waiting: 0 },
      ])
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a coordinator role granted before the crash streak settles turns once its grants are refreshed', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      // Migration 0076 grants nothing, so a runner role provisioned before it holds every grant
      // `grantProcessing` gives but the new column's (the only one it added).
      const role = fixture.runner.name
      await fixture.db.pool.query(`REVOKE UPDATE(crash_streak) ON agent_session FROM ${role}`)
      // The session worker's start check refuses such a role before it settles anything.
      assert.equal(await crashStreakWritable(fixture.runner.pool), false)
      const capture = await fixture.seedCapture()
      const before = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      assert.equal(await runner.claim(before.attempt, finishes), '42501', 'settlement is refused')
      assert.equal(await sessionState(fixture, before.attempt), 'running')
      // The documented upgrade step: refresh the coordinator role's grants as provisioned.
      await grantProcessing(fixture.db.pool, role, 'runner')
      assert.equal(await crashStreakWritable(fixture.runner.pool), true)
      const after = await lotSession(fixture, capture, capture.packetB, { state: 'queued' })
      assert.equal(await runner.claim(after.attempt, crashes), 'interrupted')
      assert.deepEqual(await crashStreak(fixture, after.attempt), { streak: 1, turns: 1 })
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test('a crash-limited batch Examine lead is advised to start a fresh session, with no lot named', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      // The batch's lead, started as Processing starts it once a photo has settled.
      await photoWithNote(fixture, batchId, 'Tray', 'LED 0603 red ×500')
      await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
      const started = await fixture.db.pool.query<{ id: string; current_attempt_id: string }>(
        "SELECT id, current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine' AND subject_id IS NULL",
        [batchId],
      )
      assert.equal(started.rowCount, 1, 'one lead')
      const lead = { job: started.rows[0].id, attempt: started.rows[0].current_attempt_id }
      assert.equal(await runner.claim(lead.attempt, finishes), 'finished')
      const sent = await sendItem(fixture, batchId, lead.job, lead.attempt, 'Check the tray again')
      assert.equal(sent.answer, 'accepted')
      for (let crash = 1; crash <= CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, lead.attempt, crashes), 'interrupted')
      }
      const continuation = await readContinuation(fixture, batchId, lead.job, lead.attempt, 'lead')
      assert.deepEqual(continuation, { action: 'fresh', needs: [], stopped: 'crashed' })
      const list = (await fixture.http(`/agent-sessions?batch_id=${batchId}`))
        .value as AgentSessionListDto
      const recovery = list.sessions.find((item) => item.attempt_id === lead.attempt)?.failure
        ?.recovery
      assert.equal(recovery, continuationAdvice(continuation))
      assert.equal(
        recovery,
        `This session's last ${CRASHED_TURN_LIMIT} turns stopped before they finished, so it won't continue by itself or on a message. A fresh session starts with its unread messages. Start a fresh session.`,
      )
      // Start fresh replaces the batch's lead, which reads the message the crashed turns left.
      assert.equal(await replace(fixture, batchId, lead.job, lead.attempt), 'accepted')
      const fresh = await fixture.db.pool.query<{ current_attempt_id: string; subject_id: null }>(
        'SELECT current_attempt_id, subject_id FROM processing_job WHERE id=$1',
        [lead.job],
      )
      assert.equal(fresh.rows[0].subject_id, null)
      const given: string[] = []
      const settled = await runner.claim(fresh.rows[0].current_attempt_id, async (turn) => {
        given.push(...[...turn.text.matchAll(ITEMS)].map((match) => match[1]))
        for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
          given.push(...[...item.text.matchAll(ITEMS)].map((match) => match[1]))
          turn.onDelivered(item.seq)
        }
      })
      assert.equal(settled, 'finished')
      assert.ok(
        given.includes(sent.itemId!),
        'the fresh lead is given the unread message by its ID',
      )
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  test("crash-limited sessions take no place in the sweep's page of waiting sessions", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      // One more session than the sweep's page of 20 lineages; it takes them in lineage order.
      const sessions = []
      for (let index = 0; index <= WAITING_PAGE; index += 1) {
        const capture = await fixture.seedCapture()
        const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
        sessions.push({ batchId: capture.batch.id, ...session })
      }
      const byLineage = [...sessions].sort((left, right) => left.job.localeCompare(right.job))
      const last = byLineage.at(-1)!
      // Every session but the last crashes to the limit on a message it never reads. First turns
      // are claimed oldest first, as slot claims take them.
      const limited = byLineage.slice(0, -1)
      for (const session of sessions) {
        const ending = session === last ? 'finished' : 'interrupted'
        assert.equal(
          await runner.claim(session.attempt, session === last ? finishes : crashes),
          ending,
        )
      }
      for (const session of limited) {
        assert.equal(await send(fixture, session.batchId, session.job, session.attempt), 'accepted')
      }
      for (let crash = 2; crash <= CRASHED_TURN_LIMIT; crash += 1) {
        const { enqueued, scheduler } = recordingScheduler()
        await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
        for (const session of limited) {
          assert.ok(enqueued.includes(session.attempt), `crash ${crash}: woken`)
          assert.equal(await runner.claim(session.attempt, crashes), 'interrupted')
        }
      }
      // The last one finished and then got a message: the sweep must reach it.
      assert.equal(await send(fixture, last.batchId, last.job, last.attempt), 'accepted')
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.deepEqual(enqueued, [last.attempt])
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  /**
   * Seeded sequences of crashes, finished turns, operator messages, sweeps and Start fresh on one
   * session, with a message or Start fresh also landing between the sweep's read and its first write.
   * After every step the session's crash run, its continuation and what the sweep did must agree with
   * a model kept by hand. Set `CRASH_SEQUENCE_SEED`, `CRASH_SEQUENCES` and `CRASH_SEQUENCE_STEPS` to
   * search further; a failure prints the seed and the steps so far.
   */
  const SEQUENCE_SEED = Number(process.env.CRASH_SEQUENCE_SEED ?? 527)
  const SEQUENCES = Number(process.env.CRASH_SEQUENCES ?? 8)
  const SEQUENCE_STEPS = Number(process.env.CRASH_SEQUENCE_STEPS ?? 16)

  /** A crash, a finished turn, an admission timeout, or a crash whose diagnostic is refused. */
  type Turn = 'crash' | 'finish' | 'timeout' | 'unkept'
  /** What lands between the sweep's read and its first write: another worker's turn among them. */
  type Landing = 'nothing' | 'message' | 'fresh' | 'turn'
  type Step =
    | { event: 'message' }
    | { event: 'sweep'; landing: Landing; turn: Turn }
    | { event: 'fresh'; turn: Turn }

  const RESUMABLE = new Set(['waiting_input', 'finished', 'interrupted'])

  const DRIVERS: Record<Turn, SessionDriver> = {
    crash: crashes,
    finish: finishes,
    timeout: timesOut,
    unkept: crashes,
  }

  /** Runs the sweep on a pool whose first transaction waits for `landing`, then the sweep's write. */
  function landingBeforeFirstWrite(pool: Pool, landing: () => Promise<void>) {
    let landed = false
    /** Whether the event landed inside the sweep, before its first write, not after it. */
    const state = { during: false }
    const land = async () => {
      if (!landed) {
        landed = true
        await landing()
      }
    }
    const wrapped = new Proxy(pool, {
      get(target, property) {
        if (property === 'connect') {
          return async () => {
            state.during ||= !landed
            await land()
            return target.connect()
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    // A sweep with nothing to write never connects; the event then lands after it.
    return { pool: wrapped, land, state }
  }

  interface Tracked {
    batchId: string
    job: string
    attempt: string
    /** The model's count of consecutive crashed turns of the current attempt. */
    run: number
    /** The model's count of admission timeouts in a row. */
    timeouts: number
    /** Refuses, or stops refusing, an attempt's failure diagnostics (`diagnosticFaults`). */
    refuse: (attemptId: string, refused: boolean) => Promise<void>
    /** Turn counts of attempts that reached the limit, which must never grow. */
    limited: Map<string, number>
  }

  async function sessionRow(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ session_state: string; turn_count: string }>(
      'SELECT session_state, turn_count::text FROM agent_session WHERE attempt_id=$1',
      [attemptId],
    )
    return { state: rows.rows[0].session_state, turns: Number(rows.rows[0].turn_count) }
  }

  async function pendingItems(fixture: Fixture, jobId: string) {
    const rows = await fixture.db.pool.query<{ pending: string }>(
      `SELECT count(*)::text AS pending FROM agent_session_inbox i
      WHERE i.session_lineage_id=$1
        AND i.seq > coalesce((SELECT acked_seq FROM agent_session_cursor WHERE session_lineage_id=$1),0)
        AND NOT EXISTS (SELECT 1 FROM agent_session_inbox_withdrawal w WHERE w.item_id=i.id)`,
      [jobId],
    )
    return Number(rows.rows[0].pending)
  }

  /** Whether the gates, by the model, let the sweep queue the current session now. */
  async function sweepWakes(fixture: Fixture, tracked: Tracked) {
    const { state } = await sessionRow(fixture, tracked.attempt)
    // A queued session gets a workflow from the sweep whatever its run: only a settlement queues it.
    if (state === 'queued') {
      return true
    }
    const limited = state === 'interrupted' && tracked.run >= CRASHED_TURN_LIMIT
    return RESUMABLE.has(state) && !limited && (await pendingItems(fixture, tracked.job)) > 0
  }

  async function startFresh(fixture: Fixture, tracked: Tracked) {
    const { state } = await sessionRow(fixture, tracked.attempt)
    const answer = await replace(fixture, tracked.batchId, tracked.job, tracked.attempt)
    assert.equal(answer === 'accepted', REPLACEABLE.has(state), `Start fresh from ${state}`)
    if (answer !== 'accepted') {
      return false
    }
    const current = await fixture.db.pool.query<{ current_attempt_id: string }>(
      'SELECT current_attempt_id FROM processing_job WHERE id=$1',
      [tracked.job],
    )
    tracked.attempt = current.rows[0].current_attempt_id
    tracked.run = 0
    tracked.timeouts = 0
    return true
  }

  /** The first turn of a fresh attempt, which its command workflow claims, not the sweep. */
  async function firstTurn(fixture: Fixture, runner: Runner, tracked: Tracked, turn: Turn) {
    await claimTurn(runner, tracked, tracked.attempt, turn)
    if (turn === 'finish') {
      assert.equal(await pendingItems(fixture, tracked.job), 0, 'the fresh turn read every message')
    }
  }

  /** Claims one turn of `attemptId` ending as `turn` says, and settles the model to match. */
  async function claimTurn(runner: Runner, tracked: Tracked, attemptId: string, turn: Turn) {
    await tracked.refuse(attemptId, turn === 'unkept')
    const settled = await runner.claim(attemptId, DRIVERS[turn])
    await tracked.refuse(attemptId, false)
    const expected = {
      crash: 'interrupted',
      unkept: 'interrupted',
      finish: 'finished',
      timeout: tracked.timeouts < MAX_STARTUP_RETRIES ? 'queued' : 'failed',
    }[turn]
    assert.equal(settled, expected, `a ${turn} turn settles`)
    if (settled === 'interrupted') {
      tracked.run += 1
    }
    if (settled === 'finished') {
      tracked.run = 0
    }
    tracked.timeouts = settled === 'queued' ? tracked.timeouts + 1 : 0
  }

  async function checkInvariants(fixture: Fixture, tracked: Tracked, label: string) {
    const { state, turns } = await sessionRow(fixture, tracked.attempt)
    assert.equal(
      (await crashStreak(fixture, tracked.attempt)).streak,
      tracked.run,
      `${label}: the run`,
    )
    assert.ok(tracked.run <= CRASHED_TURN_LIMIT, `${label}: no turn past the limit`)
    for (const [attempt, limitedTurns] of tracked.limited) {
      assert.equal((await sessionRow(fixture, attempt)).turns, limitedTurns, `${label}: ${attempt}`)
    }
    if (state === 'interrupted' && tracked.run >= CRASHED_TURN_LIMIT) {
      tracked.limited.set(tracked.attempt, turns)
    }
    const pending = await pendingItems(fixture, tracked.job)
    const expected =
      state === 'interrupted' && tracked.run >= CRASHED_TURN_LIMIT
        ? { action: 'fresh', needs: [], stopped: 'crashed' }
        : state === 'failed'
          ? { action: 'fresh', needs: [], stopped: 'failed' }
          : { action: pending > 0 || state === 'queued' ? 'queued' : 'message', needs: [] }
    assert.deepEqual(
      await readContinuation(fixture, tracked.batchId, tracked.job, tracked.attempt, label),
      expected,
      `${label}: the continuation (${state}, ${pending} pending)`,
    )
  }

  function nextStep(random: ReturnType<typeof generator>): Step {
    const turn = random.pick([
      'crash',
      'crash',
      'crash',
      'unkept',
      'timeout',
      'timeout',
      'finish',
    ] as const)
    const roll = random.pick([
      'message',
      'sweep',
      'sweep',
      'sweep',
      'message',
      'sweep',
      'sweep',
      'sweep',
      'fresh',
    ] as const)
    if (roll === 'message') {
      return { event: 'message' }
    }
    if (roll === 'fresh') {
      return { event: 'fresh', turn }
    }
    const landing = random.pick([
      'nothing',
      'message',
      'message',
      'message',
      'fresh',
      'turn',
    ] as const)
    return { event: 'sweep', landing, turn }
  }

  /**
   * Another worker's sweep wakes the session, as the gates say it should, and its worker claims a
   * turn: a queued session is claimed as it is.
   */
  async function otherWorkerTurn(fixture: Fixture, runner: Runner, tracked: Tracked, turn: Turn) {
    const wakes = await sweepWakes(fixture, tracked)
    const { state } = await sessionRow(fixture, tracked.attempt)
    if (state !== 'queued') {
      const queued = await transaction(fixture.runner.pool, (client) =>
        queueSessionResume(client, tracked.job),
      )
      assert.equal(queued === tracked.attempt, wakes, 'the other wake follows the gates')
    }
    if (wakes) {
      await claimTurn(runner, tracked, tracked.attempt, turn)
    }
  }

  async function runStep(fixture: Fixture, runner: Runner, tracked: Tracked, step: Step) {
    const message = async () => {
      const answer = await send(fixture, tracked.batchId, tracked.job, tracked.attempt)
      assert.equal(answer, 'accepted', 'the inbox takes the message')
    }
    if (step.event === 'message') {
      await message()
      return
    }
    if (step.event === 'fresh') {
      if (await startFresh(fixture, tracked)) {
        await firstTurn(fixture, runner, tracked, step.turn)
      }
      return
    }
    const before = await sweepWakes(fixture, tracked)
    const swept = tracked.attempt
    let freshened = false
    // What the gates say once the event has landed, before the sweep writes anything.
    let after = false
    const landing = landingBeforeFirstWrite(fixture.runner.pool, async () => {
      if (step.landing === 'message') {
        await message()
      }
      if (step.landing === 'fresh') {
        freshened = await startFresh(fixture, tracked)
      }
      if (step.landing === 'turn') {
        await otherWorkerTurn(fixture, runner, tracked, step.turn)
      }
      after = await sweepWakes(fixture, tracked)
    })
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(landing.pool, fixture.config, scheduler)
    await landing.land()
    // Only the session the gates wake is queued; a fresh attempt belongs to its command workflow.
    const woke = enqueued.includes(swept)
    assert.deepEqual(
      enqueued.filter((attempt) => attempt !== swept),
      [],
      'nothing else is woken',
    )
    if (freshened) {
      assert.equal(woke, false, 'a session Start fresh replaced mid-sweep is not woken')
      await firstTurn(fixture, runner, tracked, step.turn)
      return
    }
    // The gates the sweep's write saw: after the event, unless it landed once the sweep was done.
    const gates = landing.state.during ? after : before
    if (woke) {
      assert.equal(gates, true, 'the sweep woke only a session its gates wake')
    }
    if (before && after) {
      assert.equal(woke, true, 'the sweep woke a session its gates wake')
    }
    if (!woke) {
      return
    }
    if ((await sessionRow(fixture, swept)).state !== 'queued') {
      // Another worker's turn, landing after this sweep woke the session, claimed it first: this
      // workflow's claim is the harmless duplicate the sweep allows for.
      assert.equal(step.landing, 'turn', 'only another worker claims the woken session first')
      assert.equal(await runner.claim(swept, DRIVERS[step.turn]), 'session_not_queued')
      return
    }
    await claimTurn(runner, tracked, swept, step.turn)
  }

  test(`crash, wake, message and Start fresh sequences keep the crash limit (seed ${SEQUENCE_SEED}, ${SEQUENCES} sequences of ${SEQUENCE_STEPS})`, async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    const random = generator(SEQUENCE_SEED)
    const seen = {
      limited: 0,
      fresh: 0,
      landed: 0,
      otherTurns: 0,
      refusedAtLimit: 0,
      timeouts: 0,
      unkept: 0,
    }
    try {
      const refuse = await diagnosticFaults(fixture)
      for (let sequence = 0; sequence < SEQUENCES; sequence += 1) {
        const capture = await fixture.seedCapture()
        const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
        const tracked: Tracked = {
          batchId: capture.batch.id,
          job: session.job,
          attempt: session.attempt,
          run: 0,
          timeouts: 0,
          refuse,
          limited: new Map(),
        }
        const steps: Step[] = []
        try {
          await firstTurn(fixture, runner, tracked, 'crash')
          await checkInvariants(fixture, tracked, 'first turn')
          for (let index = 0; index < SEQUENCE_STEPS; index += 1) {
            const step = nextStep(random)
            steps.push(step)
            const attempt = tracked.attempt
            const atLimit = tracked.limited.has(attempt)
            await runStep(fixture, runner, tracked, step)
            seen.refusedAtLimit += atLimit && step.event === 'sweep' ? 1 : 0
            seen.fresh += attempt === tracked.attempt ? 0 : 1
            seen.landed += step.event === 'sweep' && step.landing !== 'nothing' ? 1 : 0
            seen.otherTurns += step.event === 'sweep' && step.landing === 'turn' ? 1 : 0
            seen.timeouts += step.event !== 'message' && step.turn === 'timeout' ? 1 : 0
            seen.unkept += step.event !== 'message' && step.turn === 'unkept' ? 1 : 0
            await checkInvariants(fixture, tracked, `step ${index}`)
          }
          seen.limited += tracked.limited.size
        } catch (error) {
          process.stderr.write(
            `crash sequence failed: seed ${SEQUENCE_SEED} sequence ${sequence} ${JSON.stringify(steps)}\n`,
          )
          throw error
        } finally {
          await setBatchPause(fixture.api.pool, fixture.config, tracked.batchId, true)
        }
      }
      process.stdout.write(`crash sequences seen: ${JSON.stringify(seen)}\n`)
      assert.ok(seen.limited > 0, 'some sequence reached the limit')
      assert.ok(seen.timeouts > 0 && seen.unkept > 0, 'timeouts and refused diagnostics were drawn')
      assert.ok(seen.otherTurns > 0, "another worker's turn landed in a sweep")
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })

  // The frontend's Examine lead fixtures, built through the runner and the real routes, and checked
  // against what is stored (`UPDATE_SESSION_FIXTURES=1` writes them instead).
  test("the frontend's Examine lead fixtures are what the server reads", async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      await photoWithNote(fixture, batchId, 'Tray', 'LED 0603 red ×500')
      await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
      const started = await fixture.db.pool.query<{ id: string; current_attempt_id: string }>(
        "SELECT id, current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine' AND subject_id IS NULL",
        [batchId],
      )
      const lead = { job: started.rows[0].id, attempt: started.rows[0].current_attempt_id }
      assert.equal(await runner.claim(lead.attempt, finishes), 'finished')
      assert.equal(await send(fixture, batchId, lead.job, lead.attempt), 'accepted')
      const reads = async () => {
        const read = async (path: string) => {
          const response = await fixture.http(path)
          assert.equal(response.status, 200, path)
          return response.value
        }
        return {
          ids: { batch: batchId, attempt: lead.attempt, view: lead.job },
          processing: await read(`/batches/${batchId}/processing`),
          list: await read(`/agent-sessions?batch_id=${batchId}`),
        }
      }
      for (let crash = 1; crash <= CRASHED_TURN_LIMIT; crash += 1) {
        assert.equal(await wakeAndClaim(fixture, runner, lead.attempt, crashes), 'interrupted')
        if (crash === 1) {
          await checkSessionFixture('lead-interrupted', await reads())
        }
      }
      await checkSessionFixture('lead-crash-limited', await reads())
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })
})
