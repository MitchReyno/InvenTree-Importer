import { useClock, useSystemClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { assert, expect, test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { runSessionTurn, type SessionDriver } from '#/agents/session/session-runner.service.ts'
import { claimSessionSlot, TurnAttemptNotRunning } from '#/agents/session/slots.service.ts'
import { transaction } from '#/db/database.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'

useSystemClock()

describe('turn-capacity', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function sessionRow(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{
      session_state: string
      turn_count: string
      queued_since: Date
      capability: boolean
      progress: string
      finished_at: Date | null
      attempt_state: string
    }>(
      `SELECT session.session_state, session.turn_count::text, session.queued_since,
            session.capability_sha256 IS NOT NULL AS capability, session.progress,
            session.finished_at, attempt.state AS attempt_state
       FROM agent_session session
       JOIN processing_attempt attempt ON attempt.id = session.attempt_id
      WHERE session.attempt_id=$1`,
      [attemptId],
    )
    return rows.rows[0]
  }

  test('a turn that finds no free connection goes to the back of the queue as if it never ran', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    // A woken session keeps the state its wake came from until a turn runs.
    await fixture.db.pool.query(
      "INSERT INTO agent_session_resume(attempt_id,from_state) VALUES($1,'finished')",
      [attempt],
    )
    const before = await sessionRow(fixture, attempt)
    const root = await mkdtemp(join(tmpdir(), 'turn-capacity-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    let recorded = 0

    const state = await runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
        toolUrl: 'http://127.0.0.1:1',
        drivers: {
          'synthetic-session/1': async (_turn, context) => {
            // Held while the driver waits: claimed with nothing started.
            const slot = await fixture.db.pool.query<{ turn_child: string }>(
              'SELECT turn_child FROM agent_slot WHERE attempt_id=$1',
              [attempt],
            )
            recorded = slot.rowCount ?? 0
            assert.strictEqual(slot.rows[0].turn_child, 'none')
            assert.ok(context.recordChild)
            throw new SessionCapacityUnavailable()
          },
        },
      },
      attempt,
      new AbortController().signal,
    )

    assert.strictEqual(state, 'queued')
    assert.strictEqual(recorded, 1)
    const after = await sessionRow(fixture, attempt)
    // Back of the queue, so a busy route doesn't hold a free slot back from other routes.
    assert.ok(after.queued_since > before.queued_since)
    assert.deepEqual(
      { ...after, queued_since: undefined },
      { ...before, queued_since: undefined, capability: false },
    )
    assert.strictEqual(after.attempt_state, 'queued')
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      attempt,
    ])
    assert.strictEqual(slots.rowCount, 0)
    const failures = await fixture.db.pool.query(
      'SELECT 1 FROM agent_session_failure WHERE attempt_id=$1',
      [attempt],
    )
    assert.strictEqual(failures.rowCount, 0)
    const resume = await fixture.db.pool.query(
      'SELECT from_state FROM agent_session_resume WHERE attempt_id=$1',
      [attempt],
    )
    assert.deepEqual(resume.rows, [{ from_state: 'finished' }])

    // The wake sweep gives it a fresh workflow once its command workflow has ended, once a minute.
    const command = await fixture.db.pool.query<{ workflow_id: string }>(
      `SELECT command.workflow_id FROM command
       JOIN processing_attempt attempt ON attempt.command_id = command.id
      WHERE attempt.id=$1`,
      [attempt],
    )
    const workflows = new Map<string, string>([[command.rows[0].workflow_id, 'SUCCESS']])
    const enqueued: string[] = []
    const scheduler = {
      getWorkflow: async (id: string) =>
        workflows.has(id) ? { status: workflows.get(id) } : undefined,
      enqueue: async (options: { workflowID: string }) => {
        enqueued.push(options.workflowID)
        workflows.set(options.workflowID, 'SUCCESS')
      },
    }
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler as never)
    // One per minute bucket: two only if the sweeps straddled a minute.
    assert.ok(enqueued.length >= 1 && new Set(enqueued).size === enqueued.length, String(enqueued))
    for (const id of enqueued) {
      assert.match(id, new RegExp(`^resume:${attempt}:0:`))
    }
  })

  async function runWith(fixture: Fixture, attempt: string, driver: SessionDriver) {
    const root = await mkdtemp(join(tmpdir(), 'turn-capacity-'))
    try {
      return await runSessionTurn(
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
          drivers: { 'synthetic-session/1': driver },
        },
        attempt,
        new AbortController().signal,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  /** Cancels the attempt as the Processing command commits it, between the runner's polls. */
  async function cancel(fixture: Fixture, attempt: string) {
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      attempt,
    ])
  }

  test('a cancellation committed while a turn waits for its runner stops it recording a command', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    let child: string | undefined

    const state = await runWith(fixture, attempt, async (_turn, context) => {
      await cancel(fixture, attempt)
      // A runner connection comes free now: the record must refuse before anything is sent.
      await expect(context.recordChild!({ kind: 'vm', command: '{}' })).rejects.toThrow(
        TurnAttemptNotRunning,
      )
      const slot = await fixture.db.pool.query<{ turn_child: string }>(
        'SELECT turn_child FROM agent_slot WHERE attempt_id=$1',
        [attempt],
      )
      child = slot.rows[0].turn_child
      throw new TurnAttemptNotRunning()
    })

    assert.strictEqual(child, 'none')
    assert.strictEqual(state, 'cancelled')
    assert.strictEqual((await sessionRow(fixture, attempt)).session_state, 'cancelled')
  })

  test('a turn out of capacity whose attempt was cancelled meanwhile settles as cancelled', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const { attempt } = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })

    const state = await runWith(fixture, attempt, async () => {
      await cancel(fixture, attempt)
      throw new SessionCapacityUnavailable()
    })

    assert.strictEqual(state, 'cancelled')
    const row = await sessionRow(fixture, attempt)
    assert.strictEqual(row.session_state, 'cancelled')
    assert.strictEqual(row.progress, 'settled')
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      attempt,
    ])
    assert.strictEqual(slots.rowCount, 0)
  })

  for (const ending of ['the wait passes its limit', 'the worker shuts down'] as const) {
    test(`a turn that finds no free slot stays queued and unclaimed once ${ending}`, async (t) => {
      const fixture = await processingFixture()
      const root = await mkdtemp(join(tmpdir(), 'turn-capacity-'))
      testCleanup(t).after(async () => {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      })
      const capture = await fixture.seedCapture()
      const { attempt } = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const before = await sessionRow(fixture, attempt)
      const shutdown = new AbortController()
      let claims = 0
      let ran = false
      let ahead = 0
      useClock(t, { ...systemClock, now: () => systemClock.now() + ahead })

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
          // Read by each claim, so the wait ends after the first one finds no slot.
          turnCapacity: () => {
            claims += 1
            if (ending === 'the worker shuts down') {
              shutdown.abort()
            } else {
              ahead = 31_000
            }
            return 0
          },
          drivers: {
            'synthetic-session/1': async () => {
              ran = true
            },
          },
        },
        attempt,
        shutdown.signal,
      )

      assert.strictEqual(state, 'queued')
      assert.strictEqual(ran, false)
      assert.strictEqual(claims, 1)
      assert.deepEqual(await sessionRow(fixture, attempt), before)
    })
  }

  test('a requeued session goes behind younger queued ones, so it holds no free slot back', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        session_concurrency: 1,
      }),
    )
    const capture = await fixture.seedCapture()
    const older = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    const younger = await lotSession(fixture, capture, capture.packetB, { state: 'queued' })

    assert.strictEqual(
      await runWith(fixture, older.attempt, async () => {
        throw new SessionCapacityUnavailable()
      }),
      'queued',
    )
    // The younger session, of another route in production, now comes first for the free slot.
    const claimed = await transaction(fixture.runner.pool, (client) =>
      claimSessionSlot(client, fixture.config, younger.attempt),
    )
    assert.strictEqual(claimed, true)
  })
})
