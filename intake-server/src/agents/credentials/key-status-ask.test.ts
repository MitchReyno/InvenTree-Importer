import { manualClock, useClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { STATUS_REQUEST_TIMEOUT_MS } from '#/agents/providers/provider-status-channel.ts'
import type { WorkerCommandAnswer } from './credential-command-channel.ts'
import type { CredentialCommandContext } from './credential-commands.service.ts'
import { askKeyStatus, BUSY_RETRY_MS } from './key-status-ask.ts'

describe('key-status-ask', () => {
  const VERSION = '20000000-0000-4000-8000-000000000002'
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
    assert.deepStrictEqual(budgets, [2000, 1900, 1800])
  })

  test('a worker busy for the whole deadline ends in its busy answer, not a wait without end', async (t) => {
    const manual = manualClock()
    useClock(t, manual.clock)
    const { worker, budgets } = scriptedWorker([busy])

    const answer = await settle(manual, askKeyStatus(worker, 'claude', VERSION))

    assert.deepStrictEqual(answer, busy)
    assert.strictEqual(budgets.length, 20)
    assert.strictEqual(budgets.at(-1), 100)
    assert.ok(manual.clock.now() <= STATUS_REQUEST_TIMEOUT_MS + BUSY_RETRY_MS)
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
