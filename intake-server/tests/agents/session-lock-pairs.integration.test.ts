import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { processingFixture } from '#test/support/processing.ts'
import { testLatches } from '#test/support/latches.ts'
import { lotSession } from '#test/support/sessions.ts'
import { type Fixture } from '#test/support/lot-pipeline.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureRevision, jobRevision, sessionState } from '#test/support/continuation.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.ts'
import { lockAgentSupervisor } from '#/agents/worker.ts'
import { deliverInstructions } from '#/agents/instructions.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import {
  interruptRunningSessions,
  queueSessionResume,
  runSessionTurn,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.ts'
import { transaction } from '#/db/database.ts'
import { cancelProcessing } from '#/processing/commands.ts'
import { replaceSession } from '#/processing/session-replacement.ts'
import { describe } from 'node:test'

describe('session-lock-pairs', () => {
  /**
   * Every pair of writers that share a session's rows, overlapped on two connections in both orders:
   * the first is paused after one of its locking statements, the second runs until it finishes or
   * waits for a lock, then the first goes on. Neither may deadlock, and both finish within a bound.
   * The pause points are the first writer's 1st, 2nd, 4th and 8th locking statements; set
   * `SESSION_LOCK_PAIRS_EXHAUSTIVE=1` to try every one.
   */

  /** How long both writers may take once the first is let go. */
  const FINISH_MS = 15_000
  /** How long the second may run before it is taken as blocked by something other than a lock. */
  const SECOND_ALONE_MS = 2_000
  const EXHAUSTIVE = process.env.SESSION_LOCK_PAIRS_EXHAUSTIVE === '1'
  const SAMPLED_POINTS = [1, 2, 4, 8]
  /** Runs only pairs whose first writer has this name, when set, as when chasing one finding. */
  const ONLY = process.env.SESSION_LOCK_PAIRS_FIRST

  /** Statements that take or wait for a row, table or advisory lock. */
  const LOCKING =
    /\bfor (update|share|no key update|key share)\b|^\s*(update|insert|delete)\b|advisory/i

  /** The writer a query runs for, carried through its awaits. */
  const writerContext = new AsyncLocalStorage<string>()

  interface Pause {
    writer: string
    /** The locking statement, counted from 1, after which the writer waits. */
    at: number
    seen: number
    hit: Promise<void>
    onHit: () => void
    release: Promise<void>
    go: () => void
  }

  /** What the harness sees of the writers it runs: the pause, and each writer's connections. */
  interface Watch {
    pause?: Pause
    /** Backend PIDs each writer context has sent a statement on. */
    pids: Map<string, Set<number>>
    /** Writer contexts that found the actor's slot lock held (a claim's try-lock). */
    busy: Set<string>
  }

  function watch(): Watch {
    return { pids: new Map(), busy: new Set() }
  }

  /**
   * Wraps a pool so the armed writer waits after its `at`-th locking statement, and notes each
   * writer's connections and failed slot-lock tries.
   */
  function pausingPool(pool: Pool, current: Watch) {
    const after = async (text: string | undefined) => {
      const pause = current.pause
      if (!pause || writerContext.getStore() !== pause.writer || !text || !LOCKING.test(text)) {
        return
      }
      pause.seen += 1
      if (pause.seen === pause.at) {
        pause.onHit()
        await pause.release
      }
    }
    const query =
      (target: Pool | PoolClient) =>
      async (...args: unknown[]) => {
        const writer = writerContext.getStore()
        const pid = (target as { processID?: number }).processID
        if (writer && pid) {
          current.pids.set(writer, (current.pids.get(writer) ?? new Set()).add(pid))
        }
        const result = (await (target.query as (...given: unknown[]) => Promise<unknown>)(
          ...args,
        )) as { rows?: { taken?: boolean }[] }
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text
        if (writer && text?.includes('pg_try_advisory') && result.rows?.[0]?.taken === false) {
          current.busy.add(writer)
        }
        await after(text)
        return result
      }
    const wrapClient = (client: PoolClient) =>
      new Proxy(client, {
        get(target, property) {
          if (property === 'query') {
            return query(target)
          }
          const value = Reflect.get(target, property, target) as unknown
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    return new Proxy(pool, {
      get(target, property) {
        if (property === 'connect') {
          return async () => wrapClient(await target.connect())
        }
        if (property === 'query') {
          return query(target)
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }

  type State = 'running' | 'idle' | 'queued'

  interface Session {
    job: string
    attempt: string
    /** Lets a running session's blocked turn finish, so it settles. */
    finish?: () => void
    turn?: Promise<unknown>
  }

  /**
   * Runs claims as the worker does, each with its own driver, and keeps a claim's rejection as a
   * rejection, so a claim that loses a deadlock fails the overlap.
   */
  async function pairRunner(pool: Pool, config: Fixture['config']) {
    const root = await mkdtemp(join(tmpdir(), 'lock-pairs-'))
    const drivers = new Map<string, SessionDriver>()
    const deps: SessionRunnerDeps = {
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
      pool,
      config,
      toolUrl: 'http://127.0.0.1:1/unused',
      drivers: {
        'synthetic-session/1': (turn, context) =>
          (drivers.get(context.identity.attemptId) ?? reads)(turn, context),
      },
    }
    return {
      async claim(attemptId: string, driver: SessionDriver) {
        drivers.set(attemptId, driver)
        return String(await runSessionTurn(deps, attemptId, new AbortController().signal))
      },
      dispose: () => rm(root, { recursive: true, force: true }),
    }
  }

  type Runner = Awaited<ReturnType<typeof pairRunner>>

  interface Run {
    fixture: Fixture
    runner: Runner
    api: Pool
    runnerPool: Pool
    batchId: string
  }

  interface Writer {
    name: string
    /** The states in which it acts on a session. */
    acts: State[]
    /** Puts the session where this writer acts, after it reached its state and before any pause. */
    prepare?: (run: Run, session: Session) => Promise<void>
    /** Runs inside its writer context; a running session's settlement is started by `finish`. */
    run: (run: Run, session: Session) => Promise<unknown>
    /**
     * Every outcome an overlap may end in (`outcomeLabel`); anything else, a deadlock, a timeout or
     * any other error, fails the overlap.
     */
    allowed: readonly string[]
  }

  /**
   * A turn that waits until told to finish, so the session stays `running`. Its latch is the
   * overlap's, so cleanup always lets it go, and it stops if its turn is aborted.
   */
  function heldTurn(latches: Latches) {
    const latch = latches.latch()
    let entered!: () => void
    const started = new Promise<void>((resolve) => (entered = resolve))
    const driver: SessionDriver = async (session, context) => {
      entered()
      await latch.wait(context.signal)
      for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
        session.onDelivered(item.seq)
      }
    }
    return { driver, finish: latch.release, started }
  }

  type Latches = ReturnType<typeof testLatches>

  const reads: SessionDriver = async (session) => {
    for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
      session.onDelivered(item.seq)
    }
  }

  const WRITERS: Writer[] = [
    {
      name: 'settlement',
      // `queued` when a message arrived during the turn; `running` when the start sweep took the
      // session, which it can only after its slot was freed, as that writer's setup does.
      allowed: ['finished', 'cancelled', 'interrupted', 'queued', 'running'],
      acts: ['running'],
      run: async (_run, session) => {
        session.finish!()
        return session.turn
      },
    },
    {
      name: 'claim',
      // `queued` when a message arrived during its turn; `interrupted` when held-slot recovery took
      // the turn it started (paused in that turn, past the claim's own transaction).
      allowed: ['finished', 'cancelled', 'queued', 'interrupted'],
      acts: ['queued'],
      run: (run, session) => run.runner.claim(session.attempt, reads),
    },
    {
      name: 'wake',
      allowed: ['queued', 'none'],
      acts: ['idle'],
      run: (run, session) =>
        transaction(run.runnerPool, (client) => queueSessionResume(client, session.job)),
    },
    {
      name: 'start fresh',
      // Its refusals: a session still running or queued, or a revision another writer moved on.
      allowed: ['ok', 'error:session_not_replaceable', 'error:stale_attempt'],
      acts: ['running', 'idle', 'queued'],
      run: async (run, session) =>
        replaceSession(run.api, run.fixture.config, run.batchId, session.job, randomUUID(), {
          expected_capture_revision: await captureRevision(run.fixture, run.batchId),
          expected_revision: await jobRevision(run.fixture, session.job),
          attempt_id: session.attempt,
        }),
    },
    {
      name: 'cancel',
      // Its refusals: a revision another writer moved on, or an attempt already ended.
      allowed: ['ok', 'error:stale_attempt', 'error:attempt_terminal'],
      acts: ['running', 'idle', 'queued'],
      run: async (run, session) =>
        cancelProcessing(run.api, run.fixture.config, run.batchId, session.job, randomUUID(), {
          expected_revision: await jobRevision(run.fixture, session.job),
          attempt_id: session.attempt,
        }),
    },
    {
      name: 'recovery',
      allowed: ['ok'],
      acts: ['running'],
      run: async (run) => {
        const { owner } = await lockAgentSupervisor(run.runnerPool, run.fixture.config)
        try {
          return await recoverHeldCapacity(owner, run.fixture.config)
        } finally {
          owner.release(true)
        }
      },
    },
    {
      name: 'start sweep',
      allowed: ['ok'],
      acts: ['running'],
      // It takes only sessions left running without a slot, as a lost worker's whose slot was freed.
      prepare: async (run, session) => {
        await run.fixture.db.pool.query(
          `UPDATE agent_slot SET attempt_id=NULL, claimed_at=NULL, turn=NULL, turn_child=NULL,
           vm_command=NULL WHERE attempt_id=$1`,
          [session.attempt],
        )
      },
      run: (run) => interruptRunningSessions(run.runnerPool, run.fixture.config),
    },
    {
      name: 'delivery',
      allowed: ['ok'],
      acts: ['running', 'idle', 'queued'],
      run: (run) => deliverInstructions(run.api, run.fixture.config, run.batchId),
    },
    {
      name: 'inbox append',
      allowed: ['ok'],
      acts: ['running', 'idle', 'queued'],
      run: (run, session) =>
        submitSessionInbox(run.api, {
          binding: run.fixture.config,
          batchId: run.batchId,
          lineageId: session.job,
          actorId: run.fixture.config.actorId,
          idempotencyKey: `chat:${randomUUID()}`,
          kind: 'chat',
          payload: { text: 'Check the marking again' },
          attemptId: session.attempt,
        }),
    },
  ]

  /** Brings a fresh session into `state`, outside every writer's context. */
  async function sessionIn(
    fixture: Fixture,
    runner: Runner,
    latches: Latches,
    capture: Awaited<ReturnType<Fixture['seedCapture']>>,
    lot: { id: string },
    state: State,
  ): Promise<Session> {
    const session: Session = await lotSession(fixture, capture, lot, { state: 'queued' })
    if (state === 'queued') {
      return session
    }
    if (state === 'idle') {
      assert.equal(await latches.track(runner.claim(session.attempt, reads)), 'finished')
      // An unread message, so a wake has work.
      await submitSessionInbox(fixture.db.pool, {
        binding: fixture.config,
        batchId: capture.batch.id,
        lineageId: session.job,
        actorId: fixture.config.actorId,
        idempotencyKey: `chat:${randomUUID()}`,
        kind: 'chat',
        payload: { text: 'Look again' },
        attemptId: session.attempt,
      })
      return session
    }
    const held = heldTurn(latches)
    // Started in the settlement's context, so its settlement can be paused once armed; tracked at
    // once, so cleanup drains it whatever fails next.
    session.turn = latches.track(
      writerContext.run(`settlement:${session.attempt}`, () =>
        runner.claim(session.attempt, held.driver),
      ),
    )
    session.finish = held.finish
    // The driver's entry, raced against the claim ending without a turn and a deadline.
    const entry = await within(
      Promise.race([
        held.started.then(() => 'running' as const),
        outcome(session.turn).then((ended) => ({ ended })),
      ]),
      FINISH_MS,
      `setup: claiming ${session.attempt} to start its turn`,
    ).catch((error: unknown) => ({ ended: { ok: false as const, error } }))
    if (entry !== 'running') {
      // Nothing is held then, but drain the claim so the case fails cleanly.
      held.finish()
      await within(outcome(session.turn), FINISH_MS, 'setup: draining the claim').catch(
        () => undefined,
      )
      assert.fail(
        `setup: the claim ended without starting its turn: ${JSON.stringify(entry.ended, (_, value: unknown) => (value instanceof Error ? value.message : value))}`,
      )
    }
    assert.equal(await sessionState(fixture, session.attempt), 'running')
    return session
  }

  /** The state both act in on one session, or none when they only meet on the batch's rows. */
  function sharedState(first: Writer, second: Writer) {
    return first.acts.find((state) => second.acts.includes(state))
  }

  /**
   * An outcome as one word: a claim's or settlement's result, whether a wake queued, `ok` for a
   * writer that returned, and for a rejection its code (an HTTP-style refusal's or SQLSTATE).
   */
  function outcomeLabel(writer: Writer, result: Outcome) {
    if (!result.ok) {
      const error = result.error as { code?: unknown; message?: unknown }
      return `error:${typeof error?.code === 'string' ? error.code : String(error?.message ?? error)}`
    }
    if (writer.name === 'claim' || writer.name === 'settlement') {
      return String(result.value)
    }
    if (writer.name === 'wake') {
      return result.value ? 'queued' : 'none'
    }
    return 'ok'
  }

  /** Outcomes no writer's list allows, each with its overlap; the test fails on any. */
  const unexpected: string[] = []

  function checkOutcome(label: string, writer: Writer, result: Outcome) {
    const outcome = outcomeLabel(writer, result)
    if (!writer.allowed.includes(outcome)) {
      unexpected.push(
        `${label}: ${writer.name} ended ${outcome}${result.ok ? '' : `: ${String(result.error)}`}`,
      )
    }
  }

  /** Whether any of `pids` waits for a lock in this test's database just now. */
  async function waitingOnLock(fixture: Fixture, pids: Iterable<number>) {
    const rows = await fixture.db.pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid = ANY($1::int[])`,
      [[...pids]],
    )
    return rows.rows[0].waiting > 0
  }

  type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown }

  /** Settles with the work's outcome, so a rejection is inspected rather than thrown. */
  function outcome(work: Promise<unknown>): Promise<Outcome> {
    return work.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
  }

  function within<T>(work: Promise<T>, ms: number, what: string) {
    let timer: NodeJS.Timeout | undefined
    return Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} took over ${ms} ms`)), ms)
      }),
    ]).finally(() => clearTimeout(timer))
  }

  /**
   * One overlap: `first` waits after its `at`-th locking statement while `second` runs. Returns
   * false when `first` finished before reaching that statement.
   */
  async function overlap(
    context: {
      fixture: Fixture
      runner: Runner
      api: Pool
      runnerPool: Pool
      current: Watch
    },
    first: Writer,
    second: Writer,
    at: number,
  ) {
    const { fixture, runner, current } = context
    const latches = testLatches()
    let batchId: string | undefined
    let pause: Pause | undefined
    const label = `${first.name} paused at its locking statement ${at}, then ${second.name}`
    // Setup and the overlap share one cleanup, so a failure anywhere still lets every held turn go.
    try {
      const capture = await fixture.seedCapture()
      batchId = capture.batch.id
      const shared = sharedState(first, second)
      const own = await sessionIn(
        fixture,
        runner,
        latches,
        capture,
        capture.packetA,
        shared ?? first.acts[0],
      )
      const other = shared
        ? own
        : await sessionIn(fixture, runner, latches, capture, capture.packetB, second.acts[0])
      // A saved instruction not yet delivered, so delivery appends and locks.
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [batchId, 'Keep the packets apart.', fixture.identity.actor],
      )
      const run: Run = {
        fixture,
        runner,
        api: context.api,
        runnerPool: context.runnerPool,
        batchId,
      }
      await first.prepare?.(run, own)
      await second.prepare?.(run, other)
      const firstContext = first.name === 'settlement' ? `settlement:${own.attempt}` : 'first'
      let onHit!: () => void
      let go!: () => void
      pause = {
        writer: firstContext,
        at,
        seen: 0,
        hit: new Promise<void>((resolve) => (onHit = resolve)),
        onHit: () => onHit(),
        release: new Promise<void>((resolve) => (go = resolve)),
        go: () => go(),
      }
      current.pause = pause
      const firstDone = outcome(
        first.name === 'settlement'
          ? first.run(run, own)
          : writerContext.run('first', () => first.run(run, own)),
      )
      const reached = await within(
        Promise.race([pause.hit.then(() => true), firstDone.then(() => false)]),
        FINISH_MS,
        `${label}: reaching the pause`,
      )
      if (!reached) {
        checkOutcome(label, first, await firstDone)
        return false
      }
      // A settlement runs in the context its turn started in.
      const secondContext = second.name === 'settlement' ? `settlement:${other.attempt}` : 'second'
      current.pids.delete(secondContext)
      current.busy.delete(secondContext)
      const secondDone = outcome(writerContext.run('second', () => second.run(run, other)))
      // The second runs until it finishes, waits on a lock on one of its own connections, or finds
      // the slot lock held; anything else means the overlap wasn't seen, which fails the case.
      let observed = false
      for (let waited = 0; waited < SECOND_ALONE_MS && !observed; waited += 25) {
        const settled = await Promise.race([
          secondDone.then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
        ])
        observed =
          settled ||
          current.busy.has(secondContext) ||
          (await waitingOnLock(fixture, current.pids.get(secondContext) ?? []))
      }
      if (!observed) {
        unexpected.push(
          `${label}: ${second.name} neither finished nor waited for a lock while the first was paused`,
        )
      }
      pause.go()
      const [firstResult, secondResult] = await within(
        Promise.all([firstDone, secondDone]),
        FINISH_MS,
        label,
      )
      checkOutcome(label, first, firstResult)
      checkOutcome(label, second, secondResult)
      return true
    } finally {
      pause?.go()
      current.pause = undefined
      // Every held turn's latch released, then its claim drained (bounded), before the next case.
      await latches.drain()
      if (batchId) {
        // A session a wake queued, or a slot a stopped turn kept, would hold later claims back:
        // archived work holds no place in the queue, and its slots are freed.
        await fixture.db.pool.query('UPDATE capture_batch SET archived=true WHERE id=$1', [batchId])
        await fixture.db.pool.query(
          `UPDATE agent_slot SET attempt_id=NULL, claimed_at=NULL, turn=NULL, turn_child=NULL,
           vm_command=NULL
         WHERE attempt_id IN (SELECT id FROM processing_attempt WHERE batch_id=$1)`,
          [batchId],
        )
      }
    }
  }

  test('every pair of session writers overlaps in both orders without a deadlock or an unbounded wait', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const current = watch()
    const api = pausingPool(fixture.api.pool, current)
    const runnerPool = pausingPool(fixture.runner.pool, current)
    const runner = await pairRunner(runnerPool, fixture.config)
    const tried: string[] = []
    try {
      for (const first of WRITERS.filter((writer) => !ONLY || writer.name === ONLY)) {
        for (const second of WRITERS) {
          if (first === second) {
            continue
          }
          const points = EXHAUSTIVE
            ? Array.from({ length: 64 }, (_, index) => index + 1)
            : SAMPLED_POINTS
          for (const at of points) {
            const reached = await overlap(
              { fixture, runner, api, runnerPool, current },
              first,
              second,
              at,
            )
            if (!reached) {
              break
            }
            tried.push(`${first.name}@${at}/${second.name}`)
          }
        }
      }
    } finally {
      process.stdout.write(`overlaps tried: ${tried.length}\n`)
      await runner.dispose()
      await fixture.dispose()
    }
    assert.deepEqual(unexpected, [], "outcomes outside each writer's list")
    // Every ordered pair overlapped at least once.
    const missing = WRITERS.filter((writer) => !ONLY || writer.name === ONLY).flatMap((first) =>
      WRITERS.filter((second) => second !== first)
        .filter(
          (second) =>
            !tried.some(
              (entry) => entry.startsWith(`${first.name}@`) && entry.endsWith(`/${second.name}`),
            ),
        )
        .map((second) => `${first.name} then ${second.name}`),
    )
    assert.deepEqual(missing, [], 'pairs that never overlapped')
  })

  test('the overlap check fails when the claim loses a deadlock, a writer hits a database timeout, or the second writer arrives late', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const current = watch()
    const api = pausingPool(fixture.api.pool, current)
    const runnerPool = pausingPool(fixture.runner.pool, current)
    const runner = await pairRunner(runnerPool, fixture.config)
    const writer = (name: string) => WRITERS.find((item) => item.name === name)!
    const context = { fixture, runner, api, runnerPool, current }
    const before = unexpected.length
    try {
      // Faults injected where a real one would surface: the claim's slot write and the inbox's
      // insert.
      await fixture.db.pool.query(`
      CREATE FUNCTION test_fault() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        RAISE EXCEPTION 'injected' USING ERRCODE = TG_ARGV[0];
      END $$;
      CREATE TRIGGER test_claim_deadlock BEFORE UPDATE ON agent_slot
        FOR EACH ROW WHEN (NEW.attempt_id IS NOT NULL) EXECUTE FUNCTION test_fault('40P01');`)
      await overlap(context, writer('delivery'), writer('claim'), 1)
      const deadlock = unexpected.slice(before)
      assert.equal(deadlock.length, 1, deadlock.join('\n'))
      assert.match(deadlock[0], /claim ended error:40P01/)
      await fixture.db.pool.query(`
      DROP TRIGGER test_claim_deadlock ON agent_slot;
      CREATE TRIGGER test_inbox_timeout BEFORE INSERT ON agent_session_inbox
        FOR EACH ROW EXECUTE FUNCTION test_fault('57014');`)
      await overlap(context, writer('cancel'), writer('inbox append'), 1)
      const timeout = unexpected.slice(before + 1)
      assert.equal(timeout.length, 1, timeout.join('\n'))
      assert.match(timeout[0], /inbox append ended error:57014/)
      // A second writer that reaches its statements only after the barrier gave up is not counted
      // as an overlap.
      await fixture.db.pool.query('DROP TRIGGER test_inbox_timeout ON agent_session_inbox')
      const append = writer('inbox append')
      const late: Writer = {
        ...append,
        name: 'late append',
        run: async (run, session) => {
          await new Promise((resolve) => setTimeout(resolve, SECOND_ALONE_MS + 1_000))
          return append.run(run, session)
        },
      }
      await overlap(context, writer('cancel'), late, 1)
      const unseen = unexpected.slice(before + 2)
      assert.equal(unseen.length, 1, unseen.join('\n'))
      assert.match(unseen[0], /late append neither finished nor waited for a lock/)
    } finally {
      unexpected.splice(before)
      await runner.dispose()
      await fixture.dispose()
    }
  })
})
