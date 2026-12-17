import { manualClock, useClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { STATUS_REQUEST_TIMEOUT_MS } from '#/agents/providers/provider-status-channel.ts'
import type { WorkerCommandAnswer } from './credential-command-channel.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import { askKeyStatus, BUSY_RETRY_MS } from './key-status-ask.ts'

describe('key-status-ask', () => {
  // A version ID as the command parser takes it: 32 lowercase hex characters.
  const VERSION = 'a'.repeat(32)
  const busy: WorkerCommandAnswer = { provider: 'claude', outcome: 'busy' }
  const refused: WorkerCommandAnswer = {
    provider: 'claude',
    kind: 'key',
    outcome: 'checked',
    version_id: VERSION,
    result: 'refused',
    checked_at: '2026-12-18T00:00:00.000Z',
    saved_at: '2026-12-17T00:00:00.000Z',
  }

  /** A worker that gives `answers` in turn, then the last one again; it records each budget. */
  function scriptedWorker(answers: (WorkerCommandAnswer | undefined)[]) {
    const budgets: number[] = []
    const commands: unknown[] = []
    const worker: CredentialCommandContext['worker'] = {
      send: (command, dispatchKey, budgetMs) => {
        assert.strictEqual(dispatchKey, null)
        commands.push(command)
        budgets.push(budgetMs)
        return Promise.resolve(answers[Math.min(budgets.length, answers.length) - 1])
      },
    }
    return { worker, budgets, commands }
  }

  /** Runs the retry waits to their end on the manual clock. */
  async function settle<T>(manual: ReturnType<typeof manualClock>, work: Promise<T>) {
    let done = false
    void work.finally(() => {
      done = true
    })
    for (let step = 0; !done && step < 100; step += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      manual.advance(BUSY_RETRY_MS)
    }
    return work
  }

  test('an answer at the first ask is returned, with the whole status deadline as its budget', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { worker, budgets, commands } = scriptedWorker([refused])

    const answer = await settle(manual, askKeyStatus(worker, 'claude', VERSION))

    assert.deepStrictEqual(answer, refused)
    assert.deepStrictEqual(budgets, [STATUS_REQUEST_TIMEOUT_MS])
    assert.deepStrictEqual(commands, [
      { provider: 'claude', action: 'status', kind: 'key', version_id: VERSION },
    ])
  })

  test('a busy worker is asked again after a wait, within what is left of the deadline', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { worker, budgets } = scriptedWorker([busy, busy, refused])

    const answer = await settle(manual, askKeyStatus(worker, 'claude', VERSION))

    assert.deepStrictEqual(answer, refused)
    assert.deepStrictEqual(budgets, [2000, 1750, 1500])
  })

  test('a worker busy for the whole deadline ends in its busy answer, not a wait without end', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { worker, budgets } = scriptedWorker([busy])

    const answer = await settle(manual, askKeyStatus(worker, 'claude', VERSION))

    assert.deepStrictEqual(answer, busy)
    assert.strictEqual(budgets.length, 8)
    // The last ask still leaves the worker more than its reply margin (150 ms).
    assert.strictEqual(budgets.at(-1), 250)
    assert.ok(manual.clock.now() <= STATUS_REQUEST_TIMEOUT_MS + BUSY_RETRY_MS)
  })

  test('every budget is whole milliseconds on a clock that reads fractions', async (t) => {
    // The channel refuses an expiry that is not an integer (`openMessage`).
    const manual = manualClock(0.4)
    useClock(t, manual.clock)
    const { worker, budgets } = scriptedWorker([busy, busy, refused])
    const slow: typeof worker = {
      send: (...sent) => {
        manual.stepNow(0.3)
        return worker.send(...sent)
      },
    }

    const answer = await settle(manual, askKeyStatus(slow, 'claude', VERSION))

    assert.deepStrictEqual(answer, refused)
    assert.deepStrictEqual(budgets, [2000, 1749, 1499])
  })

  test('a wait that ends late sends no ask the worker has no time to answer', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { worker, budgets } = scriptedWorker([busy, refused])
    const stalled: typeof worker = {
      send: async (...sent) => {
        const answer = await worker.send(...sent)
        // The busy answer comes with 400 ms left, and the wait then overruns by 100 ms.
        manual.stepNow(budgets.length === 1 ? 1700 : 0)
        return answer
      },
    }

    const answer = await settle(manual, askKeyStatus(stalled, 'claude', VERSION))

    // 50 ms would be left: under the reply margin, so the busy answer stands.
    assert.deepStrictEqual(answer, busy)
    assert.deepStrictEqual(budgets, [2000])
  })

  test('a read that starts later has its own deadline, whatever an earlier read has left', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const early = scriptedWorker([busy])
    const late = scriptedWorker([busy, refused])

    const first = askKeyStatus(early.worker, 'claude', VERSION)
    await new Promise((resolve) => setImmediate(resolve))
    manual.advance(1700)
    const second = askKeyStatus(late.worker, 'claude', VERSION)

    assert.deepStrictEqual(await settle(manual, second), refused)
    assert.deepStrictEqual(late.budgets, [2000, 1750])
    assert.deepStrictEqual(await settle(manual, first), busy)
  })

  test('no reply, or an answer other than busy, is not asked again', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const silent = scriptedWorker([undefined])
    const unsent = scriptedWorker([{ provider: 'claude', outcome: 'not_sent' }])

    assert.strictEqual(
      await settle(manual, askKeyStatus(silent.worker, 'claude', VERSION)),
      undefined,
    )
    const answer = await settle(manual, askKeyStatus(unsent.worker, 'claude', VERSION))

    assert.strictEqual(answer?.outcome, 'not_sent')
    assert.strictEqual(silent.budgets.length, 1)
    assert.strictEqual(unsent.budgets.length, 1)
  })
})
