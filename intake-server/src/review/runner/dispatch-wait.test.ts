import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { captureLogs } from '#test/support/logs.ts'
import {
  dispatchWaits,
  dispatchWhenReady,
  durableDispatch,
  exitOnceStopped,
  type DurableRuntime,
  LONGEST_RETRY_MS,
  retryDelayMs,
  waitReason,
  type DispatchAttempt,
} from './dispatch-wait.ts'

useSystemClock()

describe('dispatch-wait', () => {
  describe('waitReason', () => {
    function coded(code: string) {
      return Object.assign(new Error('database said no'), { code })
    }

    test('a refused or unreadable writer waits; it can pass by itself or be put right', () => {
      assert.strictEqual(
        waitReason(new Error('writer_identity_changed')),
        'writer_identity_changed',
      )
      assert.strictEqual(
        waitReason(new Error('writer_identity_unreadable', { cause: new Error('502') })),
        'writer_identity_unreadable',
      )
    })

    test('a server whose version is unsupported or unreadable waits', () => {
      for (const reason of ['server_version_unsupported', 'server_version_unreadable']) {
        assert.strictEqual(waitReason(new Error(reason)), reason)
      }
    })

    test('a lost or refused database connection waits', () => {
      for (const error of [
        coded('ECONNREFUSED'),
        coded('ECONNRESET'),
        coded('ETIMEDOUT'),
        coded('08006'),
        coded('08001'),
        coded('57P01'),
        coded('57P03'),
        coded('53300'),
        coded('40001'),
        coded('40P01'),
        coded('28P01'),
        coded('28000'),
        coded('57014'),
        coded('25P03'),
        coded('55P03'),
        coded('57P05'),
        coded('53100'),
        coded('53200'),
        new Error('Connection terminated unexpectedly'),
        new Error('Connection terminated due to connection timeout'),
        new Error('timeout exceeded when trying to connect'),
      ]) {
        assert.strictEqual(waitReason(error), 'database_unavailable', String(error))
      }
    })

    test('a permanent refusal is not a wait, so it fails as before', () => {
      for (const error of [
        new Error('apply_runner_profile_refused'),
        new Error('manual_dispatch_authority_missing'),
        new Error('manual_dispatch_binding_mismatch'),
        new Error('verification_only_runner_not_switched'),
        coded('23505'),
        coded('42501'),
        coded('57P04'),
        coded('40003'),
        coded('58030'),
        coded('XX000'),
        new Error('Connection terminated by policy'),
        'writer_identity_changed',
        null,
      ]) {
        assert.strictEqual(waitReason(error), null, String(error))
      }
    })
  })

  describe('retryDelayMs', () => {
    test('doubles from two seconds and stays at a minute', () => {
      assert.deepEqual(
        [0, 1, 2, 3, 4, 5, 6, 40, 5000].map(retryDelayMs),
        [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000],
      )
      assert.strictEqual(LONGEST_RETRY_MS, 60000)
    })
  })

  describe('dispatchWhenReady', () => {
    test('waits with backoff between attempts and returns the first decision', async () => {
      const outcomes: DispatchAttempt<string>[] = [
        { kind: 'waiting', reason: 'writer_identity_unreadable' },
        { kind: 'waiting', reason: 'writer_identity_changed' },
        { kind: 'waiting', reason: 'database_unavailable' },
        { kind: 'decided', result: 'settled' },
        { kind: 'decided', result: 'never reached' },
      ]
      const events: string[] = []
      const result = await dispatchWhenReady(
        async () => {
          const next = outcomes.shift()!
          events.push(next.kind === 'waiting' ? `attempt:${next.reason}` : 'attempt:decided')
          return next
        },
        async (ms) => {
          events.push(`wait:${ms}`)
        },
      )
      assert.strictEqual(result, 'settled')
      assert.deepEqual(events, [
        'attempt:writer_identity_unreadable',
        'wait:2000',
        'attempt:writer_identity_changed',
        'wait:4000',
        'attempt:database_unavailable',
        'wait:8000',
        'attempt:decided',
      ])
    })

    test('a decision on the first attempt never waits', async () => {
      let waits = 0
      const result = await dispatchWhenReady(
        async () => ({ kind: 'decided', result: 7 }) as const,
        async () => {
          waits += 1
        },
      )
      assert.strictEqual(result, 7)
      assert.strictEqual(waits, 0)
    })

    test('a failed attempt fails the dispatch without another attempt', async () => {
      let attempts = 0
      const failed = await dispatchWhenReady(
        async () => {
          attempts += 1
          throw new Error('manual_dispatch_binding_mismatch')
        },
        async () => undefined,
      ).then(
        () => null,
        (error: unknown) => error,
      )
      assert.ok(failed instanceof Error)
      assert.strictEqual(failed.message, 'manual_dispatch_binding_mismatch')
      assert.strictEqual(attempts, 1)
    })
  })

  describe('durableDispatch', () => {
    /** Records each step by name and each sleep, as a workflow engine would journal them. */
    function journal() {
      const entries: string[] = []
      const runtime: DurableRuntime = {
        async runStep(step, options) {
          entries.push(`step:${options.name}:${options.retriesAllowed}`)
          return step()
        },
        async sleep(ms) {
          entries.push(`sleep:${ms}`)
        },
      }
      return { entries, runtime }
    }

    test('every attempt is a step that is never retried, and every pause a durable sleep', async (t) => {
      const logs = captureLogs(t, { keep: (record) => String(record.event).startsWith('manual_') })
      const { entries, runtime } = journal()
      const outcomes: DispatchAttempt<string>[] = [
        { kind: 'waiting', reason: 'writer_identity_changed' },
        { kind: 'waiting', reason: 'writer_identity_changed' },
        { kind: 'decided', result: 'applied' },
      ]
      const waits = dispatchWaits()
      const result = await durableDispatch(runtime, 'stock:one', waits, async () =>
        outcomes.shift()!,
      )
      assert.strictEqual(result, 'applied')
      assert.deepEqual(entries, [
        'step:manualDispatchAttempt:false',
        'sleep:2000',
        'step:manualDispatchAttempt:false',
        'sleep:4000',
        'step:manualDispatchAttempt:false',
      ])
      // One record when the wait starts and one when it ends, not one per attempt.
      assert.deepEqual(
        logs.records.map((record) => [record.event, record.workflow_id, record.reason]),
        [
          ['manual_dispatch_waiting', 'stock:one', 'writer_identity_changed'],
          ['manual_dispatch_resumed', 'stock:one', undefined],
        ],
      )
    })

    test('a dispatch that never waited logs nothing, and a failed one forgets its wait', async (t) => {
      const logs = captureLogs(t, { keep: (record) => String(record.event).startsWith('manual_') })
      const waits = dispatchWaits()
      assert.strictEqual(
        await durableDispatch(journal().runtime, 'stock:two', waits, async () => ({
          kind: 'decided' as const,
          result: 1,
        })),
        1,
      )
      const outcomes: (DispatchAttempt<number> | Error)[] = [
        { kind: 'waiting', reason: 'writer_identity_unreadable' },
        new Error('manual_dispatch_binding_mismatch'),
      ]
      const failed = await durableDispatch(journal().runtime, 'stock:three', waits, async () => {
        const next = outcomes.shift()!
        if (next instanceof Error) {
          throw next
        }
        return next
      }).then(
        () => null,
        (error: unknown) => error,
      )
      assert.ok(failed instanceof Error)
      // Its next delivery waits afresh, so it is recorded again.
      const again: DispatchAttempt<number>[] = [
        { kind: 'waiting', reason: 'writer_identity_unreadable' },
        { kind: 'decided', result: 3 },
      ]
      await durableDispatch(journal().runtime, 'stock:three', waits, async () => again.shift()!)
      assert.deepEqual(
        logs.records.map((record) => record.event),
        ['manual_dispatch_waiting', 'manual_dispatch_waiting', 'manual_dispatch_resumed'],
      )
    })
  })
  describe('exitOnceStopped', () => {
    test('ends the process once main has stopped, and not while it runs', async () => {
      const order: string[] = []
      let finish = () => {}
      const running = exitOnceStopped(
        () =>
          new Promise<void>((resolve) => {
            finish = () => {
              order.push('stopped')
              resolve()
            }
          }),
        () => order.push('exit'),
      )
      await Promise.resolve()
      assert.deepEqual(order, [])
      finish()
      await running
      assert.deepEqual(order, ['stopped', 'exit'])
    })

    test('leaves a failed main to the entrypoint without ending the process', async () => {
      let exited = false
      const failure = new Error('manual_runner_configuration_required')
      try {
        await exitOnceStopped(
          () => Promise.reject(failure),
          () => {
            exited = true
          },
        )
        assert.fail('a failed main must reject')
      } catch (error) {
        assert.strictEqual(error, failure)
      }
      assert.strictEqual(exited, false)
    })
  })
})
