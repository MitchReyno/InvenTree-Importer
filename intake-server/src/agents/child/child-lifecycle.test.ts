import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import {
  initialLifecycle,
  INPUT_REFUSED_EXIT_WAIT_MS,
  MEMORY_EXIT_DRAIN_MS,
  needsOomSample,
  nextLine,
  readStep,
  sendCheck,
  transition,
  type ChildEffect,
  type ChildEvent,
  type ChildLifecycle,
  type ChildLimits,
} from './child-lifecycle.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { executedTuples, runs } from '@invimport/test-kit'

useSystemClock()

describe('child-lifecycle', () => {
  /**
   * The `AgentChild` lifecycle without a process or timers: each event in each reachable state, the
   * read and send decisions, stdout framing, and seeded random sequences of the events a real process
   * and its timers can deliver, checked against the invariants after every step. `child.lifecycle.functional.test.ts` drives the same orderings
   * through real processes.
   */

  const LIMITS: ChildLimits = { frameBytes: 16, outputBytes: 64, queuedBytes: 32 }
  const T0 = 1000

  /** A fresh child; `counted` says whether it runs in a container whose kill count was read. */
  function fresh(framing: 'lines' | 'json' = 'lines', counted = true) {
    return initialLifecycle({ framing, limits: LIMITS, oomKillsAtStart: counted ? 0 : undefined })
  }

  /**
   * Applies `events` in order at `now`, each followed by its follow-ups and line takes as the
   * interpreter applies them, with `queuedBytes` already queued, returning the last state and every
   * effect.
   */
  function run(state: ChildLifecycle, events: ChildEvent[], now = T0, queuedBytes = 0) {
    const effects: ChildEffect[] = []
    let current = state
    let queued = queuedBytes
    const pending = [...events]
    while (pending.length) {
      const result = transition(current, pending.shift()!, now)
      current = result.state
      effects.push(...result.effects)
      for (const effect of result.effects) {
        queued = effect.kind === 'enqueue' ? queued + effect.bytes : queued
        queued = effect.kind === 'discardQueued' ? 0 : queued
      }
      const last = result.effects.at(-1)
      if (last?.kind === 'followUp') {
        pending.unshift(last.event)
      }
      if (last?.kind === 'takeLine') {
        pending.unshift({ kind: 'stdoutLine', queuedBytes: queued })
      }
    }
    return { state: current, effects }
  }

  /** The effects without the line takes and follow-ups that chain them. */
  const taken = (effects: ChildEffect[]) =>
    effects.filter((effect) => effect.kind !== 'takeLine' && effect.kind !== 'followUp')

  const kinds = (effects: ChildEffect[]) => effects.map((effect) => effect.kind)
  const bytes = (text: string) => Buffer.from(text)
  const stdout = (text: string | Buffer): ChildEvent => ({
    kind: 'stdout',
    bytes: typeof text === 'string' ? bytes(text) : text,
  })
  const memoryExit: ChildEvent = { kind: 'exit', code: null, signal: 'SIGKILL', oomKills: 1 }
  const failureCode = (state: ChildLifecycle) => state.failure?.code

  /** The effects of a failure recorded on a state with no buffered bytes and no earlier failure. */
  const FAIL = ['recordEndedEarly', 'discardQueued', 'terminateGroup', 'armEscalation', 'wake']

  test('a fresh child is running, open and without failure', () => {
    const state = fresh()
    assert.deepEqual(state.process, { kind: 'running' })
    assert.deepEqual(state.output, { kind: 'open' })
    assert.strictEqual(state.failure, undefined)
    assert.strictEqual(state.stopping, false)
    assert.strictEqual(state.killSent, false)
    assert.strictEqual(state.oomKillsAtStart, 0)
  })

  test('the spawn of the provider CLI is reported as its start and changes nothing else', () => {
    const state = fresh()
    const result = transition(state, { kind: 'spawned' }, T0)
    assert.deepEqual(kinds(result.effects), ['recordStarted'])
    assert.deepEqual(result.state, state)
  })

  test('the out-of-memory count is sampled only for a SIGKILL the app did not send, with a count at start', () => {
    assert.strictEqual(needsOomSample(fresh(), 'SIGKILL'), true)
    assert.strictEqual(needsOomSample(fresh(), 'SIGTERM'), false)
    assert.strictEqual(needsOomSample(fresh(), null), false)
    assert.strictEqual(needsOomSample(fresh('lines', false), 'SIGKILL'), false)
    const killed = run(fresh(), [{ kind: 'reapTick', force: true }]).state
    assert.strictEqual(needsOomSample(killed, 'SIGKILL'), false)
  })

  test('an exit records how the CLI ended, and an early end only when it failed', () => {
    const clean = transition(fresh(), { kind: 'exit', code: 0, signal: null }, T0)
    assert.deepEqual(clean.state.process, { kind: 'exited', forMemory: false })
    assert.deepEqual(clean.state.output, { kind: 'open' })
    assert.deepEqual(kinds(clean.effects), [])
    const failed = transition(fresh(), { kind: 'exit', code: 1, signal: null }, T0)
    assert.deepEqual(failed.state.process, { kind: 'exited', forMemory: false })
    assert.deepEqual(kinds(failed.effects), ['recordEndedEarly'])
    assert.strictEqual(failed.state.failure, undefined, 'the failure is decided at close')
    const signalled = transition(fresh(), { kind: 'exit', code: null, signal: 'SIGTERM' }, T0)
    assert.deepEqual(kinds(signalled.effects), ['recordEndedEarly'])
  })

  test('a memory exit drains for 200 ms by the clock from after its early end is recorded', () => {
    const exit = transition(fresh(), memoryExit, T0)
    assert.deepEqual(exit.state.process, { kind: 'exited', forMemory: true })
    assert.deepEqual(exit.state.output, { kind: 'open' }, 'no deadline before the tap has run')
    assert.deepEqual(exit.effects, [
      { kind: 'recordEndedEarly' },
      { kind: 'followUp', event: { kind: 'drainStarted' } },
    ])
    // The clock moved on while the tap ran, and again before the first wake check.
    const started = transition(exit.state, { kind: 'drainStarted' }, T0 + 2)
    assert.deepEqual(started.state.output, {
      kind: 'draining',
      deadline: T0 + 2 + MEMORY_EXIT_DRAIN_MS,
    })
    assert.deepEqual(started.effects, [{ kind: 'followUp', event: { kind: 'drainWake' } }])
    assert.deepEqual(transition(started.state, { kind: 'drainWake' }, T0 + 3).effects, [
      { kind: 'armDrainWake', ms: MEMORY_EXIT_DRAIN_MS - 1 },
    ])
    // Output between the exit's 200 ms and the drain's is still read.
    const late = run(started.state, [stdout('{"a":1}\n')], T0 + 201)
    assert.deepEqual(kinds(taken(late.effects)), [
      'recordRead',
      'recordAccepted',
      'enqueue',
      'wake',
    ])
    const past = transition(started.state, stdout('{"a":1}\n'), T0 + 202)
    assert.deepEqual(kinds(past.effects), ['recordDiscarded'])
  })

  test('a SIGKILL is a memory exit only when the count rose and the app did not send it', () => {
    const cases: [string, ChildLifecycle, ChildEvent][] = [
      ['count unchanged', fresh(), { ...memoryExit, oomKills: 0 }],
      ['count unread', fresh(), { kind: 'exit', code: null, signal: 'SIGKILL' }],
      ['no count at start', fresh('lines', false), memoryExit],
      [
        'killed by the app',
        run(fresh(), [{ kind: 'escalationDue', groupAlive: true }]).state,
        memoryExit,
      ],
      ['not a SIGKILL', fresh(), { ...memoryExit, signal: 'SIGTERM' }],
    ]
    for (const [name, state, event] of cases) {
      const result = transition(state, event, T0)
      assert.deepEqual(result.state.process, { kind: 'exited', forMemory: false }, name)
      assert.deepEqual(result.state.output, state.output, name)
      assert.ok(!kinds(result.effects).includes('followUp'), name)
    }
  })

  test('a memory exit after a failure keeps the failure and arms no wake', () => {
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    const result = run(failed, [memoryExit])
    assert.deepEqual(result.state.process, { kind: 'exited', forMemory: true })
    assert.strictEqual(failureCode(result.state), 'agent_cancelled')
    assert.deepEqual(kinds(result.effects), ['recordEndedEarly', 'followUp', 'followUp'])
  })

  test('a memory exit after the output closed wakes the reader at once', () => {
    const closed = run(fresh(), [{ kind: 'close', code: 0 }]).state
    const result = run(closed, [memoryExit])
    assert.deepEqual(result.state.output, { kind: 'closed', code: 0 })
    assert.deepEqual(kinds(result.effects), ['recordEndedEarly', 'followUp', 'followUp', 'wake'])
  })

  test('the drain wake ends the drain at its deadline, and an early one waits again for the rest', () => {
    const draining = run(fresh(), [memoryExit]).state
    const deadline = T0 + MEMORY_EXIT_DRAIN_MS
    assert.deepEqual(transition(draining, { kind: 'drainWake' }, deadline - 0.5).effects, [
      { kind: 'armDrainWake', ms: 1 },
    ])
    assert.deepEqual(transition(draining, { kind: 'drainWake' }, deadline - 30).effects, [
      { kind: 'armDrainWake', ms: 30 },
    ])
    assert.deepEqual(kinds(transition(draining, { kind: 'drainWake' }, deadline).effects), ['wake'])
    const closed = run(draining, [{ kind: 'close', code: null }]).state
    assert.deepEqual(kinds(transition(closed, { kind: 'drainWake' }, T0).effects), ['wake'])
    const failed = run(draining, [{ kind: 'abort' }]).state
    assert.deepEqual(transition(failed, { kind: 'drainWake' }, deadline).effects, [])
    assert.deepEqual(transition(draining, { kind: 'drainWake' }, deadline).state, draining)
  })

  test('the close parses nothing for lines and reports an unterminated last line', () => {
    const partial = run(fresh(), [stdout('{"a":1}')]).state
    const result = transition(partial, { kind: 'close', code: 0 }, T0)
    assert.deepEqual(result.effects, [
      { kind: 'recordUnterminated', bytes: 7 },
      { kind: 'followUp', event: { kind: 'outputClosed', code: 0 } },
    ])
    // A close from inside the report still finds the output open, as the CLI may still be writing.
    assert.deepEqual(result.state.output, { kind: 'open' })
    const closed = transition(result.state, { kind: 'outputClosed', code: 0 }, T0)
    assert.deepEqual(closed.effects, [{ kind: 'wake' }])
    assert.deepEqual(closed.state.output, { kind: 'closed', code: 0 })
    assert.strictEqual(
      closed.state.stream.buffer.length,
      7,
      'kept, so the read reports a truncated frame',
    )
    const failed = run(partial, [{ kind: 'inputError' }]).state
    assert.deepEqual(kinds(taken(run(failed, [{ kind: 'close', code: 0 }]).effects)), ['wake'])
  })

  test('the close parses a json body, and refuses one that is not UTF-8 without a failure tap', () => {
    const body = run(fresh('json'), [stdout('{"ok":'), stdout('true}')]).state
    const parsed = run(body, [{ kind: 'close', code: 0 }])
    assert.deepEqual(taken(parsed.effects), [
      { kind: 'enqueue', frame: { ok: true }, bytes: 0 },
      { kind: 'wake' },
    ])
    assert.strictEqual(parsed.state.stream.buffer.length, 0)
    assert.strictEqual(parsed.state.failure, undefined)
    const accented = run(fresh('json'), [stdout(Buffer.from([0x22, 0xc3, 0xa9, 0x22]))]).state
    assert.deepEqual(run(accented, [{ kind: 'close', code: 0 }]).effects[0], {
      kind: 'enqueue',
      frame: 'é',
      bytes: 0,
    })
    for (const raw of [Buffer.from([0x22, 0xff, 0x22]), bytes('{"ok":')]) {
      const invalid = run(fresh('json'), [stdout(raw)]).state
      const refused = run(invalid, [{ kind: 'close', code: 0 }])
      assert.deepEqual(kinds(taken(refused.effects)), ['wake'])
      assert.strictEqual(failureCode(refused.state), 'agent_protocol_invalid')
      assert.strictEqual(refused.state.stopping, false, 'the group has already closed its output')
    }
    // The body is parsed before the exit code is classified: a malformed body is invalid output
    // whatever the exit, and a valid one still fails a non-zero exit.
    const malformed = run(fresh('json'), [stdout('{"ok":')]).state
    assert.strictEqual(
      failureCode(run(malformed, [{ kind: 'close', code: 1 }]).state),
      'agent_protocol_invalid',
    )
    const validFailed = run(body, [{ kind: 'close', code: 1 }])
    assert.strictEqual(failureCode(validFailed.state), 'agent_process_failed')
    const afterFailure = run(fresh('json'), [stdout('{}'), { kind: 'abort' }]).state
    assert.deepEqual(kinds(taken(run(afterFailure, [{ kind: 'close', code: 0 }]).effects)), [
      'wake',
    ])
  })

  test('the close decides the exit failure: a memory exit replaces only a closed input', () => {
    const cases: [string, ChildEvent[], number | null, string | undefined][] = [
      ['clean', [], 0, undefined],
      ['failed exit', [{ kind: 'exit', code: 2, signal: null }], 2, 'agent_process_failed'],
      ['killed', [{ kind: 'exit', code: null, signal: 'SIGTERM' }], null, 'agent_process_failed'],
      ['memory exit', [memoryExit], null, undefined],
      [
        'refused write, memory exit',
        [{ kind: 'inputError' }, memoryExit],
        null,
        'agent_memory_exhausted',
      ],
      ['cancelled, memory exit', [{ kind: 'abort' }, memoryExit], null, 'agent_cancelled'],
      [
        'refused write, failed exit',
        [{ kind: 'inputError' }, { kind: 'exit', code: 1, signal: null }],
        1,
        'agent_input_closed',
      ],
      ['refused write, clean exit', [{ kind: 'inputError' }], 0, 'agent_input_closed'],
      ['cancelled, failed exit', [{ kind: 'abort' }], 1, 'agent_cancelled'],
    ]
    for (const [name, before, code, expected] of cases) {
      const state = run(fresh(), before).state
      const closed = run(state, [{ kind: 'close', code }]).state
      assert.strictEqual(failureCode(closed), expected, name)
    }
  })

  test('accepted lines are counted, recorded and queued in order, then the reader is woken', () => {
    const result = run(fresh(), [stdout('{"a":1}\n\n{"b":2}\n{"c"')])
    assert.deepEqual(kinds(result.effects), [
      'recordRead',
      'followUp',
      'takeLine',
      'recordAccepted',
      'enqueue',
      'takeLine',
      'recordAccepted',
      'enqueue',
      'takeLine',
      'wake',
    ])
    assert.deepEqual(result.effects[0], { kind: 'recordRead', bytes: 21 })
    assert.deepEqual(result.effects[4], { kind: 'enqueue', frame: { a: 1 }, bytes: 7 })
    assert.deepEqual(result.effects[7], { kind: 'enqueue', frame: { b: 2 }, bytes: 7 })
    const accepted = result.effects[3] as Extract<ChildEffect, { kind: 'recordAccepted' }>
    assert.strictEqual(accepted.line.toString(), '{"a":1}')
    assert.strictEqual(result.state.stream.buffer.toString(), '{"c"')
    assert.strictEqual(result.state.stream.outputBytes, 21)
    const rest = run(result.state, [stdout(':3}\n')])
    assert.deepEqual(rest.effects[4], { kind: 'enqueue', frame: { c: 3 }, bytes: 7 })
  })

  test('a chunk is reported, then counted, then each line is recorded and queued before the next', () => {
    const bytesOf = bytes('{"a":1}\nnope\n')
    const chunk = transition(fresh(), stdout(bytesOf), T0)
    assert.deepEqual(chunk.effects, [
      { kind: 'recordRead', bytes: 13 },
      { kind: 'followUp', event: { kind: 'stdoutCounted', bytes: bytesOf } },
    ])
    // Nothing about the chunk has changed while its report runs.
    assert.deepEqual(chunk.state, fresh())
    const counted = transition(chunk.state, { kind: 'stdoutCounted', bytes: bytesOf }, T0)
    assert.deepEqual(kinds(counted.effects), ['takeLine'])
    assert.strictEqual(counted.state.stream.outputBytes, 13)
    const first = transition(counted.state, { kind: 'stdoutLine', queuedBytes: 0 }, T0)
    assert.deepEqual(kinds(first.effects), ['recordAccepted', 'enqueue', 'takeLine'])
    // A read from inside the first line's report finds no failure, and the rest still buffered.
    assert.strictEqual(first.state.failure, undefined)
    assert.strictEqual(first.state.stream.buffer.toString(), 'nope\n')
    const second = transition(first.state, { kind: 'stdoutLine', queuedBytes: 7 }, T0)
    assert.deepEqual(second.effects, [
      { kind: 'recordInvalidLine', bytes: 4, restBytes: 0 },
      {
        kind: 'followUp',
        event: { kind: 'reject', code: 'agent_protocol_invalid', dropBuffer: true },
      },
    ])
    assert.strictEqual(second.state.failure, undefined, 'stored only after the report has run')
    assert.strictEqual(
      failureCode(run(first.state, [{ kind: 'stdoutLine', queuedBytes: 7 }]).state),
      'agent_protocol_invalid',
    )
  })

  test('a cancellation from inside a report fails the turn as the parent does, and the chunk runs on', () => {
    const bytesOf = bytes('{"a":1}\n{"b":2}\n')
    // From the chunk's report: nothing is buffered yet, and both lines are still taken.
    const early = run(fresh(), [{ kind: 'abort' }]).state
    const counted = run(early, [{ kind: 'stdoutCounted', bytes: bytesOf }])
    assert.deepEqual(kinds(taken(counted.effects)), [
      'recordAccepted',
      'enqueue',
      'recordAccepted',
      'enqueue',
      'wake',
    ])
    assert.strictEqual(failureCode(counted.state), 'agent_cancelled')
    // From the first line's report: the second line is the partial line, and is not taken.
    const first = run(fresh(), [stdout('{"a":1}\n')]).state
    const withRest = { ...first, stream: { ...first.stream, buffer: bytes('{"b":2}\n') } }
    const cancelled = run(withRest, [{ kind: 'abort' }])
    assert.deepEqual(taken(cancelled.effects)[0], { kind: 'recordPartialLine', bytes: 8 })
    assert.deepEqual(
      kinds(transition(cancelled.state, { kind: 'stdoutLine', queuedBytes: 0 }, T0).effects),
      ['wake'],
    )
    // From an output-limit refusal's report: the cancellation is the failure.
    const refused = transition(fresh(), { kind: 'stdoutCounted', bytes: Buffer.alloc(65) }, T0)
    assert.strictEqual(refused.state.failure, undefined)
    const both = run(refused.state, [
      { kind: 'abort' },
      { kind: 'reject', code: 'agent_output_capacity', dropBuffer: false },
    ])
    assert.strictEqual(failureCode(both.state), 'agent_cancelled')
    // From a failure's own early-end report: the failure is not stored yet, so the cancellation is.
    const reported = transition(fresh(), { kind: 'inputError' }, T0)
    assert.strictEqual(reported.state.failure, undefined)
    const inner = run(reported.state, [
      { kind: 'abort' },
      { kind: 'rejected', code: 'agent_input_closed' },
    ])
    assert.strictEqual(failureCode(inner.state), 'agent_cancelled')
    // The escalation is armed once, by the first failure stored.
    assert.strictEqual(kinds(inner.effects).filter((kind) => kind === 'armEscalation').length, 1)
  })

  test('json output is only buffered until the close, and wakes no reader', () => {
    const result = run(fresh('json'), [stdout('{"a":\n1}')])
    assert.deepEqual(taken(result.effects), [{ kind: 'recordRead', bytes: 8 }])
    assert.strictEqual(result.state.stream.buffer.toString(), '{"a":\n1}')
  })

  test('output after a failure, or past the drain deadline, is discarded and counted', () => {
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    const discarded = transition(failed, stdout('{"a":1}\n'), T0)
    assert.deepEqual(discarded.effects, [{ kind: 'recordDiscarded', bytes: 8 }])
    assert.deepEqual(discarded.state, failed)
    const draining = run(fresh(), [memoryExit]).state
    const deadline = T0 + MEMORY_EXIT_DRAIN_MS
    assert.deepEqual(kinds(taken(run(draining, [stdout('{"a":1}\n')], deadline - 1).effects)), [
      'recordRead',
      'recordAccepted',
      'enqueue',
      'wake',
    ])
    assert.deepEqual(transition(draining, stdout('not json\n'), deadline).effects, [
      { kind: 'recordDiscarded', bytes: 9 },
    ])
  })

  test('each output refusal reports its bytes, then fails the turn with its own code', () => {
    const cases: [string, ChildLifecycle, ChildEvent, string, ChildEffect[]][] = [
      [
        'output limit, with the earlier partial line',
        run(fresh(), [stdout('{"a":')]).state,
        stdout('x'.repeat(60)),
        'agent_output_capacity',
        [
          { kind: 'recordRead', bytes: 60 },
          { kind: 'recordRefused', bytes: 60, reason: 'output limit' },
          { kind: 'recordPartialLine', bytes: 5 },
        ],
      ],
      [
        'frame limit, terminated, with the rest of the chunk',
        fresh(),
        stdout(`"${'x'.repeat(20)}"\n{"a"`),
        'agent_frame_capacity',
        [
          { kind: 'recordRead', bytes: 27 },
          { kind: 'recordRefused', bytes: 27, reason: 'frame limit' },
        ],
      ],
      [
        'not UTF-8 inside a JSON string, with the rest of the chunk',
        fresh(),
        stdout(Buffer.from([0x22, 0xff, 0x22, 0x0a, 0x7b])),
        'agent_protocol_invalid',
        [
          { kind: 'recordRead', bytes: 5 },
          { kind: 'recordInvalidLine', bytes: 3, restBytes: 1 },
        ],
      ],
      [
        'not JSON',
        fresh(),
        stdout('not json\n'),
        'agent_protocol_invalid',
        [
          { kind: 'recordRead', bytes: 9 },
          { kind: 'recordInvalidLine', bytes: 8, restBytes: 0 },
        ],
      ],
      [
        'queue limit, counting what is already queued',
        fresh(),
        stdout('{"a":1}\n'),
        'agent_output_capacity',
        [
          { kind: 'recordRead', bytes: 8 },
          { kind: 'recordRefused', bytes: 8, reason: 'queue limit' },
        ],
      ],
    ]
    for (const [name, state, event, code, reported] of cases) {
      const result = run(state, [event], T0, name.startsWith('queue limit') ? 30 : 0)
      const effects = taken(result.effects)
      assert.deepEqual(effects.slice(0, reported.length), reported, name)
      assert.deepEqual(kinds(effects.slice(reported.length)), FAIL, name)
      assert.strictEqual(failureCode(result.state), code, name)
      assert.strictEqual(result.state.stream.buffer.length, 0, name)
      assert.strictEqual(result.state.stopping, true, name)
    }
  })

  test('a refusal after accepted lines in the same chunk reports those lines first', () => {
    const result = run(fresh(), [stdout('{"a":1}\nnope\n{"b":2}\n')])
    assert.deepEqual(kinds(taken(result.effects)), [
      'recordRead',
      'recordAccepted',
      'enqueue',
      'recordInvalidLine',
      ...FAIL,
    ])
    const invalid = result.effects.find((effect) => effect.kind === 'recordInvalidLine')
    assert.deepEqual(invalid, { kind: 'recordInvalidLine', bytes: 4, restBytes: 8 })
  })

  test('a partial line past the frame limit is refused after the whole lines, then wakes again', () => {
    const effects = taken(run(fresh(), [stdout(`{"a":1}\n${'x'.repeat(17)}`)]).effects)
    assert.deepEqual(effects.slice(0, 4), [
      { kind: 'recordRead', bytes: 25 },
      { kind: 'recordAccepted', line: Buffer.from('{"a":1}'), frame: { a: 1 } },
      { kind: 'enqueue', frame: { a: 1 }, bytes: 7 },
      { kind: 'recordRefused', bytes: 17, reason: 'frame limit' },
    ])
    assert.deepEqual(kinds(effects.slice(4)), FAIL)
  })

  test('error output is counted to its limit, and recorded as refused after a failure or the drain', () => {
    const accepted = transition(fresh(), { kind: 'stderr', chunk: bytes('oops') }, T0)
    assert.deepEqual(accepted.effects, [
      { kind: 'recordStderr', chunk: bytes('oops'), accepted: true },
    ])
    assert.strictEqual(accepted.state.stream.errorBytes, 4)
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    const afterFailure = transition(failed, { kind: 'stderr', chunk: bytes('oops') }, T0)
    assert.deepEqual(afterFailure.effects, [
      { kind: 'recordStderr', chunk: bytes('oops'), accepted: false },
    ])
    assert.strictEqual(afterFailure.state.stream.errorBytes, 4)
    const draining = run(fresh(), [memoryExit]).state
    const late = transition(
      draining,
      { kind: 'stderr', chunk: bytes('oops') },
      T0 + MEMORY_EXIT_DRAIN_MS,
    )
    assert.deepEqual(late.effects, [
      { kind: 'recordStderr', chunk: bytes('oops'), accepted: false },
    ])
    assert.strictEqual(late.state.stream.errorBytes, 0)
    const big = Buffer.alloc(128 * 1024 + 1)
    const over = run(fresh(), [{ kind: 'stderr', chunk: big }])
    assert.deepEqual(kinds(taken(over.effects)), ['recordStderr', ...FAIL])
    assert.strictEqual((over.effects[0] as { accepted: boolean }).accepted, false)
    assert.strictEqual(failureCode(over.state), 'agent_output_capacity')
  })

  test('each failure event fails the turn with its own code, and the first failure wins', () => {
    const events: [ChildEvent, string][] = [
      [{ kind: 'abort' }, 'agent_cancelled'],
      [{ kind: 'inputError' }, 'agent_input_closed'],
      [{ kind: 'spawnError' }, 'agent_process_unavailable'],
    ]
    for (const [event, code] of events) {
      const first = run(fresh(), [event])
      assert.strictEqual(failureCode(first.state), code)
      assert.deepEqual(kinds(taken(first.effects)), FAIL)
      const original = first.state.failure
      for (const [later] of events) {
        const again = run(first.state, [later])
        assert.strictEqual(again.state.failure, original, 'the same failure, not a copy')
        // The group is stopped again, but the escalation is armed once.
        assert.deepEqual(kinds(taken(again.effects)), [
          'recordEndedEarly',
          'discardQueued',
          'terminateGroup',
          'wake',
        ])
      }
    }
  })

  test("a failure during a memory exit's drain wins over the memory exit", () => {
    const draining = run(fresh(), [stdout('{"a":1}\n'), memoryExit]).state
    for (const event of [{ kind: 'abort' }, stdout('nope\n')] as ChildEvent[]) {
      const result = run(draining, [event], T0 + 10, 7)
      assert.ok(kinds(result.effects).includes('discardQueued'))
      const closed = run(result.state, [{ kind: 'close', code: null }], T0 + 20).state
      const step = readStep(closed, false, T0 + 20)
      assert.strictEqual(step.kind, 'failure')
      assert.notStrictEqual(step.kind === 'failure' && step.error.code, 'agent_memory_exhausted')
    }
  })

  test('a cancellation after the output has closed is ignored', () => {
    const closed = run(fresh(), [stdout('{"a":1}\n'), { kind: 'close', code: 0 }]).state
    const result = transition(closed, { kind: 'abort' }, T0)
    assert.deepEqual(result.effects, [])
    assert.deepEqual(result.state, closed)
  })

  test('the escalation and the reap kill only with killSent set in the same result', () => {
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    const due = transition(failed, { kind: 'escalationDue', groupAlive: true }, T0)
    assert.deepEqual(kinds(due.effects), ['killGroup'])
    assert.strictEqual(due.state.killSent, true)
    const gone = transition(failed, { kind: 'escalationDue', groupAlive: false }, T0)
    assert.deepEqual(gone.effects, [])
    assert.strictEqual(gone.state.killSent, false)
    const tick = transition(fresh(), { kind: 'reapTick', force: true }, T0)
    assert.deepEqual(kinds(tick.effects), ['killGroup'])
    assert.strictEqual(tick.state.killSent, true)
    const early = transition(fresh(), { kind: 'reapTick', force: false }, T0)
    assert.deepEqual(early.effects, [])
    assert.strictEqual(early.state.killSent, false)
    // A failure's `stopping` never suppresses the reap's kills.
    assert.deepEqual(kinds(transition(failed, { kind: 'reapTick', force: true }, T0).effects), [
      'killGroup',
    ])
  })

  test('a close request stops the group, and reports an early end while the output is open', () => {
    const open = transition(fresh(), { kind: 'closeRequested' }, T0)
    assert.deepEqual(kinds(open.effects), ['recordEndedEarly', 'terminateGroup'])
    assert.strictEqual(open.state.stopping, false, 'the close arms no escalation')
    const closed = run(fresh(), [{ kind: 'close', code: 0 }]).state
    assert.deepEqual(kinds(transition(closed, { kind: 'closeRequested' }, T0).effects), [
      'terminateGroup',
    ])
  })

  test('a send rethrows the failure, and is refused once the output closed or the CLI exited for memory', () => {
    assert.strictEqual(sendCheck(fresh()), undefined)
    assert.strictEqual(
      sendCheck(run(fresh(), [{ kind: 'exit', code: 0, signal: null }]).state),
      undefined,
    )
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    assert.strictEqual(sendCheck(failed), failed.failure)
    assert.strictEqual(
      sendCheck(run(fresh(), [{ kind: 'close', code: 0 }]).state)?.code,
      'agent_input_closed',
    )
    assert.strictEqual(sendCheck(run(fresh(), [memoryExit]).state)?.code, 'agent_input_closed')
    const refusedThenMemory = run(fresh(), [{ kind: 'spawnError' }, memoryExit]).state
    assert.strictEqual(sendCheck(refusedThenMemory)?.code, 'agent_process_unavailable')
  })

  test('a read takes the failure first, then queued frames, then the memory exit once drained, then the end', () => {
    const deadline = T0 + MEMORY_EXIT_DRAIN_MS
    const failed = run(fresh(), [{ kind: 'abort' }]).state
    assert(failed.failure)
    assert.deepEqual(readStep(failed, true, T0), { kind: 'failure', error: failed.failure })
    assert.deepEqual(readStep(fresh(), true, T0), { kind: 'frame' })
    assert.deepEqual(readStep(fresh(), false, T0), { kind: 'wait' })
    const draining = run(fresh(), [memoryExit]).state
    assert.deepEqual(readStep(draining, true, deadline + 5), { kind: 'frame' })
    assert.deepEqual(readStep(draining, false, deadline - 1), { kind: 'wait' })
    const drained = readStep(draining, false, deadline)
    assert.strictEqual(drained.kind === 'failure' && drained.error.code, 'agent_memory_exhausted')
    const closedForMemory = run(draining, [{ kind: 'close', code: null }]).state
    const closedStep = readStep(closedForMemory, false, T0)
    assert.strictEqual(
      closedStep.kind === 'failure' && closedStep.error.code,
      'agent_memory_exhausted',
    )
    const exitedClean = run(fresh(), [{ kind: 'exit', code: 0, signal: null }]).state
    assert.deepEqual(readStep(exitedClean, false, deadline + 1000), { kind: 'wait' })
    assert.deepEqual(readStep(run(fresh(), [{ kind: 'close', code: 0 }]).state, false, T0), {
      kind: 'end',
    })
    const truncated = run(fresh(), [stdout('{"a"'), { kind: 'close', code: 0 }]).state
    const truncatedStep = readStep(truncated, false, T0)
    assert.strictEqual(
      truncatedStep.kind === 'failure' && truncatedStep.error.code,
      'agent_truncated_frame',
    )
    // An unterminated line is truncated only when nothing earlier decided the read.
    for (const [name, events, code] of [
      ['failed exit', [{ kind: 'close', code: 1 }], 'agent_process_failed'],
      ['memory exit', [memoryExit, { kind: 'close', code: null }], 'agent_memory_exhausted'],
    ] as [string, ChildEvent[], string][]) {
      const state = run(fresh(), [stdout('{"a"'), ...events]).state
      const step = readStep(state, false, T0)
      assert.strictEqual(step.kind === 'failure' && step.error.code, code, name)
    }
    const failedExit = run(fresh(), [stdout('{"a":1}\n'), { kind: 'close', code: 1 }]).state
    const failedStep = readStep(failedExit, true, T0)
    assert.strictEqual(
      failedStep.kind === 'failure' && failedStep.error.code,
      'agent_process_failed',
    )
  })

  test('nextLine takes one whole line, skipping empty ones, with the limits in their order', () => {
    const first = nextLine(bytes('\n{"a":1}\n"é"\n[1'), LIMITS, 0)
    assert.strictEqual(first.kind === 'line' && JSON.stringify(first.frame), '{"a":1}')
    assert.strictEqual(first.kind === 'line' && first.rest.toString(), '"é"\n[1')
    const second = nextLine(bytes('"é"\n[1'), LIMITS, 7)
    assert.strictEqual(second.kind === 'line' && second.frame, 'é')
    assert.deepEqual(nextLine(bytes('[1'), LIMITS, 0), { kind: 'none', rest: bytes('[1') })
    // The frame limit before decoding: an oversized line that is not UTF-8 is over the limit.
    const oversized = nextLine(Buffer.from([...Array(20).fill(0xff), 0x0a]), LIMITS, 0)
    assert.strictEqual(oversized.kind === 'refused' && oversized.code, 'agent_frame_capacity')
    assert.deepEqual(oversized.kind === 'refused' && oversized.report, {
      kind: 'recordRefused',
      bytes: 21,
      reason: 'frame limit',
    })
    // Decoding before the queue limit, and the queue limit before parsing.
    const invalidFirst = nextLine(Buffer.from([0x22, 0xff, 0x22, 0x0a]), LIMITS, 32)
    assert.strictEqual(
      invalidFirst.kind === 'refused' && invalidFirst.code,
      'agent_protocol_invalid',
    )
    const queueFirst = nextLine(bytes('nope\n'), LIMITS, 32)
    assert.strictEqual(queueFirst.kind === 'refused' && queueFirst.code, 'agent_output_capacity')
  })

  test('the output limit is checked before the chunk is buffered', () => {
    const state = run(fresh(), [stdout('{')]).state
    const over = run({ ...state, stream: { ...state.stream, outputBytes: 60 } }, [
      stdout('}\n{}\n'),
    ])
    assert.strictEqual(failureCode(over.state), 'agent_output_capacity')
    assert.ok(!kinds(over.effects).includes('takeLine'))
    assert.deepEqual(taken(over.effects).slice(1, 3), [
      { kind: 'recordRefused', bytes: 5, reason: 'output limit' },
      { kind: 'recordPartialLine', bytes: 1 },
    ])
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

  const CHUNKS = [
    '{"a":1}\n',
    '{"b":',
    '2}\n',
    '\n',
    'nope\n',
    'x'.repeat(20),
    `"${'y'.repeat(20)}"\n`,
    '"é"\n',
    '{"a":1}\n{"b":2}\nnope\n{"c":3}\n',
  ]

  /**
   * What the process, its streams and the timers can still deliver: Node's `spawn` or spawn `error`
   * first, the CLI's `exit` once, then `close` once with the exit's code; output only before the
   * close; the abort listener until the close; each timer only once it is armed, and once.
   */
  interface Reach {
    started: boolean
    spawnError: boolean
    exit: { code: number | null } | undefined
    aborted: boolean
    closeRequested: boolean
    escalationArmed: boolean
    drainTimers: number
    inputTimers: number
  }

  const unreached = (): Reach => ({
    started: false,
    spawnError: false,
    exit: undefined,
    aborted: false,
    closeRequested: false,
    escalationArmed: false,
    drainTimers: 0,
    inputTimers: 0,
  })

  /** One random event that can be delivered next, given what has been delivered so far. */
  function randomEvent(
    random: ReturnType<typeof seeded>,
    state: ChildLifecycle,
    reach: Reach,
  ): ChildEvent {
    const open = state.output.kind !== 'closed'
    const choices: (() => ChildEvent)[] = [() => ({ kind: 'closeRequested' })]
    if (reach.closeRequested) {
      choices.push(() => ({ kind: 'reapTick', force: random.below(2) === 0 }))
    }
    if (reach.escalationArmed) {
      choices.push(() => ({ kind: 'escalationDue', groupAlive: random.below(2) === 0 }))
    }
    if (reach.drainTimers > 0) {
      choices.push(() => ({ kind: 'drainWake' }))
    }
    if (reach.inputTimers > 0) {
      choices.push(() => ({ kind: 'inputWait' }))
    }
    if (open && !reach.aborted) {
      choices.push(() => ({ kind: 'abort' }))
    }
    if (!reach.started && !reach.spawnError) {
      choices.push(
        () => ({ kind: 'spawned' }),
        () => ({ kind: 'spawnError' }),
      )
    }
    if (reach.started && open) {
      choices.push(
        () => stdout(random.pick(CHUNKS)),
        () => stdout(Buffer.from([0x22, 0xff, 0x22, 0x0a])),
        () => ({ kind: 'stderr', chunk: Buffer.alloc(random.pick([10, 70 * 1024])) }),
        () => ({ kind: 'inputError' }),
        () => ({ kind: 'inputRefused' }),
      )
      if (!reach.exit) {
        choices.push(() => {
          const signal = random.pick([null, 'SIGKILL', 'SIGTERM'] as const)
          const code = signal ? null : random.pick([0, 1])
          const oomKills = needsOomSample(state, signal) ? random.pick([0, 1]) : undefined
          return { kind: 'exit', code, signal, oomKills }
        })
      }
    }
    if (open && (reach.exit || reach.spawnError)) {
      choices.push(() => ({ kind: 'close', code: reach.exit ? reach.exit.code : -2 }))
    }
    return random.pick(choices)()
  }

  /** Records what an event and its effects make deliverable next. */
  function reached(reach: Reach, event: ChildEvent, effects: ChildEffect[], followUp: boolean) {
    reach.started ||= event.kind === 'spawned'
    reach.spawnError ||= event.kind === 'spawnError'
    reach.aborted ||= event.kind === 'abort'
    reach.closeRequested ||= event.kind === 'closeRequested'
    if (event.kind === 'exit') {
      reach.exit = { code: event.code }
    }
    if (event.kind === 'escalationDue') {
      reach.escalationArmed = false
    }
    if (event.kind === 'drainWake' && !followUp) {
      reach.drainTimers -= 1
    }
    if (event.kind === 'inputWait') {
      reach.inputTimers -= 1
    }
    for (const effect of effects) {
      reach.escalationArmed ||= effect.kind === 'armEscalation'
      if (effect.kind === 'armDrainWake') {
        reach.drainTimers += 1
      }
      if (effect.kind === 'armInputWait') {
        reach.inputTimers += 1
      }
    }
  }

  /** Checks one step against the invariants, returning what broke. */
  function brokenInvariants(
    before: ChildLifecycle,
    event: ChildEvent,
    now: number,
    after: ChildLifecycle,
    effects: ChildEffect[],
    armedBefore: boolean,
  ): string[] {
    const broken: string[] = []
    const names = kinds(effects)
    if (names.includes('killGroup') && !after.killSent) {
      broken.push('killGroup without killSent')
    }
    if (before.failure && after.failure !== before.failure) {
      const replacedByMemory =
        event.kind === 'outputClosed' &&
        before.failure.code === 'agent_input_closed' &&
        after.failure?.code === 'agent_memory_exhausted' &&
        after.process.kind === 'exited' &&
        after.process.forMemory
      if (!replacedByMemory) {
        broken.push(`failure ${before.failure.code} replaced by ${after.failure?.code}`)
      }
    }
    if (before.output.kind === 'closed' && after.output.kind !== 'closed') {
      broken.push('the output reopened')
    }
    if (before.input.kind === 'refused' && after.input !== before.input) {
      broken.push('the refused input changed after it was latched')
    }
    if (event.kind === 'inputRefused' && (after.failure !== before.failure || names.length > 1)) {
      broken.push('a refused write that waits did more than start its wait')
    }
    if (event.kind === 'inputError' && before.input.kind === 'refused' && names.length) {
      broken.push('the companion of a refused write was not ignored')
    }
    if (event.kind === 'inputWait' && names.includes('followUp')) {
      const deadline = before.input.kind === 'refused' ? before.input.exitDeadline : Infinity
      if (before.process.kind === 'exited' || before.failure || now < deadline) {
        broken.push('the wait for the exit failed a turn it should not')
      }
    }
    if (before.process.kind === 'exited' && after.process !== before.process) {
      broken.push('the exit changed after it was seen')
    }
    if (names.filter((name) => name === 'armEscalation').length > (armedBefore ? 0 : 1)) {
      broken.push('the escalation was armed twice')
    }
    if (names.includes('armEscalation') !== (!before.stopping && after.stopping)) {
      broken.push('stopping and the escalation disagree')
    }
    if (event.kind === 'drainStarted' && after.output.kind === 'draining') {
      if (after.output.deadline !== now + MEMORY_EXIT_DRAIN_MS) {
        broken.push('the drain deadline is not 200 ms after the drain started')
      }
    }
    if (before.output.kind !== 'draining' && after.output.kind === 'draining') {
      if (event.kind !== 'drainStarted') {
        broken.push(`the drain started on ${event.kind}`)
      }
    }
    const continued = names.filter((name) => name === 'followUp' || name === 'takeLine').length
    if (
      continued > 1 ||
      (continued === 1 && names.at(-1) !== 'followUp' && names.at(-1) !== 'takeLine')
    ) {
      broken.push('a follow-up or line take that is not the last effect')
    }
    if (names.filter((name) => name === 'recordAccepted').length > 1) {
      broken.push('more than one line accepted in one step')
    }
    if (event.kind === 'stdout') {
      const first = names[0]
      if (
        names.filter((name) => name === 'recordRead' || name === 'recordDiscarded').length !== 1
      ) {
        broken.push('a chunk was not counted exactly once')
      }
      if (first !== 'recordRead' && first !== 'recordDiscarded') {
        broken.push('a chunk was not counted first')
      }
      if (before.failure && names.join() !== 'recordDiscarded') {
        broken.push('output after a failure was not only discarded')
      }
    }
    const partial = names.indexOf('recordPartialLine')
    if (partial !== -1 && names.includes('discardQueued')) {
      broken.push('the partial line was recorded in the step that discards the queue')
    }
    const newlyFailed = !before.failure && after.failure
    // A failure stored at the close keeps what is queued; `outputClosed` wakes the reader for both.
    const atClose = event.kind === 'close' || event.kind === 'outputClosed'
    if (newlyFailed && !atClose) {
      const lastEnqueue = names.lastIndexOf('enqueue')
      if (names.lastIndexOf('discardQueued') < lastEnqueue || !names.includes('discardQueued')) {
        broken.push('a failure left frames queued')
      }
    }
    if (
      ((newlyFailed && event.kind !== 'close') ||
        (event.kind === 'outputClosed' && before.output.kind !== 'closed')) &&
      !names.includes('wake')
    ) {
      broken.push('a waiting read was not woken')
    }
    return broken
  }

  test('reachable event sequences keep every invariant, step by step', () => {
    const sequences = runs('intake/child-lifecycle')
    const executed = executedTuples('intake/child-lifecycle', 'default')
    try {
      for (let seed = 1; seed <= sequences; seed += 1) {
        executed.add(seed, 40)
        const random = seeded(seed)
        const framing = random.pick(['lines', 'json'] as const)
        let state = fresh(framing, random.pick([true, false]))
        let now = T0
        const queue: number[] = []
        let armed = false
        const reach = unreached()
        const trail: string[] = []
        // A read as the adapter takes frames: between events, or from inside a tap between line takes.
        const read = (where: string) => {
          const step = readStep(state, queue.length > 0, now)
          trail.push(`${now - T0}: read ${where} -> ${step.kind}`)
          if (state.failure) {
            assert.strictEqual(step.kind, 'failure', `seed ${seed}: a read past the failure`)
          } else if (queue.length) {
            assert.strictEqual(step.kind, 'frame', `seed ${seed}: a queued frame not read first`)
            queue.shift()
          } else {
            assert.notStrictEqual(step.kind, 'frame', `seed ${seed}: a frame from an empty queue`)
          }
        }
        /**
         * An event, then its follow-ups and line takes at once, the clock moved by the effects. Between
         * any two, a report may read, cancel or close, as a tap can from inside itself: that event and
         * its own follow-ups run before the rest.
         */
        const apply = (first: ChildEvent, nested: boolean) => {
          let event: ChildEvent | undefined = first
          let followUp = false
          while (event) {
            trail.push(
              `${now - T0}: ${nested ? 'inside: ' : ''}${followUp ? 'then ' : ''}${JSON.stringify(event)}`,
            )
            const { state: next, effects } = transition(state, event, now)
            const broken = brokenInvariants(state, event, now, next, effects, armed)
            assert.deepEqual(broken, [], `seed ${seed}, after\n${trail.join('\n')}`)
            for (const effect of effects) {
              if (effect.kind === 'enqueue') {
                queue.push(effect.bytes)
              }
              if (effect.kind === 'discardQueued') {
                queue.length = 0
              }
            }
            armed ||= effects.some((effect) => effect.kind === 'armEscalation')
            reached(reach, event, effects, followUp)
            state = next
            const last = effects.at(-1)
            event = undefined
            if (last?.kind === 'followUp') {
              event = last.event
            }
            if (event || last?.kind === 'takeLine') {
              const inside = nested ? 3 : random.below(8)
              if (inside === 0) {
                read('inside a tap')
              }
              if (inside === 1 && state.output.kind !== 'closed' && !reach.aborted) {
                apply({ kind: 'abort' }, true)
              }
              if (inside === 2) {
                apply({ kind: 'closeRequested' }, true)
              }
            }
            if (last?.kind === 'takeLine') {
              event = {
                kind: 'stdoutLine',
                queuedBytes: queue.reduce((sum, bytes) => sum + bytes, 0),
              }
            }
            followUp = true
            now += random.pick([0, 0.5, 2])
          }
        }
        for (let step = 0; step < 40; step += 1) {
          now += random.pick([0, 0.5, 1, 50, 199, 200, 300, 1000])
          apply(randomEvent(random, state, reach), false)
          if (random.below(3) === 0) {
            read('between events')
          }
        }
      }
    } finally {
      executed.report()
    }
  })

  /** The stdout bytes an effect accounts for, a whole line's newline included. */
  function accountedBytes(effect: ChildEffect) {
    switch (effect.kind) {
      case 'recordAccepted':
        return effect.line.length + 1
      case 'recordInvalidLine':
        return effect.bytes + 1 + effect.restBytes
      case 'recordRefused':
      case 'recordPartialLine':
      case 'recordUnterminated':
      case 'recordDiscarded':
        return effect.bytes
      default:
        return 0
    }
  }

  test('every stdout byte is accounted for once, wherever the chunks split', () => {
    const LINES = ['{"a":1}', '"é"', '"€😀"', '[]', '', 'nope', 'é€', `"${'y'.repeat(20)}"`, '\xff']
    const sequences = runs('intake/child-lifecycle')
    const executed = executedTuples('intake/child-lifecycle', 'stdout bytes')
    const reached = new Set<string>()
    try {
      for (let seed = 1; seed <= sequences; seed += 1) {
        executed.add(seed, 1)
        const random = seeded(seed)
        const lines = Array.from({ length: random.below(8) + 1 }, () => random.pick(LINES))
        const written = lines.map((line) => (line === '\xff' ? Buffer.from([0xff]) : bytes(line)))
        const output = Buffer.concat(written.flatMap((line) => [line, bytes('\n')]))
        // Sometimes the last line has no newline.
        const printed = output.subarray(0, output.length - random.below(2))
        const events: ChildEvent[] = []
        for (let at = 0; at < printed.length;) {
          const size = random.below(24) + 1
          events.push(stdout(printed.subarray(at, at + size)))
          at += size
        }
        const { effects } = run(fresh(), [...events, { kind: 'close', code: 0 }])
        // An empty line read before any refusal is skipped, and is its newline alone.
        const accepted = effects.filter((effect) => effect.kind === 'recordAccepted').length
        const refused = lines.filter((line) => line !== '').length > accepted
        const last = lines.findIndex(
          (_, index) => lines.slice(0, index + 1).filter((line) => line !== '').length > accepted,
        )
        const skipped = lines.slice(0, refused ? last : lines.length).filter((line) => line === '')
        const endsEmpty = printed.length < output.length && lines.at(-1) === '' && !refused
        const empty = skipped.length - (endsEmpty ? 1 : 0)
        const total = effects.reduce((sum, effect) => sum + accountedBytes(effect), 0)
        const shown = JSON.stringify({ lines, sizes: events.map((e) => 'bytes' in e && e.bytes) })
        assert.strictEqual(total + empty, printed.length, `seed ${seed}: ${shown}`)
        const invalid = effects.find((effect) => effect.kind === 'recordInvalidLine')
        if (invalid?.kind === 'recordInvalidLine') {
          reached.add(invalid.restBytes > 0 ? 'invalid with a rest' : 'invalid alone')
        }
      }
    } finally {
      executed.report()
    }
    assert.deepEqual([...reached].sort(), ['invalid alone', 'invalid with a rest'])
  })

  /*
   * An operator write the CLI refused, sent to wait for its exit: `inputRefused` from whichever of
   * the write's callback and the input's `error` event comes first, then the other.
   */

  const inputRefused: ChildEvent = { kind: 'inputRefused' }
  const inputWait: ChildEvent = { kind: 'inputWait' }
  const exits = (code: number): ChildEvent => ({ kind: 'exit', code, signal: null })

  test('a refused write that waits for the exit keeps the output and records no failure', () => {
    const queued = run(fresh(), [stdout('{"a":1}\n{"b"')]).state
    const refused = transition(queued, inputRefused, T0)
    assert.deepEqual(refused.effects, [{ kind: 'armInputWait', ms: INPUT_REFUSED_EXIT_WAIT_MS }])
    assert.deepEqual(refused.state, {
      ...queued,
      input: { kind: 'refused', exitDeadline: T0 + INPUT_REFUSED_EXIT_WAIT_MS },
    })
    assert.deepEqual(readStep(refused.state, true, T0), { kind: 'frame' })
    // Output after it is accepted, not counted as output after a failure.
    const later = run(refused.state, [stdout(':2}\n')])
    assert.deepEqual(kinds(taken(later.effects)), [
      'recordRead',
      'recordAccepted',
      'enqueue',
      'wake',
    ])
    assert.strictEqual(sendCheck(refused.state)?.code, 'agent_input_closed')
  })

  test('the second notification of a refused write changes nothing, whichever it is', () => {
    const refused = transition(fresh(), inputRefused, T0).state
    const exited = run(refused, [exits(0)]).state
    for (const state of [refused, exited]) {
      for (const companion of [inputRefused, { kind: 'inputError' } as const]) {
        const result = transition(state, companion, T0 + 5)
        assert.strictEqual(result.state, state)
        assert.deepEqual(result.effects, [])
      }
    }
  })

  test('the exit decides how a turn with a refused write ends', () => {
    for (const [name, exit, code, expected] of [
      ['a clean exit', exits(0), 0, undefined],
      ['a failed exit', exits(1), 1, 'agent_process_failed'],
    ] as const) {
      const state = run(fresh(), [inputRefused, stdout('{"a":1}\n'), exit, { kind: 'close', code }])
      assert.strictEqual(failureCode(state.state), expected, name)
      assert.ok(!kinds(state.effects).includes('discardQueued'), name)
    }
    const killed = run(fresh(), [inputRefused, stdout('{"a":1}\n'), memoryExit]).state
    assert.strictEqual(killed.failure, undefined)
    assert.deepEqual(readStep(killed, true, T0), { kind: 'frame' })
    const drained = readStep(killed, false, T0 + MEMORY_EXIT_DRAIN_MS)
    assert.ok(drained.kind === 'failure' && drained.error.code === 'agent_memory_exhausted')
  })

  test('a CLI still running when the wait passes fails with the closed input and is stopped', () => {
    const refused = transition(fresh(), inputRefused, T0).state
    const early = transition(refused, inputWait, T0 + INPUT_REFUSED_EXIT_WAIT_MS - 0.5)
    assert.strictEqual(early.state, refused)
    assert.deepEqual(early.effects, [{ kind: 'armInputWait', ms: 1 }])
    const due = run(refused, [inputWait], T0 + INPUT_REFUSED_EXIT_WAIT_MS)
    assert.strictEqual(failureCode(due.state), 'agent_input_closed')
    assert.deepEqual(
      kinds(due.effects).filter((kind) => kind !== 'followUp'),
      FAIL,
    )
    // Killed for memory while it is being stopped, it is still the memory exit.
    const killed = run(due.state, [memoryExit, { kind: 'close', code: null }]).state
    assert.strictEqual(failureCode(killed), 'agent_memory_exhausted')
  })

  test('the wait ends with the exit, even one seen past the deadline before its timer', () => {
    const late = T0 + INPUT_REFUSED_EXIT_WAIT_MS
    const exited = run(fresh(), [inputRefused, exits(0)]).state
    const closed = run(exited, [{ kind: 'close', code: 0 }]).state
    const passed = run(run(fresh(), [inputRefused]).state, [exits(0)], late).state
    for (const state of [exited, closed, passed]) {
      const result = transition(state, inputWait, late)
      assert.strictEqual(result.state, state)
      assert.deepEqual(result.effects, [])
    }
  })

  test('a write refused only once the CLI has exited keeps the output and starts no wait', () => {
    const exited = run(fresh(), [stdout('{"a":1}\n'), exits(0)]).state
    const refused = transition(exited, inputRefused, T0)
    assert.deepEqual(refused.effects, [])
    assert.strictEqual(refused.state.failure, undefined)
    assert.strictEqual(sendCheck(refused.state)?.code, 'agent_input_closed')
  })

  test('an earlier failure or a later cancellation wins over a refused write', () => {
    const limited = run(fresh(), [stdout('x'.repeat(17)), inputRefused])
    assert.strictEqual(failureCode(limited.state), 'agent_frame_capacity')
    assert.ok(!kinds(limited.effects).includes('armInputWait'))
    const cancelled = run(fresh(), [inputRefused, { kind: 'abort' }]).state
    assert.strictEqual(failureCode(cancelled), 'agent_cancelled')
    const waited = run(cancelled, [inputWait], T0 + INPUT_REFUSED_EXIT_WAIT_MS)
    assert.strictEqual(failureCode(waited.state), 'agent_cancelled')
    assert.deepEqual(waited.effects, [])
  })

  test('the failure a read reports for a closed input is the one the close replaced', () => {
    const state = run(fresh(), [
      { kind: 'inputError' },
      memoryExit,
      { kind: 'close', code: null },
    ]).state
    assert.ok(state.failure instanceof NativeSessionError)
    assert.strictEqual(state.failure.code, 'agent_memory_exhausted')
  })
})
