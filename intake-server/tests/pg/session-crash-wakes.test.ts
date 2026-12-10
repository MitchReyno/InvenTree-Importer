import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CRASHED_TURN_LIMIT, READ_LEVEL_HEADER } from '@invimport/contracts'
import type { Pool } from 'pg'
import { processingFixture } from '../support/processing.ts'
import { lotSession } from '../support/sessions.ts'
import { clientLevel } from '../support/client-level.ts'
import { type Fixture } from '../support/lot-pipeline.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { queueSessionResume, type SessionDriver } from '#/agents/session/session-runner.ts'
import { transaction } from '#/db/database.ts'
import {
  generator,
  readContinuation,
  recordingScheduler,
  REPLACEABLE,
  replace,
  type Runner,
  scriptedRunner,
  send,
  sessionState,
} from '../support/continuation.ts'

/** The sweep's page of waiting lineages (`wakePendingSessions`). */
const WAITING_PAGE = 20

/** A turn whose CLI stops, which a host runner settles `interrupted`. */
const crashes: SessionDriver = async () => {
  throw new NativeSessionError('agent_process_failed')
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
    assert.equal(await send(fixture, batchId, session.job, session.attempt), 'accepted')
    const rounds: string[] = []
    for (let round = 0; round < CRASHED_TURN_LIMIT + 2; round += 1) {
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      if (!enqueued.includes(session.attempt)) {
        rounds.push('not woken')
        continue
      }
      rounds.push(await runner.claim(session.attempt, crashes))
    }
    assert.deepEqual(rounds, [
      ...Array.from({ length: CRASHED_TURN_LIMIT }, () => 'interrupted'),
      'not woken',
      'not woken',
    ])
    const failures = await fixture.db.pool.query(
      'SELECT turn_count FROM agent_session_failure WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(failures.rowCount, CRASHED_TURN_LIMIT)
    assert.deepEqual(
      await readContinuation(fixture, batchId, session.job, session.attempt, 'crash-looped'),
      { action: 'fresh', needs: [], stopped: 'crashed' },
    )
    // A tab from read level 1 doesn't list `crashed`; it gets `failed`, and nothing else differs.
    const levelOne = { ...clientLevel, [READ_LEVEL_HEADER]: '1' }
    const reads = [
      `/agent-sessions?batch_id=${batchId}`,
      `/batches/${batchId}/processing`,
      `/batches/${batchId}/processing/${session.job}/history?attempt_id=${session.attempt}`,
    ]
    for (const path of reads) {
      const current = JSON.stringify((await fixture.http(path)).value)
      const older = await fixture.http(path, undefined, undefined, levelOne)
      assert.equal(older.status, 200, path)
      assert.ok(current.includes('"stopped":"crashed"'), `${path} names the crash limit`)
      assert.equal(
        JSON.stringify(older.value),
        current.replaceAll('"stopped":"crashed"', '"stopped":"failed"'),
        `${path} at level 1`,
      )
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
    // Start fresh continues it, and its first turn reads both messages.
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
    assert.equal(read, 2)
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

type Turn = 'crash' | 'finish'
type Landing = 'nothing' | 'message' | 'fresh'
type Step =
  | { event: 'message' }
  | { event: 'sweep'; landing: Landing; turn: Turn }
  | { event: 'fresh'; turn: Turn }

const RESUMABLE = new Set(['waiting_input', 'finished', 'interrupted'])

/** Runs the sweep on a pool whose first transaction waits for `landing`, then the sweep's write. */
function landingBeforeFirstWrite(pool: Pool, landing: () => Promise<void>) {
  let landed = false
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
          await land()
          return target.connect()
        }
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  // A sweep with nothing to write never connects; the event then lands after it.
  return { pool: wrapped, land }
}

interface Tracked {
  batchId: string
  job: string
  attempt: string
  /** The model's count of consecutive crashed turns of the current attempt. */
  run: number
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

/** Consecutive turns, counted down from the latest, that each kept a failure. */
async function storedRun(fixture: Fixture, attemptId: string, turns: number) {
  const rows = await fixture.db.pool.query<{ turn: string }>(
    'SELECT turn_count::text AS turn FROM agent_session_failure WHERE attempt_id=$1',
    [attemptId],
  )
  const failed = new Set(rows.rows.map((row) => Number(row.turn)))
  let run = 0
  while (run < turns && failed.has(turns - run)) {
    run += 1
  }
  return run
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
  return true
}

/** The first turn of a fresh attempt, which its command workflow claims, not the sweep. */
async function firstTurn(fixture: Fixture, runner: Runner, tracked: Tracked, turn: Turn) {
  const settled = await runner.claim(tracked.attempt, turn === 'crash' ? crashes : finishes)
  settleModel(tracked, turn, settled)
  if (turn === 'finish') {
    assert.equal(await pendingItems(fixture, tracked.job), 0, 'the fresh turn read every message')
  }
}

function settleModel(tracked: Tracked, turn: Turn, settled: string) {
  assert.equal(settled, turn === 'crash' ? 'interrupted' : 'finished', `a ${turn} turn settles`)
  tracked.run = turn === 'crash' ? tracked.run + 1 : 0
}

async function checkInvariants(fixture: Fixture, tracked: Tracked, label: string) {
  const { state, turns } = await sessionRow(fixture, tracked.attempt)
  assert.equal(await storedRun(fixture, tracked.attempt, turns), tracked.run, `${label}: the run`)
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
      : { action: pending > 0 || state === 'queued' ? 'queued' : 'message', needs: [] }
  assert.deepEqual(
    await readContinuation(fixture, tracked.batchId, tracked.job, tracked.attempt, label),
    expected,
    `${label}: the continuation (${state}, ${pending} pending)`,
  )
}

function nextStep(random: ReturnType<typeof generator>): Step {
  const turn = random.pick(['crash', 'crash', 'crash', 'finish'] as const)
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
  const landing = random.pick(['nothing', 'message', 'message', 'message', 'fresh'] as const)
  return { event: 'sweep', landing, turn }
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
  if (woke) {
    assert.equal(after, true, 'the sweep woke only a session its gates wake')
  }
  if (before && after) {
    assert.equal(woke, true, 'the sweep woke a session its gates wake')
  }
  if (woke) {
    settleModel(
      tracked,
      step.turn,
      await runner.claim(swept, step.turn === 'crash' ? crashes : finishes),
    )
  }
}

test(`crash, wake, message and Start fresh sequences keep the crash limit (seed ${SEQUENCE_SEED}, ${SEQUENCES} sequences of ${SEQUENCE_STEPS})`, async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  const runner = await scriptedRunner({
    pool: fixture.runner.pool,
    config: fixture.config,
    toolUrl: 'http://127.0.0.1:1/unused',
  })
  const random = generator(SEQUENCE_SEED)
  const seen = { limited: 0, fresh: 0, landed: 0, refusedAtLimit: 0 }
  try {
    for (let sequence = 0; sequence < SEQUENCES; sequence += 1) {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const tracked: Tracked = {
        batchId: capture.batch.id,
        job: session.job,
        attempt: session.attempt,
        run: 0,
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
  } finally {
    await runner.dispose()
    await fixture.dispose()
  }
})
