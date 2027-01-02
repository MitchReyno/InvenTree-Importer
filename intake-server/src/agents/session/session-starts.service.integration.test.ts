import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'vitest'
import { setBatchPause } from '#/agents/pause.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession } from '#test/support/sessions.ts'
import { drivingTurns } from './driving-turns.ts'
import { SessionCapacityUnavailable } from './session-adapters.ts'
import type { SessionRunnerDeps } from './session-runner.service.ts'
import { sessionStarts, workerStartSteps, type StartSteps } from './session-starts.service.ts'

useSystemClock()

describe('a worker’s start pass', () => {
  test('starts the sessions that may run, whatever changed since it read them', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const root = await mkdtemp(join(tmpdir(), 'session-starts-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))

    const lead = async () => {
      const capture = await fixture.seedCapture()
      const { attempt } = await leadSession(fixture, capture, { state: 'queued' })
      // Past its first turn, whose command these leads don't have.
      await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
        attempt,
      ])
      return { attempt, batch: capture.batch.id }
    }
    const [cancelled, paused, busy, last] = [await lead(), await lead(), await lead(), await lead()]

    const ran: string[] = []
    const deps: SessionRunnerDeps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
      toolUrl: 'http://127.0.0.1:1',
      drivers: {
        'synthetic-session/1': async (_turn, context) => {
          const { attemptId } = context.identity
          ran.push(attemptId)
          if (attemptId === busy.attempt) {
            throw new SessionCapacityUnavailable()
          }
        },
      },
    }
    const shutdown = new AbortController()
    const real = workerStartSteps(deps, shutdown.signal)
    const turns = drivingTurns()
    const change = {
      // Another process's change, landing after the pass read its sessions.
      afterRead: async () => {
        await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
          cancelled.attempt,
        ])
        await setBatchPause(fixture.api.pool, fixture.config, paused.batch, true)
      },
    }
    const steps: StartSteps = {
      ...real,
      async read(aside) {
        const sessions = await real.read(aside)
        await change.afterRead()
        return sessions
      },
    }
    const starts = sessionStarts(steps, turns, shutdown.signal)
    const pass = async () => {
      ran.length = 0
      await starts.pass()
      await turns.settle(10_000)
      return ran
    }
    const states = async () => {
      const { rows } = await fixture.db.pool.query<{ attempt_id: string; session_state: string }>(
        'SELECT attempt_id,session_state FROM agent_session',
      )
      const byAttempt = new Map(rows.map((row) => [row.attempt_id, row.session_state]))
      return [cancelled, paused, busy, last].map(({ attempt }) => byAttempt.get(attempt))
    }

    assert.sameMembers(await pass(), [busy.attempt, last.attempt])
    assert.deepEqual(await states(), ['cancelled', 'queued', 'queued', 'finished'])

    change.afterRead = async () => {}
    await setBatchPause(fixture.api.pool, fixture.config, paused.batch, false)
    assert.sameMembers(await pass(), [paused.attempt, busy.attempt])
    assert.isEmpty(await pass(), 'put back twice, it waits its minute')
    assert.deepEqual(await states(), ['cancelled', 'finished', 'queued', 'finished'])
    const slots = await fixture.db.pool.query(
      'SELECT 1 FROM agent_slot WHERE attempt_id IS NOT NULL',
    )
    assert.strictEqual(slots.rowCount, 0)
  })
})
