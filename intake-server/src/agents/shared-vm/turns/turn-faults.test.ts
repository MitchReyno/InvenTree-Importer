import { PassThrough } from 'node:stream'
import { assert, describe, test } from 'vitest'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { Frames, RunnerFrameError } from '#/agents/shared-vm/frames.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  deliveryFailure,
  GuestTurnRefusal,
  INBOX_READ_FAILED,
  readInboxReply,
  readRefusal,
  refusalOf,
  sendRefusal,
  speaksTurnFaults,
  stoppedTurnInterruption,
  turnInterruption,
} from './turn-faults.ts'

useSystemClock()

describe('turn-faults', () => {
  test('only this version of the frames is spoken', () => {
    assert.deepEqual([1, 2, 0, true, '1', undefined, { version: 1 }].map(speaksTurnFaults), [
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ])
  })

  test('a refusal names a typed error by its code and any other as unclassified', () => {
    const truncated = new RunnerFrameError('runner_frame_truncated')
    const malformed = new RunnerFrameError('invalid_runner_frame')
    const cases: [unknown, string][] = [
      [new GuestTurnRefusal('invalid_profile'), 'invalid_profile'],
      [malformed, 'invalid_runner_frame'],
      // The tool worker's bad frame is named; its lost connection is not the coordinator's.
      [new ResearchReapPendingError({ cause: malformed }), 'invalid_runner_frame'],
      [new ResearchReapPendingError({ cause: truncated }), 'worker_unconfirmed'],
      [new ResearchReapPendingError(), 'worker_unconfirmed'],
      [new Error('private text'), 'unclassified'],
      [new NativeSessionError('agent_admission_timeout'), 'unclassified'],
      ['private text', 'unclassified'],
    ]
    for (const [error, code] of cases) {
      assert.strictEqual(refusalOf(error), code)
    }
  })

  test('each side reads the refusal the other sends, and an unlisted code as unclassified', async () => {
    const wire = new PassThrough()
    const frames = new Frames(wire)
    await sendRefusal(wire, frames, new GuestTurnRefusal('invalid_manifest'))
    const frame = await frames.read()
    assert.deepEqual(frame, { turn_refused: 'invalid_manifest' })
    assert.strictEqual(readRefusal(frame)?.refusal, 'invalid_manifest')
    for (const value of ['constructor', 'a newer code', 7, null]) {
      assert.strictEqual(readRefusal({ turn_refused: value })?.refusal, 'unclassified')
    }
    assert.strictEqual(readRefusal({ done: true }), undefined)
  })

  test('a refusal is dropped on a closed connection and waits a second for a peer that stopped reading', async (t) => {
    const time = manualClock()
    useClock(t, time.clock)
    const closed = new PassThrough()
    const closedFrames = new Frames(closed)
    closed.destroy()
    await sendRefusal(closed, closedFrames, new Error('late'))

    const full = new PassThrough({ highWaterMark: 1 })
    const frames = new Frames(full)
    full.write(Buffer.alloc(64))
    let ended = false
    const sending = sendRefusal(full, frames, new Error('stuck')).then(() => {
      ended = true
    })
    time.advance(999)
    await new Promise((resolve) => setImmediate(resolve))
    assert.strictEqual(ended, false)
    time.advance(1)
    await sending
    assert.deepEqual(time.pendingTimers(), [])
  })

  test('an interruption is stored by the code of what cut the turn short', () => {
    const refused = (code: string) => readRefusal({ turn_refused: code })
    const cases: [unknown, string | undefined, string | undefined][] = [
      // The error, its code while the turn is unconfirmed, and once its guest is known gone.
      [new RunnerFrameError('runner_frame_limit'), 'agent_frame_capacity', 'agent_frame_capacity'],
      [
        new RunnerFrameError('invalid_runner_frame'),
        'agent_protocol_invalid',
        'agent_protocol_invalid',
      ],
      [new RunnerFrameError('runner_frame_truncated'), 'agent_truncated_frame', undefined],
      [new RunnerFrameError('runner_disconnected'), 'agent_vm_unavailable', undefined],
      [refused('invalid_manifest'), 'agent_input_invalid', 'agent_input_invalid'],
      [refused('runner_frame_limit'), 'agent_frame_capacity', 'agent_frame_capacity'],
      [refused('worker_unconfirmed'), undefined, undefined],
      [refused('agent_admission_timeout'), undefined, undefined],
      [new Error('private text'), undefined, undefined],
    ]
    for (const [error, pending, stopped] of cases) {
      assert.strictEqual(turnInterruption(error)?.code, pending, String(error))
      assert.strictEqual(stoppedTurnInterruption(error)?.code, stopped, String(error))
    }
  })

  test('an inbox reply gives its item, none, or the delivery failure the coordinator reports', () => {
    assert.deepEqual(readInboxReply({ text: 'hello', seq: '7' }), { text: 'hello', seq: 7n })
    assert.strictEqual(readInboxReply({}), undefined)
    assert.throws(() => readInboxReply(INBOX_READ_FAILED), /^agent_delivery_failed$/)
  })

  test("only a turn that ended for its failed delivery settles as one; the provider's own error stands", () => {
    const delivery = { outcome: 'agent_turn_failed', cause: 'agent_delivery_failed' } as const
    assert.strictEqual(deliveryFailure(delivery)?.code, 'agent_delivery_failed')
    assert.strictEqual(
      deliveryFailure({ ...delivery, providerError: { kind: 'overloaded' } as never }),
      undefined,
    )
    assert.strictEqual(deliveryFailure({ outcome: 'agent_turn_failed' }), undefined)
    assert.strictEqual(deliveryFailure({ outcome: 'done' }), undefined)
    assert.strictEqual(
      deliveryFailure({ outcome: 'agent_tool_refused', cause: 'agent_delivery_failed' }),
      undefined,
    )
  })
})
