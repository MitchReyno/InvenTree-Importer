import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { NativeSessionError, providerError } from '#/agents/failures/failure-model.ts'
import { ClaudeEndedBeforeAdmission } from '#/agents/session/claude-session-admission.ts'
import { deliveryLoop } from '#/agents/session/session-adapters.ts'
import {
  deliveryFailureHandler,
  SessionResumeUnavailable,
  TurnEnding,
  turnError as turnResult,
  type TurnEndFacts,
  type TurnFailureSource,
} from '#/agents/session/turn-error.ts'
import { executedTuples, runs, deferred } from '@invimport/test-kit'

useSystemClock()

describe('turn-error', () => {
  const failure = (code: string) => new NativeSessionError(code)

  /** Stands for a successful turn, so no failure value can be mistaken for one. */
  const SUCCESS = Symbol('success')

  /** The turn's failure, or `SUCCESS`. */
  function turnError(ending: TurnEnding, facts: TurnEndFacts): unknown {
    const result = turnResult(ending, facts)
    return result.ok ? SUCCESS : result.error
  }
  const codeOf = (error: unknown) => (error instanceof NativeSessionError ? error.code : error)

  /** What each adapter passes once its child is reaped: Codex never has the resume or memory fact. */
  const FACTS: Record<'claude' | 'codex', TurnEndFacts> = {
    claude: { resumeBeforeInit: false, killedForMemory: false },
    codex: { resumeBeforeInit: false, killedForMemory: false },
  }

  interface Step {
    record?: [TurnFailureSource, unknown]
    succeed?: true
    lateDelivery?: true
    refusedWrite?: true
  }

  function ending(...steps: Step[]) {
    const result = new TurnEnding()
    for (const step of steps) {
      if (step.record) {
        result.record(...step.record)
      }
      if (step.succeed) {
        result.succeed()
      }
      if (step.lateDelivery) {
        result.noteLateDelivery()
      }
      if (step.refusedWrite) {
        result.noteRefusedWrite()
      }
    }
    return result
  }

  test('the first record wins and later records are ignored', () => {
    const first = failure('agent_frame_capacity')
    const turn = ending(
      { record: ['child', first] },
      { record: ['delivery', new Error('inbox_unavailable')] },
      { record: ['provider', failure('agent_tool_refused')] },
      { record: ['body', failure('agent_result_missing')] },
    )
    assert.deepEqual(turn.first, { source: 'child', error: first })
  })

  for (const provider of ['claude', 'codex'] as const) {
    const facts = FACTS[provider]

    test(`${provider}: row 1, a success with nothing recorded has no failure, late delivery or refused write aside`, () => {
      assert.strictEqual(turnError(ending({ succeed: true }), facts), SUCCESS)
      assert.strictEqual(
        turnError(ending({ succeed: true }, { lateDelivery: true }), facts),
        SUCCESS,
      )
      assert.strictEqual(
        turnError(ending({ succeed: true }, { refusedWrite: true }), facts),
        SUCCESS,
      )
    })

    test(`${provider}: row 2, the provider's failure keeps its provider error`, () => {
      const failed = new NativeSessionError('agent_turn_failed', {
        providerError: providerError('claude', { kind: 'overloaded' }),
      })
      const result = turnError(
        ending(
          { record: ['provider', failed] },
          { record: ['delivery', new Error('inbox_unavailable')] },
        ),
        facts,
      )
      assert.strictEqual(result, failed)
    })

    test(`${provider}: a success never turns a failure recorded after it into success`, () => {
      const refused = failure('agent_tool_refused')
      const result = turnError(
        ending({ succeed: true }, { lateDelivery: true }, { record: ['provider', refused] }),
        facts,
      )
      assert.strictEqual(result, refused)
    })

    test(`${provider}: row 3, a delivery recorded first is agent_delivery_failed whatever the body threw after`, () => {
      const result = turnError(
        ending(
          { record: ['delivery', new Error('inbox_unavailable')] },
          { record: ['child', failure('agent_cancelled')] },
          { record: ['body', failure('agent_result_missing')] },
        ),
        facts,
      )
      assert.strictEqual(codeOf(result), 'agent_delivery_failed')
    })

    test(`${provider}: row 4, the CLI's input closed by a refused delivery write is agent_delivery_failed`, () => {
      const result = turnError(
        ending({ refusedWrite: true }, { record: ['child', failure('agent_input_closed')] }),
        facts,
      )
      assert.strictEqual(codeOf(result), 'agent_delivery_failed')
      // Also when the refusal is known only after the child's failure was recorded.
      const later = turnError(
        ending({ record: ['child', failure('agent_input_closed')] }, { refusedWrite: true }),
        facts,
      )
      assert.strictEqual(codeOf(later), 'agent_delivery_failed')
    })

    test(`${provider}: row 5, any other child failure is the child's`, () => {
      const capacity = failure('agent_frame_capacity')
      assert.strictEqual(
        turnError(ending({ refusedWrite: true }, { record: ['child', capacity] }), facts),
        capacity,
      )
      // A closed input with no refused write stays a closed input.
      const closed = failure('agent_input_closed')
      assert.strictEqual(turnError(ending({ record: ['child', closed] }), facts), closed)
    })

    test(`${provider}: row 6, the body's error is kept over a delivery that fails after it`, () => {
      const missing = failure('agent_result_missing')
      const result = turnError(
        ending(
          { record: ['body', missing] },
          { record: ['delivery', new Error('inbox_unavailable')] },
        ),
        facts,
      )
      assert.strictEqual(result, missing)
    })
  }

  test('a body that throws undefined still fails the turn, even after a success', () => {
    for (const turn of [
      ending({ record: ['body', undefined] }),
      ending({ succeed: true }, { record: ['body', undefined] }),
    ]) {
      const result = turnResult(turn, FACTS.claude)
      assert.strictEqual(result.ok, false)
      assert.strictEqual(result.ok ? 'success' : result.error, undefined)
    }
  })

  test('codex: rows 7 and 8 never apply, as it passes neither fact', () => {
    const closed = failure('agent_input_closed')
    assert.strictEqual(turnError(ending({ record: ['child', closed] }), FACTS.codex), closed)
    const exited = failure('agent_process_failed')
    assert.strictEqual(turnError(ending({ record: ['body', exited] }), FACTS.codex), exited)
  })

  test('claude: row 7, a resumed CLI that ended before its init is an unavailable resume', () => {
    const resume = { resumeBeforeInit: true, killedForMemory: false }
    for (const ended of [
      failure('agent_process_failed'),
      failure('agent_input_closed'),
      new ClaudeEndedBeforeAdmission(),
    ]) {
      const result = turnError(ending({ record: ['body', ended] }), resume)
      assert.ok(result instanceof SessionResumeUnavailable, String(codeOf(ended)))
    }
    // Not for a refusal, not without the resume fact, and not when the CLI was killed for memory.
    const refused = failure('agent_tool_refused')
    assert.strictEqual(turnError(ending({ record: ['provider', refused] }), resume), refused)
    const exited = failure('agent_process_failed')
    assert.strictEqual(turnError(ending({ record: ['body', exited] }), FACTS.claude), exited)
    const killed = turnError(ending({ record: ['child', failure('agent_input_closed')] }), {
      resumeBeforeInit: true,
      killedForMemory: true,
    })
    assert.strictEqual(codeOf(killed), 'agent_memory_exhausted')
  })

  test('claude: row 8, only a write the dying CLI refused becomes its memory kill', () => {
    const killed = { resumeBeforeInit: false, killedForMemory: true }
    const alive = FACTS.claude
    // The CLI's input closing, or an operator item's write it refused (rows 3 and 4).
    assert.strictEqual(
      codeOf(turnError(ending({ record: ['child', failure('agent_input_closed')] }), killed)),
      'agent_memory_exhausted',
    )
    assert.strictEqual(
      codeOf(
        turnError(
          ending({ refusedWrite: true }, { record: ['delivery', failure('agent_input_closed')] }),
          killed,
        ),
      ),
      'agent_memory_exhausted',
    )
    assert.strictEqual(
      codeOf(
        turnError(
          ending({ refusedWrite: true }, { record: ['child', failure('agent_input_closed')] }),
          killed,
        ),
      ),
      'agent_memory_exhausted',
    )
    // A failed inbox poll, an earlier independent failure, or no memory kill keep their codes.
    assert.strictEqual(
      codeOf(turnError(ending({ record: ['delivery', new Error('inbox_unavailable')] }), killed)),
      'agent_delivery_failed',
    )
    assert.strictEqual(
      codeOf(
        turnError(
          ending({ refusedWrite: true }, { record: ['child', failure('agent_frame_capacity')] }),
          killed,
        ),
      ),
      'agent_frame_capacity',
    )
    assert.strictEqual(
      codeOf(turnError(ending({ record: ['provider', failure('agent_login_required')] }), killed)),
      'agent_login_required',
    )
    assert.strictEqual(
      codeOf(turnError(ending({ record: ['child', failure('agent_input_closed')] }), alive)),
      'agent_input_closed',
    )
    assert.strictEqual(
      codeOf(
        turnError(
          ending({ refusedWrite: true }, { record: ['delivery', failure('agent_input_closed')] }),
          alive,
        ),
      ),
      'agent_delivery_failed',
    )
  })

  /** A stub child: the failure the delivery handler reads, which a test sets at a chosen moment. */
  function stubChild() {
    return { failure: undefined as NativeSessionError | undefined }
  }

  /** An inbox read the test holds, then rejects. */
  function heldPoll() {
    let reject: (error: unknown) => void = () => {}
    let calls = 0
    const started = deferred<void>()
    return {
      poll: () => {
        calls += 1
        if (calls > 1) {
          return Promise.resolve(undefined)
        }
        started.resolve()
        return new Promise<undefined>((_, fail) => {
          reject = fail
        })
      },
      started: started.promise,
      reject: (error: unknown) => reject(error),
    }
  }

  async function runLoop(child: ReturnType<typeof stubChild>, beforeRejecting: () => void) {
    const turn = new TurnEnding()
    const held = heldPoll()
    let aborted = 0
    const stop = deliveryLoop(
      { nextDelivery: held.poll, onDelivered: () => assert.fail('nothing to deliver') },
      async () => true,
      AbortSignal.timeout(20_000),
      deliveryFailureHandler(turn, child, () => (aborted += 1)),
    )
    await held.started
    beforeRejecting()
    held.reject(new Error('inbox_unavailable'))
    await stop()
    return { turn, aborted }
  }

  test('a child failure recorded while the inbox read is in flight is the child failure', async () => {
    const child = stubChild()
    const { turn, aborted } = await runLoop(child, () => {
      child.failure = failure('agent_frame_capacity')
    })
    assert.strictEqual(turn.first?.source, 'child')
    assert.strictEqual(codeOf(turn.first?.error), 'agent_frame_capacity')
    assert.strictEqual(codeOf(turnError(turn, FACTS.claude)), 'agent_frame_capacity')
    assert.strictEqual(aborted, 1)
  })

  test('a child failure recorded before the inbox read began is the child failure', async () => {
    const child = stubChild()
    child.failure = failure('agent_frame_capacity')
    const { turn } = await runLoop(child, () => {})
    assert.strictEqual(codeOf(turnError(turn, FACTS.codex)), 'agent_frame_capacity')
  })

  test('an inbox read that fails while the child has no failure is the delivery failure', async () => {
    const { turn, aborted } = await runLoop(stubChild(), () => {})
    assert.strictEqual(turn.first?.source, 'delivery')
    assert.strictEqual(codeOf(turnError(turn, FACTS.claude)), 'agent_delivery_failed')
    assert.strictEqual(aborted, 1)
  })

  test('an inbox read that fails after the success is only a late delivery, and aborts nothing', () => {
    const child = stubChild()
    child.failure = failure('agent_frame_capacity')
    const turn = new TurnEnding()
    turn.succeed()
    const handler = deliveryFailureHandler(turn, child, () => assert.fail('no abort'))
    handler(new Error('inbox_unavailable'))
    // The child isn't looked at: a failure only the delivery would have read isn't recorded.
    assert.strictEqual(turn.first, undefined)
    assert.strictEqual(turn.lateDelivery, true)
    assert.strictEqual(turnError(turn, FACTS.claude), SUCCESS)
  })

  /** A small seeded generator, so a failing sequence can be replayed from its seed. */
  function seeded(seed: number) {
    let value = seed >>> 0
    const next = () => {
      value = (value + 0x6d2b79f5) >>> 0
      let mixed = value
      mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
    }
    return {
      below: (n: number) => Math.floor(next() * n),
      pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
    }
  }

  /**
   * The events a turn's adapter reports, in the order they reach `TurnEnding`. A delivery failure
   * goes through the real handler with the stub child's failure as it is at that moment, so a child
   * failure the generator places between a poll's start and its failure is read as the child's.
   */
  type TurnEvent =
    | { kind: 'provider'; code: string }
    | { kind: 'childFails'; code: string }
    | { kind: 'bodyObservesChild' }
    | { kind: 'body'; code: string }
    | { kind: 'success' }
    | { kind: 'deliveryFails' }
    | { kind: 'refusedWrite' }

  const PROVIDER_CODES = ['agent_turn_failed', 'agent_tool_refused', 'agent_login_required']
  const CHILD_CODES = ['agent_frame_capacity', 'agent_input_closed', 'agent_process_failed']
  const BODY_CODES = ['agent_result_missing', 'agent_admission_timeout']

  function randomEvent(random: ReturnType<typeof seeded>): TurnEvent {
    return random.pick<() => TurnEvent>([
      () => ({ kind: 'provider', code: random.pick(PROVIDER_CODES) }),
      () => ({ kind: 'childFails', code: random.pick(CHILD_CODES) }),
      () => ({ kind: 'bodyObservesChild' }),
      () => ({ kind: 'body', code: random.pick(BODY_CODES) }),
      () => ({ kind: 'success' }),
      () => ({ kind: 'deliveryFails' }),
      () => ({ kind: 'refusedWrite' }),
    ])()
  }

  function play(events: readonly TurnEvent[], facts: TurnEndFacts) {
    const turn = new TurnEnding()
    const child = stubChild()
    const handler = deliveryFailureHandler(turn, child, () => {})
    for (const event of events) {
      switch (event.kind) {
        case 'provider':
          turn.record('provider', failure(event.code))
          break
        case 'childFails':
          child.failure ??= failure(event.code)
          break
        case 'bodyObservesChild':
          if (child.failure) {
            turn.record('child', child.failure)
          }
          break
        case 'body':
          turn.record('body', failure(event.code))
          break
        case 'success':
          turn.succeed()
          break
        case 'deliveryFails':
          handler(new Error('inbox_unavailable'))
          break
        case 'refusedWrite':
          turn.noteRefusedWrite()
          break
      }
    }
    return { turn, result: turnError(turn, facts) }
  }

  test('seeded event sequences keep the precedence rules', () => {
    const sequences = runs('intake/turn-error')
    const executed = executedTuples('intake/turn-error', 'default')
    try {
      for (let seed = 1; seed <= sequences; seed += 1) {
        executed.add(seed, 8)
        const random = seeded(seed)
        const events = Array.from({ length: 1 + random.below(8) }, () => randomEvent(random))
        const facts = {
          resumeBeforeInit: random.below(4) === 0,
          killedForMemory: random.below(4) === 0,
        }
        const context = `seed ${seed}: ${JSON.stringify(events)} ${JSON.stringify(facts)}`
        const { turn, result } = play(events, facts)

        // A delivery failure after the success never changes the result: drop each one and compare.
        const successAt = events.findIndex((event) => event.kind === 'success')
        if (successAt >= 0) {
          const withoutLate = events.filter(
            (event, index) => !(event.kind === 'deliveryFails' && index > successAt),
          )
          assert.deepEqual(
            codeOf(play(withoutLate, facts).result),
            codeOf(result),
            `${context}: a late delivery changed the result`,
          )
        }

        // The latch holds the first event that records, as the independent model below finds it.
        const firstRecording = firstRecordingEvent(events)
        assert.strictEqual(
          turn.first?.source,
          firstRecording?.source,
          `${context}: wrong first source`,
        )

        // A success with nothing recorded is never a failure; a recorded failure is never a success.
        if (firstRecording === undefined && successAt >= 0) {
          assert.strictEqual(result, SUCCESS, `${context}: a success failed`)
        }
        if (firstRecording !== undefined) {
          assert.notStrictEqual(result, SUCCESS, `${context}: a recorded failure succeeded`)
        }
        // A CLI input the delivery's refused write closed is never reported as a closed input,
        // whichever of the body and the delivery read it first.
        if (turn.refusedWrite && turn.first?.source === 'child') {
          assert.notStrictEqual(
            codeOf(result),
            'agent_input_closed',
            `${context}: refused write lost`,
          )
        }
        // Only a provider, body or child failure reaches the result as itself, rows 4, 7 and 8 aside.
        if (firstRecording?.source === 'delivery') {
          const expected =
            facts.killedForMemory && turn.refusedWrite
              ? 'agent_memory_exhausted'
              : 'agent_delivery_failed'
          assert.strictEqual(codeOf(result), expected, context)
        }
      }
    } finally {
      executed.report()
    }
  })

  /** The first event that records, by the rules written out, not by calling the handler. */
  function firstRecordingEvent(events: readonly TurnEvent[]) {
    let childFailed = false
    let succeeded = false
    for (const event of events) {
      switch (event.kind) {
        case 'provider':
          return { source: 'provider' }
        case 'body':
          return { source: 'body' }
        case 'childFails':
          childFailed = true
          break
        case 'bodyObservesChild':
          if (childFailed) {
            return { source: 'child' }
          }
          break
        case 'success':
          succeeded = true
          break
        case 'deliveryFails':
          if (!succeeded) {
            return { source: childFailed ? 'child' : 'delivery' }
          }
          break
        case 'refusedWrite':
          break
      }
    }
    return undefined
  }
})
