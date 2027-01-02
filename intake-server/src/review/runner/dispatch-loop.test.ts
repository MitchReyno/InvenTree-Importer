import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import { dispatchLoop, type DispatchSteps } from './dispatch-loop.ts'
import type { DispatchAttempt } from './dispatch-wait.ts'
import { RunnerLockLostError } from './runner-lock.ts'
import { WriterBusyError } from './runner.service.ts'

useSystemClock()

interface Dispatch {
  id: string
  runId: string
}

/** What one call does: gives a value, or throws. */
type Scripted<T> = T | Error

const DECIDED: DispatchAttempt<unknown> = { kind: 'decided', result: null }
const UNREADABLE: DispatchAttempt<unknown> = {
  kind: 'waiting',
  reason: 'writer_identity_unreadable',
}
const LOST = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })

/** A loop over a queue in memory, which stops once it finds the queue empty. */
function loop({
  queue = [] as string[],
  recover = [] as Scripted<void>[],
  next = [] as Error[],
  attempts = [] as Scripted<DispatchAttempt<unknown>>[],
  refuse = [] as Scripted<void>[],
  stopDuring = '',
}) {
  const calls: string[] = []
  let stopped = false
  const take = <T>(call: string, script: Scripted<T>[], otherwise: T): T => {
    calls.push(call)
    stopped ||= call === stopDuring
    const given = script.length ? script.shift()! : otherwise
    if (given instanceof Error) {
      throw given
    }
    return given
  }
  const decided = (dispatch: Dispatch) => {
    queue.splice(queue.indexOf(dispatch.id), 1)
  }
  const steps: DispatchSteps<Dispatch> = {
    recover: async () => take('recover', recover, undefined),
    next: async () => {
      take<void>('next', next, undefined)
      return queue.length ? { id: queue[0], runId: `run-${queue[0]}` } : undefined
    },
    attempt: async (dispatch) => {
      const outcome = take(`attempt ${dispatch.id}`, attempts, DECIDED)
      if (outcome.kind === 'decided') {
        decided(dispatch)
      }
      return outcome
    },
    refuse: async (dispatch) => {
      take(`refuse ${dispatch.id}`, refuse, undefined)
      decided(dispatch)
    },
  }
  const lifecycle = {
    stopping: () => stopped,
    pause: async (ms: number) => {
      calls.push(`pause ${ms}`)
      stopped ||= ms === 500
    },
  }
  const running = dispatchLoop(steps, lifecycle, () => calls.push('recovered'))
  return { calls, running }
}

describe('dispatch-loop', () => {
  test('dispatches are taken oldest first, once an earlier runner’s are settled', async () => {
    const { calls, running } = loop({ queue: ['a', 'b'] })
    await running
    assert.deepEqual(calls, [
      'recover',
      'recovered',
      'next',
      'attempt a',
      'next',
      'attempt b',
      'next',
      'pause 500',
    ])
  })

  test('nothing is taken while an earlier runner’s apply may still send', async (t) => {
    const logs = captureLogs(t)
    const { calls, running } = loop({
      queue: ['a'],
      recover: [new WriterBusyError(), new WriterBusyError(), LOST],
    })
    await running
    assert.deepEqual(calls.slice(0, 9), [
      'recover',
      'pause 2000',
      'recover',
      'pause 4000',
      'recover',
      'pause 8000',
      'recover',
      'recovered',
      'next',
    ])
    assert.deepEqual(
      logs.records.map(({ event, read, reason }) => [event, read, reason]),
      [
        ['manual_dispatch_read_waiting', 'claimed', 'apply_writer_busy'],
        ['manual_dispatch_read_resumed', 'claimed', undefined],
      ],
    )
  })

  test('a waiting dispatch is tried again after longer pauses, and holds back those behind it', async (t) => {
    const logs = captureLogs(t)
    const { calls, running } = loop({
      queue: ['a', 'b'],
      attempts: [UNREADABLE, { kind: 'waiting', reason: 'database_unavailable' }, DECIDED],
    })
    await running
    assert.deepEqual(calls.slice(2, 10), [
      'next',
      'attempt a',
      'pause 2000',
      'attempt a',
      'pause 4000',
      'attempt a',
      'next',
      'attempt b',
    ])
    // One record when the wait starts and one when it ends, not one per attempt.
    assert.deepEqual(
      logs.records.map(({ event, dispatch_id, reason }) => [event, dispatch_id, reason]),
      [
        ['manual_dispatch_waiting', 'a', 'writer_identity_unreadable'],
        ['manual_dispatch_resumed', 'a', undefined],
      ],
    )
  })

  test('one that fails for good is settled, and the next is taken', async (t) => {
    const logs = captureLogs(t)
    const { calls, running } = loop({
      queue: ['a', 'b'],
      attempts: [new Error('manual_dispatch_binding_mismatch')],
    })
    await running
    assert.deepEqual(calls.slice(2, 7), ['next', 'attempt a', 'refuse a', 'next', 'attempt b'])
    const failed = logs.records.filter(({ event }) => event === 'manual_dispatch_failed')
    assert.deepEqual(
      failed.map(({ dispatch_id, run_id }) => [dispatch_id, run_id]),
      [['a', 'run-a']],
    )
  })

  test('one that can’t be settled is tried again', async () => {
    const broken = new Error('manual_dispatch_binding_mismatch')
    const { calls, running } = loop({
      queue: ['a'],
      attempts: [broken, broken, broken],
      refuse: [LOST, new Error('disk')],
    })
    await running
    assert.deepEqual(calls.slice(3, 11), [
      'attempt a',
      'refuse a',
      'pause 2000',
      'attempt a',
      'refuse a',
      'pause 4000',
      'attempt a',
      'refuse a',
    ])
  })

  test('a failed read of the queue is tried again', async () => {
    const { calls, running } = loop({ queue: ['a'], next: [LOST] })
    await running
    assert.deepEqual(calls.slice(2, 6), ['next', 'pause 2000', 'next', 'attempt a'])
  })

  for (const during of ['recover', 'next', 'attempts', 'refuse'] as const) {
    test(`a lost lock during ${during} ends the runner with nothing more done`, async () => {
      const lost = new RunnerLockLostError()
      const attempts = during === 'refuse' ? [new Error('odd')] : []
      const { calls, running } = loop({ queue: ['a'], attempts, [during]: [lost] })
      await expect(running).rejects.toBe(lost)
      const last = { recover: 'recover', next: 'next', attempts: 'attempt a', refuse: 'refuse a' }
      assert.strictEqual(calls.at(-1), last[during])
    })
  }

  test('a runner with the wrong configuration ends, leaving its dispatch queued', async () => {
    const queue = ['a']
    const { calls, running } = loop({
      queue,
      attempts: [new Error('apply_runner_profile_refused')],
    })
    await expect(running).rejects.toThrow('apply_runner_profile_refused')
    assert.strictEqual(calls.at(-1), 'attempt a')
    assert.deepEqual(queue, ['a'])
  })

  for (const stopDuring of ['recover', 'next', 'attempt a']) {
    test(`a stop during ${stopDuring} ends the loop after it`, async () => {
      const { calls, running } = loop({ queue: ['a', 'b'], attempts: [UNREADABLE], stopDuring })
      await running
      assert.strictEqual(calls.at(-1), stopDuring)
    })
  }
})
