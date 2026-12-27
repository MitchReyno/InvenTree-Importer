import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import type { SessionStateDto } from '@invimport/contracts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recordingScheduler, readContinuation, send } from '#test/support/continuation.ts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { NativeSessionError, VmWorkerLost } from '#/agents/failures/failure-model.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { interruptSession, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { transaction } from '#/db/database.ts'

useSystemClock()

describe('crashed-turns', () => {
  const ENDINGS = ['crash', 'finish', 'timeout', 'shutdown', 'vmLost'] as const
  type Ending = (typeof ENDINGS)[number]

  async function world(t: Parameters<typeof testCleanup>[0]) {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    return worldOf(fixture)
  }

  async function worldOf(fixture: Awaited<ReturnType<typeof processingFixture>>) {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    const { attempt, job } = session

    /** Runs the session's next claim; `ran` says whether a turn started. */
    async function turn(ending: Ending, during: () => Promise<unknown> = async () => undefined) {
      const root = await mkdtemp(join(tmpdir(), 'crashed-turns-'))
      const worker = new AbortController()
      let ran = false
      try {
        const state = await runSessionTurn(
          {
            pool: fixture.runner.pool,
            config: fixture.config,
            host: {
              stateRoot: root,
              env: {},
              claudeExecutable: '/unused',
              codexExecutable: '/unused',
            },
            toolUrl: 'http://127.0.0.1:1',
            drivers: {
              'synthetic-session/1': async () => {
                ran = true
                await during()
                if (ending === 'crash') {
                  throw new NativeSessionError('agent_process_failed')
                }
                if (ending === 'vmLost') {
                  throw new VmWorkerLost()
                }
                if (ending === 'timeout') {
                  throw new NativeSessionError('agent_turn_failed', {
                    cause: new NativeSessionError('agent_admission_timeout'),
                  })
                }
                if (ending === 'shutdown') {
                  worker.abort()
                  throw new NativeSessionError('agent_process_failed')
                }
              },
            },
          },
          attempt,
          worker.signal,
        )
        return { state, ran }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }

    /** One pass of the wake sweep: whether it queued this session. */
    async function sweep() {
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      return enqueued.includes(attempt)
    }

    async function state() {
      const rows = await fixture.db.pool.query<{ session_state: SessionStateDto; count: number }>(
        'SELECT session_state, crashed_turns AS count FROM agent_session WHERE attempt_id=$1',
        [attempt],
      )
      return { state: rows.rows[0].session_state, crashed: rows.rows[0].count }
    }

    return {
      fixture,
      capture,
      session,
      turn,
      sweep,
      state,
      message: () => send(fixture, capture.batch.id, job, attempt),
    }
  }

  test('a session that keeps crashing on a message is woken twice, then fails', async (t) => {
    const { fixture, capture, session, turn, sweep, state, message } = await world(t)
    await message()

    // A session's first turn is its command's, not the sweep's.
    let turns = Number((await turn('crash')).ran)
    // Without a limit every pass wakes it again, so the passes are bounded here.
    for (let pass = 0; pass < 6 && (await sweep()); pass++) {
      const { ran } = await turn('crash')
      turns += Number(ran)
    }

    assert.strictEqual(turns, 3)
    assert.deepEqual(await state(), { state: 'failed', crashed: 3 })
    const failures = await fixture.db.pool.query<{ code: string }>(
      "SELECT diagnostic->>'code' AS code FROM agent_session_failure WHERE attempt_id=$1 ORDER BY turn_count",
      [session.attempt],
    )
    assert.deepEqual(
      failures.rows.map((row) => row.code),
      ['agent_process_failed', 'agent_process_failed', 'agent_process_failed'],
    )
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      session.attempt,
    ])
    assert.strictEqual(slots.rowCount, 0)
    const continuation = await readContinuation(
      fixture,
      capture.batch.id,
      session.job,
      session.attempt,
      'crashed',
    )
    assert.deepInclude(continuation, { action: 'fresh', stopped: 'failed' })
  })

  test('a turn that ends normally starts the count again', async (t) => {
    const { turn, sweep, state, message } = await world(t)
    await turn('crash')
    await message()
    assert.isTrue(await sweep())
    await turn('crash')
    assert.deepEqual(await state(), { state: 'interrupted', crashed: 2 })
    assert.isTrue(await sweep())
    // Queued, not finished: this driver never takes the message, so it is still pending.
    assert.strictEqual((await turn('finish')).state, 'queued')
    assert.deepEqual(await state(), { state: 'queued', crashed: 0 })
    await turn('crash')
    assert.isTrue(await sweep())
    await turn('crash')
    assert.deepEqual(await state(), { state: 'interrupted', crashed: 2 })
  })

  test('a worker that stops or is lost neither counts nor clears a crash', async (t) => {
    const { fixture, capture, session, turn, sweep, state, message } = await world(t)
    await message()
    await turn('crash')
    assert.isTrue(await sweep())
    await turn('shutdown')
    assert.deepEqual(await state(), { state: 'interrupted', crashed: 1 })

    // A worker lost during the next turn: the next worker finds the session running.
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='running' WHERE attempt_id=$1",
      [session.attempt],
    )
    await transaction(fixture.runner.pool, (client) =>
      interruptSession(client, {
        attemptId: session.attempt,
        jobId: session.job,
        batchId: capture.batch.id,
        turnCount: 2n,
      }),
    )
    assert.deepEqual(await state(), { state: 'interrupted', crashed: 1 })
    assert.isTrue(await sweep())
  })

  test('a session that loses its VM worker again and again is still resumed', async (t) => {
    const { turn, sweep, state, message } = await world(t)
    await message()
    await turn('vmLost')
    for (let lost = 0; lost < 3; lost++) {
      assert.isTrue(await sweep())
      assert.strictEqual((await turn('vmLost')).state, 'interrupted')
    }
    assert.deepEqual(await state(), { state: 'interrupted', crashed: 0 })
  })

  test('a third crash after the attempt was cancelled settles as cancelled', async (t) => {
    const { fixture, session, turn, sweep, state, message } = await world(t)
    await message()
    await turn('crash')
    await sweep()
    await turn('crash')
    await sweep()
    await turn('crash', () =>
      fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
        session.attempt,
      ]),
    )
    assert.strictEqual((await state()).state, 'cancelled')
  })

  const step = fc.record({
    ending: fc.constantFrom(...ENDINGS, 'crash' as const),
    before: fc.boolean(),
    during: fc.boolean(),
  })

  test('in any order of turns and messages, exactly three crashes in a row fail a session', async () => {
    await check(
      'intake/crashed-turns',
      'one-lot',
      [fc.array(step, { minLength: 6, maxLength: 12 })],
      async (steps) => {
        const fixture = await processingFixture()
        try {
          const { turn, sweep, state, message } = await worldOf(fixture)
          let crashes = 0
          let timeouts = 0
          await message()
          for (const { ending, before, during } of steps) {
            if (before) {
              await message()
            }
            await sweep()
            const { ran, state: settled } = await turn(ending, during ? message : undefined)
            if (!ran) {
              continue
            }
            timeouts = ending === 'timeout' ? timeouts + 1 : 0
            if (ending === 'crash') {
              crashes += 1
            } else if (ending === 'finish') {
              crashes = 0
            }
            const failed = crashes === 3 || timeouts === 3
            assert.strictEqual(settled === 'failed', failed, `${ending} settled ${settled}`)
            if (failed) {
              await message().catch(() => undefined)
              assert.isFalse(await sweep(), 'a failed session is never woken')
              assert.strictEqual((await state()).state, 'failed')
              return
            }
            assert.strictEqual((await state()).crashed, crashes)
          }
        } finally {
          await fixture.dispose()
        }
      },
    )
  })
})
