import { testId } from '@invimport/contracts/testing'
import { deferred } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { setImmediate } from 'node:timers/promises'
import { assert, describe, expect, test } from 'vitest'
import { SupervisorLockLostError } from '#/agents/supervisor-fence.service.ts'
import { manualClock, useClock, withClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { drivingTurns } from './driving-turns.ts'
import {
  SET_ASIDE_MS,
  sessionStarts,
  START_SCAN_LIMIT,
  type StartSteps,
} from './session-starts.service.ts'
import type { TurnClaim } from './turn/turn-claim.service.ts'

/** What stops a queued session from starting, until something changes it. */
type Trouble = 'none' | 'held' | 'broken' | 'locked' | 'busy'

interface Session {
  attemptId: string
  lead: boolean
  state: 'queued' | 'running' | 'finished' | 'cancelled'
  queuedSince: Date
  turnCount: bigint
  paused: boolean
  trouble: Trouble
  /** Ends the turn it is running. */
  end?: (ending: Ending) => void
}

type Ending = 'finish' | 'requeue' | 'throw'

/** As the `pg` driver reports a statement over its timeout (`isBriefDatabaseFailure`). */
const statementTimeout = () => Object.assign(new Error('canceling statement'), { code: '57014' })

/**
 * The queue and its claims, as the worker's own steps treat them:
 * - `read` gives queued sessions that aren't paused or set aside, in the order of `claimOrder`, up
 *   to the limit (`selectStartableSessions`, `session-starts.repository.ts`).
 * - `claim` reads the session again (`claimTurn`, `turn/turn-claim.service.ts`). A cancelled one is
 *   settled, a paused one and one Match holds stay queued, and damaged input throws. It takes a
 *   slot only after those, and without a free one gives undefined. A started turn is counted.
 * - a turn put back before it ran (`requeueUnstartedTurn`, `session-runner.service.ts`) is queued
 *   anew with the count it had before its claim.
 */
function world(limit: number) {
  const sessions: Session[] = []
  const time = { queued: 0 }
  const state = {
    limit,
    /** Runs before each claim's transaction, where another process's change can land. */
    beforeClaim: null as (() => void) | null,
    databaseDown: false,
    claims: [] as {
      session: Session
      queuedSince: number
      turnCount: bigint
      at: number
      outcome: string
    }[],
  }
  const running = () => sessions.filter((session) => session.state === 'running')
  const order = (a: Session, b: Session) =>
    Number(b.lead) - Number(a.lead) ||
    a.queuedSince.getTime() - b.queuedSince.getTime() ||
    a.attemptId.localeCompare(b.attemptId)
  const queue = (session: Session) => {
    session.state = 'queued'
    session.queuedSince = new Date((time.queued += 1))
  }

  const add = (options: Partial<Pick<Session, 'lead' | 'trouble' | 'paused'>> = {}) => {
    const session: Session = {
      attemptId: testId('a', sessions.length + 1),
      lead: false,
      state: 'queued',
      queuedSince: new Date(0),
      turnCount: 0n,
      paused: false,
      trouble: 'none',
      ...options,
    }
    queue(session)
    sessions.push(session)
    return session
  }

  const clock = manualClock()
  const turns = drivingTurns()
  const worker = new AbortController()

  function claimed(session: Session): TurnClaim {
    if (state.databaseDown || session.trouble === 'locked') {
      throw statementTimeout()
    }
    if (session.state === 'cancelled') {
      return 'cancelled'
    }
    if (session.state !== 'queued') {
      throw new Error('session_not_queued')
    }
    if (session.paused) {
      return 'paused'
    }
    if (session.trouble === 'held') {
      return 'waiting'
    }
    if (session.trouble === 'broken') {
      throw new Error('agent_input_invalid')
    }
    if (running().length >= state.limit) {
      return undefined
    }
    assert.isTrue(turns.drivingAttemptIds().has(session.attemptId), 'claimed before it is tracked')
    session.state = 'running'
    session.turnCount += 1n
    return { turnCount: session.turnCount } as TurnClaim
  }

  const steps: StartSteps = {
    async read(aside) {
      if (state.databaseDown) {
        throw statementTimeout()
      }
      const skipped = new Set(
        aside.map((each) => `${each.attemptId}@${each.queuedSince.getTime()}`),
      )
      return sessions
        .filter(
          (session) =>
            session.state === 'queued' &&
            !session.paused &&
            !skipped.has(`${session.attemptId}@${session.queuedSince.getTime()}`),
        )
        .sort(order)
        .slice(0, START_SCAN_LIMIT)
        .map(({ attemptId, queuedSince, turnCount }) => ({ attemptId, queuedSince, turnCount }))
    },
    async claim({ attemptId }) {
      state.beforeClaim?.()
      await setImmediate()
      const session = sessions.find((each) => each.attemptId === attemptId)!
      const record = {
        session,
        queuedSince: session.queuedSince.getTime(),
        turnCount: session.turnCount,
        at: clock.clock.now(),
        outcome: 'threw',
      }
      state.claims.push(record)
      const result = claimed(session)
      record.outcome = result === undefined ? 'full' : typeof result === 'string' ? result : 'turn'
      return result
    },
    async drive(attemptId, claim) {
      const result = await claim
      if (typeof result !== 'object') {
        return 'queued'
      }
      const session = sessions.find((each) => each.attemptId === attemptId)!
      if (session.trouble === 'busy') {
        session.turnCount -= 1n
        queue(session)
        return 'queued'
      }
      const ending = deferred<Ending>()
      session.end = ending.resolve
      const how = await ending.promise
      session.end = undefined
      if (how === 'requeue') {
        queue(session)
      } else if (session.state === 'running') {
        session.state = 'finished'
      }
      if (how === 'throw') {
        throw new Error('turn_lost')
      }
      return 'finished'
    },
  }
  const starts = sessionStarts(steps, turns, worker.signal)
  return { add, clock, queue, running, sessions, starts, state, turns, worker }
}

describe('session-starts', () => {
  const ids = (sessions: readonly Session[]) => sessions.map((session) => session.attemptId)

  test('sessions start in order until no slot is free, and a freed slot goes to the next', async (t) => {
    const { add, clock, running, starts } = world(2)
    useClock(t, clock.clock)
    const [first, second, third] = [add(), add(), add()]
    const lead = add({ lead: true })

    await starts.pass()
    assert.sameMembers(ids(running()), ids([lead, first]))

    first.end!('finish')
    await setImmediate()
    await starts.pass()
    assert.sameMembers(ids(running()), ids([lead, second]))
    assert.strictEqual(third.state, 'queued')
  })

  test('with one slot, a session that can’t start leaves it to the next', async (t) => {
    captureLogs(t)
    for (const trouble of ['held', 'broken'] as const) {
      const { add, clock, running, starts, state } = world(1)
      await withClock(clock.clock, async () => {
        const stuck = add({ trouble })
        const next = add()

        await starts.pass()
        assert.deepEqual(ids(running()), ids([next]), trouble)
        assert.deepEqual(
          starts.aside().map((entry) => entry.attemptId),
          ids([stuck]),
        )

        await starts.pass()
        const tries = () => state.claims.filter(({ session }) => session === stuck).length
        assert.strictEqual(tries(), 1, 'it waits its minute')
        clock.advance(SET_ASIDE_MS)
        await starts.pass()
        assert.strictEqual(tries(), 2)
      })
    }
  })

  test('one queued again is tried at once', async (t) => {
    const { add, clock, queue, running, starts } = world(1)
    useClock(t, clock.clock)
    const held = add({ trouble: 'held' })
    await starts.pass()

    held.trouble = 'none'
    queue(held)
    await starts.pass()

    assert.deepEqual(ids(running()), ids([held]))
  })

  test('one paused after it was read starts as soon as it is resumed', async (t) => {
    const { add, clock, running, starts, state } = world(1)
    useClock(t, clock.clock)
    const session = add()
    state.beforeClaim = () => {
      session.paused = true
    }
    await starts.pass()
    assert.deepEqual(starts.aside(), [])

    state.beforeClaim = null
    session.paused = false
    await starts.pass()

    assert.deepEqual(ids(running()), ids([session]))
  })

  test('a turn put back before it ran is not claimed again for a minute', async (t) => {
    const { add, clock, running, starts, state } = world(1)
    useClock(t, clock.clock)
    const busy = add({ trouble: 'busy' })

    for (let pass = 0; pass < 3; pass += 1) {
      await starts.pass()
      await setImmediate()
    }
    assert.strictEqual(state.claims.length, 1)

    busy.trouble = 'none'
    clock.advance(SET_ASIDE_MS)
    await starts.pass()
    assert.deepEqual(ids(running()), ids([busy]))
  })

  test('a brief database failure ends the pass and sets nobody aside', async (t) => {
    const logs = captureLogs(t)
    const { add, clock, running, starts, state } = world(3)
    useClock(t, clock.clock)
    const sessions = [add(), add()]
    state.beforeClaim = () => {
      state.databaseDown = true
    }
    await starts.pass()
    assert.strictEqual(state.claims.length, 1)
    assert.deepEqual(starts.aside(), [])

    state.beforeClaim = null
    await expect(starts.pass()).rejects.toMatchObject({ code: '57014' })
    state.databaseDown = false
    await starts.pass()
    assert.deepEqual(ids(running()), ids(sessions))
    sessions[0].end!('finish')
    await setImmediate()
    assert.deepEqual(
      logs.records.map((record) => record.event),
      ['session_start_retrying', 'session_start_recovered'],
    )
  })

  test('a session whose own row stays locked holds the others back for one pass only', async (t) => {
    captureLogs(t)
    const { add, clock, running, starts } = world(1)
    useClock(t, clock.clock)
    add({ trouble: 'locked' })
    const next = add()

    await starts.pass()
    await starts.pass()
    await starts.pass()

    assert.deepEqual(ids(running()), ids([next]))
  })

  test('a lost supervisor lock reaches the loop, and a turn that throws is only logged', async (t) => {
    const logs = captureLogs(t)
    const { add, clock, starts } = world(1)
    useClock(t, clock.clock)
    const session = add()
    await starts.pass()
    session.end!('throw')
    await setImmediate()
    assert.deepInclude(logs.records[0], {
      event: 'session_start_retrying',
      attempt_id: session.attemptId,
      step: 'turn',
    })

    const lost = sessionStarts(
      {
        read: async () => [
          { attemptId: session.attemptId, queuedSince: new Date(0), turnCount: 0n },
        ],
        claim: () => Promise.reject(new SupervisorLockLostError()),
        drive: async (_attemptId, claim) => claim,
      },
      drivingTurns(),
      new AbortController().signal,
    )
    await expect(lost.pass()).rejects.toBeInstanceOf(SupervisorLockLostError)
  })

  test('a session queued again isn’t claimed until its last turn has cleaned up', async (t) => {
    useClock(t, manualClock().clock)
    const cleanedUp = deferred<void>()
    let turnCount = 0n
    const starts = sessionStarts(
      {
        // Each turn is counted and queues its session again before it ends.
        read: async () => [
          { attemptId: testId('a', 1), queuedSince: new Date(Number(turnCount)), turnCount },
        ],
        claim: async () => ({ turnCount: (turnCount += 1n) }) as TurnClaim,
        drive: async (_attemptId, claim) => {
          await claim
          await cleanedUp.promise
        },
      },
      drivingTurns(),
      new AbortController().signal,
    )

    await starts.pass()
    await starts.pass()
    assert.strictEqual(turnCount, 1n)

    cleanedUp.resolve()
    await setImmediate()
    await starts.pass()
    assert.strictEqual(turnCount, 2n)
  })

  test('no claim starts once shutdown has begun', async (t) => {
    const { add, clock, starts, state, worker } = world(3)
    useClock(t, clock.clock)
    add()
    add()
    state.beforeClaim = () => worker.abort()

    await starts.pass()

    assert.strictEqual(state.claims.length, 1)
  })

  /** What happens to the queue around the worker, at any point. */
  const event = fc.oneof(
    fc.record({
      kind: fc.constant('queue' as const),
      lead: fc.boolean(),
      trouble: fc.constantFrom<Trouble>('none', 'none', 'held', 'broken', 'locked', 'busy'),
    }),
    fc.record({
      kind: fc.constantFrom('pause', 'resume', 'cancel', 'answer', 'mend'),
      at: fc.nat(20),
    }),
    fc.record({
      kind: fc.constant('end' as const),
      at: fc.nat(20),
      ending: fc.constantFrom<Ending>('finish', 'requeue', 'throw'),
    }),
    fc.record({ kind: fc.constant('limit' as const), limit: fc.integer({ min: 1, max: 4 }) }),
    fc.record({ kind: fc.constant('database' as const), down: fc.boolean() }),
    fc.record({ kind: fc.constant('wait' as const), ms: fc.constantFrom(500, 5_000, 60_000) }),
  )
  const turnOfEvents = fc.record({
    before: fc.array(event, { maxLength: 3 }),
    /** One entry for each claim of the pass, landing before it commits. */
    between: fc.array(fc.array(event, { maxLength: 2 }), { maxLength: 4 }),
  })

  test('whatever happens around a pass, slots and order hold and nothing waits for ever', async (t) => {
    captureLogs(t)
    await check(
      'intake/session-starts',
      'passes',
      [fc.array(turnOfEvents, { minLength: 1, maxLength: 12 })],
      async (rounds) => {
        const at = world(2)
        await withClock(at.clock.clock, async () => {
          const pick = (index: number) => at.sessions[index % Math.max(1, at.sessions.length)]
          const apply = (step: (typeof rounds)[number]['before'][number]) => {
            switch (step.kind) {
              case 'queue':
                at.add(step)
                return
              case 'limit':
                at.state.limit = step.limit
                return
              case 'database':
                at.state.databaseDown = step.down
                return
              case 'wait':
                at.clock.advance(step.ms)
                return
              case 'end':
                pick(step.at)?.end?.(step.ending)
                return
            }
            const session = pick(step.at)
            if (!session) {
              return
            }
            if (step.kind === 'pause' || step.kind === 'resume') {
              session.paused = step.kind === 'pause'
            } else if (step.kind === 'mend') {
              session.trouble = 'none'
            } else if (step.kind === 'cancel' && session.state === 'queued') {
              session.state = 'cancelled'
            } else if (step.kind === 'answer' && session.state === 'finished') {
              at.queue(session)
            }
          }

          /** One pass, checked against what it was given. */
          const pass = async (between: (typeof rounds)[number]['between']) => {
            const from = at.state.claims.length
            let claim = 0
            at.state.beforeClaim = () => between[claim++]?.forEach(apply)
            await at.starts.pass().catch((error: { code?: string }) => {
              assert.strictEqual(error.code, '57014', String(error))
            })
            at.state.beforeClaim = null
            await setImmediate()
            const made = at.state.claims.slice(from)
            const full = made.findIndex(({ outcome }) => outcome === 'full')
            assert.isTrue(full === -1 || full === made.length - 1, 'a claim followed a full one')
          }

          for (const { before, between } of rounds) {
            before.forEach(apply)
            await setImmediate()
            await pass(between)
          }

          // A session that couldn't start, or was put back, is claimed again only after its minute.
          const { claims } = at.state
          claims.forEach((claim, index) => {
            const later = claims
              .slice(index + 1)
              .find(
                (next) =>
                  next.session === claim.session &&
                  next.at - claim.at < SET_ASIDE_MS &&
                  (claim.outcome === 'waiting'
                    ? next.queuedSince === claim.queuedSince
                    : next.turnCount === claim.turnCount),
              )
            assert.isFalse(
              ['waiting', 'turn'].includes(claim.outcome) && later !== undefined,
              `${claim.session.attemptId} was tried again within its minute`,
            )
          })

          // Once the trouble ends, every session that may run does.
          at.state.databaseDown = false
          at.state.limit = Math.max(1, at.state.limit)
          const due = at.sessions.filter((session) => session.state === 'queued')
          for (const session of due) {
            session.trouble = 'none'
            session.paused = false
          }
          const started = new Set<Session>()
          for (let round = 0; round <= at.sessions.length + 2; round += 1) {
            at.running().forEach((session) => session.end?.('finish'))
            await setImmediate()
            at.clock.advance(SET_ASIDE_MS)
            await pass([])
            assert.isAtMost(at.running().length, Math.max(at.state.limit, 1))
            at.running().forEach((session) => started.add(session))
          }
          for (const session of due) {
            assert.isTrue(started.has(session), `${session.attemptId} never started`)
          }
        })
      },
    )
  })
})
