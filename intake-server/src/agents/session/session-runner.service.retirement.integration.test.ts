import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SessionFailureDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { pendingSessionInbox, submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { latestSessionFailures } from '#/agents/failures/failures.service.ts'
import { transaction } from '#/db/database.ts'

useSystemClock()

describe('session-retirement', () => {
  const retiredProfile = {
    id: 'shared-vm-agent/2' as const,
    agent: { provider: 'claude' as const, authentication: 'subscription' as const, model: 'haiku' },
    settingsRevision: '1',
  }

  /** A `shared-vm-agent/3` worker whose provider must never start for a retired attempt. */
  async function retiringWorker(
    t: TestContext,
    profileId: 'shared-vm-agent/1' | 'shared-vm-agent/3' = 'shared-vm-agent/3',
  ) {
    const fixture = await processingFixture({ profileId })
    testCleanup(t).after(() => fixture.dispose())
    const root = await mkdtemp(join(tmpdir(), 'session-retirement-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const started: string[] = []
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
      toolUrl: 'http://127.0.0.1:1/unused',
      drivers: {
        [profileId]: async () => {
          started.push(profileId)
        },
      },
    }
    return { fixture, deps, started }
  }

  async function settledSession(
    fixture: Awaited<ReturnType<typeof processingFixture>>,
    attempt: string,
  ) {
    const session = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [attempt],
    )
    const failures = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1 ORDER BY turn_count',
      [attempt],
    )
    const slots = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      attempt,
    ])
    // What the Agents list and session history show for the attempt.
    const shown = await transaction(fixture.db.pool, async (client) => {
      const owner = await client.query<{ job_id: string }>(
        'SELECT job_id FROM processing_attempt WHERE id=$1',
        [attempt],
      )
      const view = { attemptId: attempt, jobId: owner.rows[0].job_id }
      return (await latestSessionFailures(client, fixture.config, [view])).get(attempt)
    })
    return {
      state: session.rows[0].session_state,
      failures: failures.rows.map((row) => row.diagnostic),
      shown,
      slotHeld: slots.rowCount !== 0,
    }
  }

  test('a shared-vm-agent/2 attempt queued before the upgrade fails as retired without starting', async (t) => {
    const { fixture, deps, started } = await retiringWorker(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: retiredProfile,
    })
    assert.strictEqual(
      await runSessionTurn(deps, queued.attempt, new AbortController().signal),
      'failed',
    )
    const settled = await settledSession(fixture, queued.attempt)
    assert.deepEqual(started, [])
    assert.strictEqual(settled.state, 'failed')
    assert.strictEqual(settled.slotHeld, false)
    assert.strictEqual(settled.failures.length, 1)
    assert.strictEqual(settled.failures[0].code, 'agent_profile_retired')
    assert.match(settled.shown?.recovery ?? '', /Run the step again/)
  })

  test('a message to a finished shared-vm-agent/2 session fails the requeued attempt as retired', async (t) => {
    const { fixture, deps, started } = await retiringWorker(t)
    const capture = await fixture.seedCapture()
    const finished = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: retiredProfile,
    })
    // A session that finished under shared-vm-agent/2 before the upgrade.
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='finished', turn_count=1 WHERE attempt_id=$1",
      [finished.attempt],
    )
    await submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      lineageId: finished.job,
      actorId: fixture.identity.actor,
      idempotencyKey: 'after-upgrade',
      kind: 'chat',
      payload: { text: 'Check the back label.' },
    })
    const requeued = await transaction(fixture.runner.pool, (client) =>
      queueSessionResume(client, finished.job),
    )
    assert.strictEqual(requeued, finished.attempt)
    assert.strictEqual(
      await runSessionTurn(deps, finished.attempt, new AbortController().signal),
      'failed',
    )
    const settled = await settledSession(fixture, finished.attempt)
    assert.deepEqual(started, [])
    assert.strictEqual(settled.state, 'failed')
    assert.deepEqual(
      settled.failures.map((failure) => [failure.code, failure.turn]),
      [['agent_profile_retired', '2']],
    )
    assert.match(settled.shown?.recovery ?? '', /Run the step again/)
    // The message stays for a new attempt, and the session's own record is kept.
    const pending = await transaction(fixture.runner.pool, (client) =>
      pendingSessionInbox(client, finished.job),
    )
    assert.strictEqual(pending, 1)
    const kept = await fixture.db.pool.query('SELECT 1 FROM agent_session WHERE attempt_id=$1', [
      finished.attempt,
    ])
    assert.strictEqual(kept.rowCount, 1)
  })

  test('a worker without VM tools also settles a retired attempt instead of leaving it waiting', async (t) => {
    const { fixture, deps, started } = await retiringWorker(t, 'shared-vm-agent/1')
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: retiredProfile,
    })
    assert.strictEqual(
      await runSessionTurn(deps, queued.attempt, new AbortController().signal),
      'failed',
    )
    const settled = await settledSession(fixture, queued.attempt)
    assert.deepEqual(started, [])
    assert.strictEqual(settled.state, 'failed')
    assert.match(settled.shown?.recovery ?? '', /Run the step again/)
  })
})
