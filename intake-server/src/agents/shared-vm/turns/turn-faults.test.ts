import { PassThrough } from 'node:stream'
import { assert, describe, expect, test } from 'vitest'
import { NativeSessionError, VmWorkerLost } from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { Frames, RunnerFrameError } from '#/agents/shared-vm/frames.ts'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  askTurnFaults,
  deliveryFailure,
  GuestTurnRefusal,
  INBOX_READ_FAILED,
  logSettledInterruption,
  probeRefusals,
  readInboxReply,
  readRefusal,
  refusalOf,
  sendRefusal,
  speaksTurnFaults,
  stoppedTurnFailure,
  throwRefusal,
  turnInbox,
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
      [new RunnerFrameError('runner_frame_truncated'), 'agent_vm_unavailable', undefined],
      [new RunnerFrameError('runner_disconnected'), 'agent_vm_unavailable', undefined],
      [refused('invalid_manifest'), 'agent_input_invalid', 'agent_input_invalid'],
      [refused('runner_frame_limit'), 'agent_frame_capacity', 'agent_frame_capacity'],
      [refused('runner_disconnected'), 'agent_vm_unavailable', 'agent_vm_unavailable'],
      [refused('worker_unconfirmed'), undefined, undefined],
      [refused('agent_admission_timeout'), undefined, undefined],
      [new Error('private text'), undefined, undefined],
    ]
    for (const [error, pending, stopped] of cases) {
      assert.strictEqual(turnInterruption(error)?.code, pending, String(error))
      const failure = stoppedTurnFailure(error)
      const { cause } = failure as { cause?: NativeSessionError }
      assert.deepEqual(
        [failure.code, cause?.code],
        ['agent_process_failed', stopped],
        String(error),
      )
      const named = stopped !== undefined && stopped !== 'agent_vm_unavailable'
      assert.strictEqual(failure instanceof VmWorkerLost, !named, String(error))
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

  test('the ask is added only for a guest that offered it', () => {
    assert.deepEqual(askTurnFaults(true), { turn_faults: 1 })
    assert.deepEqual(askTurnFaults(false), {})
  })

  test('a refused turn ends with its refusal, and any other frame passes', () => {
    assert.throws(() => throwRefusal({ turn_refused: 'invalid_turn' }), /^guest_turn_refused$/)
    throwRefusal({ done: true })
  })

  test('each refused probe is no answer, and is logged only when its code changes', (t) => {
    const logs = captureLogs(t)
    const check = probeRefusals('attempt-1')
    for (const code of ['invalid_probe', 'invalid_probe', 'turn_outcome_missing']) {
      assert.throws(() => check({ turn_refused: code }), /^guest_turn_refused$/)
    }
    check({ terminalOutcome: 'worker_removed' })
    assert.deepEqual(
      logs.records.map(({ event, attempt_id, refusal }) => [event, attempt_id, refusal]),
      [
        ['vm_probe_refused', 'attempt-1', 'invalid_probe'],
        ['vm_probe_refused', 'attempt-1', 'turn_outcome_missing'],
      ],
    )
  })

  describe("the coordinator's inbox reads", () => {
    const delivery = { outcome: 'agent_turn_failed', cause: 'agent_delivery_failed' } as const
    const lost = new Error('lost the pool')

    function inbox(reportsFailure: boolean, signal = new AbortController().signal) {
      const reads = [async () => 'item', async () => undefined, () => Promise.reject(lost)]
      return turnInbox({
        attemptId: 'attempt-1',
        reportsFailure,
        signal,
        nextDelivery: () => reads.shift()!(),
      })
    }

    test('a failed read is reported once and makes the delivery failure this side’s own', async (t) => {
      const logs = captureLogs(t)
      const reads = inbox(true)
      assert.strictEqual(await reads.next(), 'item')
      assert.strictEqual(await reads.next(), undefined)
      assert.strictEqual((reads.endError(delivery) as NativeSessionError).code, 'agent_turn_failed')
      assert.strictEqual(await reads.next(), 'read_failed')
      assert.strictEqual(
        (reads.endError(delivery) as NativeSessionError).code,
        'agent_delivery_failed',
      )
      // Any other end stands, failed read or not.
      assert.strictEqual(
        (reads.endError({ outcome: 'agent_turn_failed' }) as NativeSessionError).code,
        'agent_turn_failed',
      )
      assert.deepEqual(
        logs.records.map(({ event, attempt_id }) => [event, attempt_id]),
        [['vm_inbox_read_failed', 'attempt-1']],
      )
    })

    test('a guest that takes no report, or a cancelled turn, gets the rejection', async () => {
      for (const reads of [inbox(false), inbox(true, AbortSignal.abort())]) {
        await reads.next()
        await reads.next()
        await expect(reads.next()).rejects.toBe(lost)
        assert.strictEqual(
          (reads.endError(delivery) as NativeSessionError).code,
          'agent_turn_failed',
        )
      }
    })
  })

  test('an interruption a probe settled is logged with its attempt', (t) => {
    const logs = captureLogs(t)
    logSettledInterruption('attempt-1', new RunnerFrameError('runner_disconnected'))
    assert.deepEqual(
      logs.records.map(({ event, attempt_id }) => [event, attempt_id]),
      [['vm_turn_interrupted', 'attempt-1']],
    )
  })
})
