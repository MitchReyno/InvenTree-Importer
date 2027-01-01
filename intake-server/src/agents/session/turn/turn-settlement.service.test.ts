import { assert, describe, expect, test } from 'vitest'
import { NativeSessionError, VmWorkerLost } from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  SessionCapacityUnavailable,
  SessionResumeUnavailable,
} from '#/agents/session/session-adapters.ts'
import {
  classifyTurnEnd,
  crashedTurnsAfter,
  MAX_STARTUP_RETRIES,
  settlementPath,
  turnRetention,
  type RetentionPath,
  type SettlementPath,
  type SettlingTurnEnd,
  type TurnSignals,
} from './turn-settlement.service.ts'

describe('turn-settlement', () => {
  const RUNNING: TurnSignals = { expired: false, shutdown: false, stopped: false }
  const CANCELLED: TurnSignals = { ...RUNNING, stopped: true }
  const EXPIRED: TurnSignals = { ...RUNNING, expired: true, stopped: true }
  const SHUTDOWN: TurnSignals = { ...RUNNING, shutdown: true, stopped: true }
  const BOTH: TurnSignals = { expired: true, shutdown: true, stopped: true }

  const refused = new NativeSessionError('agent_tool_refused')
  const timedOut = new NativeSessionError('agent_turn_failed', {
    cause: new NativeSessionError('agent_admission_timeout'),
  })

  /** The code a turn's diagnostic would describe. */
  function codeOf(end: ReturnType<typeof classifyTurnEnd>) {
    const error = end.failure?.error
    return error instanceof NativeSessionError ? error.code : error
  }

  for (const [name, error, signals, kind, next, code] of [
    ['a refusal', refused, RUNNING, 'ran', 'failed', 'agent_tool_refused'],
    [
      'a crash',
      new NativeSessionError('agent_process_failed'),
      RUNNING,
      'ran',
      'interrupted',
      'agent_process_failed',
    ],
    [
      'a refused delivery',
      new NativeSessionError('agent_delivery_failed'),
      RUNNING,
      'ran',
      'interrupted',
      'agent_delivery_failed',
    ],
    [
      'a missing login',
      new NativeSessionError('agent_login_required'),
      RUNNING,
      'ran',
      'waiting_for_login',
      'agent_login_required',
    ],
    ['a cancellation', refused, CANCELLED, 'ran', 'interrupted', 'agent_cancelled'],
    ['the deadline', refused, EXPIRED, 'ran', 'failed', 'agent_timeout'],
    ['a shutdown', refused, SHUTDOWN, 'ran', 'interrupted', 'agent_worker_interrupted'],
    [
      'a shutdown past the deadline',
      refused,
      BOTH,
      'ran',
      'interrupted',
      'agent_worker_interrupted',
    ],
    ['no free runner', new SessionCapacityUnavailable(), RUNNING, 'unstarted', 'queued', undefined],
    [
      'no free runner once cancelled',
      new SessionCapacityUnavailable(),
      CANCELLED,
      'ran',
      'interrupted',
      'agent_cancelled',
    ],
    ['a startup timeout', timedOut, RUNNING, 'startupTimeout', 'failed', 'agent_admission_timeout'],
    [
      'a crash caused by a startup timeout',
      new NativeSessionError('agent_process_failed', {
        cause: new NativeSessionError('agent_admission_timeout'),
      }),
      RUNNING,
      'startupTimeout',
      'interrupted',
      'agent_admission_timeout',
    ],
    [
      'a startup timeout once cancelled',
      timedOut,
      CANCELLED,
      'ran',
      'interrupted',
      'agent_cancelled',
    ],
  ] as const) {
    test(`a turn ended by ${name} is classified as ${kind}, asking for ${next}`, () => {
      const end = classifyTurnEnd(error, signals)
      assert.ok(end.kind !== 'reapPending')
      assert.deepEqual([end.kind, end.next, codeOf(end)], [kind, next, code])
    })
  }

  test('a turn stopped because its state could not be read keeps that error as its cause', () => {
    const error = new Error('permission denied')
    const end = classifyTurnEnd(refused, { ...CANCELLED, unreadable: { error } })
    assert.strictEqual(codeOf(end), 'agent_cancelled')
    assert.strictEqual((end.failure?.error as Error).cause, error)
    assert.isUndefined((classifyTurnEnd(refused, CANCELLED).failure?.error as Error).cause)
  })

  test('only a turn that crashed by itself counts, and one that was stopped keeps the count', () => {
    const crash = new NativeSessionError('agent_process_failed')
    const undelivered = new NativeSessionError('agent_delivery_failed')
    const crashedAtStartup = new NativeSessionError('agent_process_failed', {
      cause: new NativeSessionError('agent_admission_timeout'),
    })

    const after = (error: unknown, signals: TurnSignals) => {
      const end = classifyTurnEnd(error, signals)
      assert.ok(end.kind !== 'reapPending')
      return crashedTurnsAfter(end, 2)
    }

    // The VM guest was stopped for what the turn sent, as the coordinator reports it.
    const refusedFrame = new NativeSessionError('agent_process_failed', {
      cause: new NativeSessionError('agent_protocol_invalid'),
    })

    for (const error of [crash, undelivered, crashedAtStartup, refusedFrame]) {
      assert.strictEqual(after(error, RUNNING), 3)
      assert.strictEqual(after(error, SHUTDOWN), 2)
      assert.strictEqual(after(error, CANCELLED), 2)
    }
    assert.strictEqual(after(new VmWorkerLost(), RUNNING), 2)
    assert.strictEqual(after(refused, RUNNING), 0)
    assert.strictEqual(crashedTurnsAfter({ kind: 'ran', next: 'finished' }, 2), 0)
  })

  test('a session that cannot be resumed says so, whatever else stopped the turn', () => {
    const error = new SessionResumeUnavailable()
    for (const signals of [RUNNING, CANCELLED, EXPIRED, SHUTDOWN]) {
      expect(classifyTurnEnd(error, signals)).toMatchObject({
        kind: 'ran',
        next: 'resume_unavailable',
      })
    }
  })

  test('an error that is no session failure is kept for the diagnostic as thrown', () => {
    for (const error of [new Error('unexpected'), undefined]) {
      const end = classifyTurnEnd(error, RUNNING)
      assert.deepEqual(end, { kind: 'ran', next: 'failed', failure: { error } })
    }
  })

  test('an unconfirmed reap is pending whatever stopped the turn, and keeps what cut it short', () => {
    const interruption = new NativeSessionError('agent_frame_capacity')
    for (const signals of [RUNNING, BOTH]) {
      const end = classifyTurnEnd(new ResearchReapPendingError({ interruption }), signals)
      assert.strictEqual(end.kind, 'reapPending')
      assert.strictEqual(codeOf(end), 'agent_reap_pending')
      assert.strictEqual((end.failure!.error as Error).cause, interruption)
    }
  })

  const UNSTARTED: SettlingTurnEnd = { kind: 'unstarted', next: 'queued' }
  const TIMEOUT: SettlingTurnEnd = {
    kind: 'startupTimeout',
    next: 'failed',
    failure: { error: timedOut },
  }
  const RAN: SettlingTurnEnd = { kind: 'ran', next: 'finished' }
  const SETTLED: SettlementPath = { kind: 'settled', cancelledStartup: false }

  test('a stale turn settles nothing, however it ended', () => {
    for (const end of [UNSTARTED, TIMEOUT, RAN]) {
      assert.deepEqual(settlementPath(end, { stale: true }), { kind: 'stale' })
    }
  })

  test('a live turn that never started goes back to the queue until its retries are spent', () => {
    const live = { stale: false, live: true } as const
    assert.deepEqual(settlementPath(UNSTARTED, { ...live, startupTimeouts: 9 }), {
      kind: 'requeueUnstarted',
    })
    for (let startupTimeouts = 0; startupTimeouts < MAX_STARTUP_RETRIES; startupTimeouts += 1) {
      assert.deepEqual(settlementPath(TIMEOUT, { ...live, startupTimeouts }), {
        kind: 'requeueStartupTimeout',
        startupTimeouts: startupTimeouts + 1,
      })
    }
    const spent = settlementPath(TIMEOUT, { ...live, startupTimeouts: MAX_STARTUP_RETRIES })
    assert.deepEqual(spent, SETTLED)
    assert.deepEqual(settlementPath(RAN, { ...live, startupTimeouts: 0 }), SETTLED)
  })

  test('a turn whose attempt is no longer live settles, dropping only a startup timeout', () => {
    const facts = { stale: false, live: false, startupTimeouts: 0 } as const
    assert.deepEqual(settlementPath(UNSTARTED, facts), SETTLED)
    assert.deepEqual(settlementPath(RAN, facts), SETTLED)
    assert.deepEqual(settlementPath(TIMEOUT, facts), { kind: 'settled', cancelledStartup: true })
  })

  for (const [path, failure, rawOutput] of [
    [{ kind: 'requeueUnstarted' }, false, false],
    [{ kind: 'requeueStartupTimeout', startupTimeouts: 1 }, false, true],
    [{ kind: 'reapPending' }, true, false],
    [{ kind: 'settled', cancelledStartup: false }, true, true],
    [{ kind: 'settled', cancelledStartup: true }, false, true],
    [{ kind: 'interrupted' }, true, false],
    [{ kind: 'stale' }, false, false],
  ] as const satisfies readonly (readonly [RetentionPath, boolean, boolean])[]) {
    test(`${JSON.stringify(path)} keeps failure ${failure} and raw output ${rawOutput}`, () => {
      assert.deepEqual(turnRetention(path), { failure, rawOutput })
    })
  }
})
