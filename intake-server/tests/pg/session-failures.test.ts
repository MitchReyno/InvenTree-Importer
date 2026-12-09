import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { processingFixture } from '../support/processing.ts'
import { lotSession } from '../support/sessions.ts'
import { interruptRunningSessions, runSessionTurn } from '#/agents/session/session-runner.ts'
import { NativeSessionError, sessionFailure } from '#/agents/failure-model.ts'
import { readSessionFailure } from '#/agents/failures.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import type {
  SessionFailureDto,
  SessionHistoryDto,
  AgentSessionListDto,
} from '@invimport/contracts'

for (const mode of ['retained', 'storage_failure', 'reap_pending'] as const) {
  test(`session failure ${mode} preserves settlement, scope and safe details`, async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-diagnostics-'))
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      if (mode === 'storage_failure') {
        await fixture.db.pool.query(
          'ALTER TABLE agent_session_failure ADD CONSTRAINT reject_diagnostic CHECK(false)',
        )
      }
      const secret = `private-token ${join(root, 'private-file')} SQL credentials`
      const eventCount = async () =>
        Number(
          (
            await fixture.db.pool.query(
              "SELECT count(*) FROM ui_event WHERE kind='session_changed'",
            )
          ).rows[0].count,
        )
      let eventsBefore = 0
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'synthetic-session/1': async () => {
            if (mode === 'reap_pending') {
              eventsBefore = await eventCount()
              throw new ResearchReapPendingError()
            }
            throw new NativeSessionError('agent_tool_refused', { cause: new Error(secret) })
          },
        },
      }
      if (mode === 'reap_pending') {
        await assert.rejects(
          runSessionTurn(deps, session.attempt, new AbortController().signal),
          ResearchReapPendingError,
        )
        assert.equal(await eventCount(), eventsBefore + 1, 'An open panel learns of the diagnostic')
      } else {
        assert.equal(
          await runSessionTurn(deps, session.attempt, new AbortController().signal),
          'failed',
        )
      }
      const slots = await fixture.db.pool.query(
        'SELECT attempt_id FROM agent_slot WHERE attempt_id=$1',
        [session.attempt],
      )
      assert.equal(slots.rowCount, mode === 'reap_pending' ? 1 : 0)
      const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
        'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
        [session.attempt],
      )
      if (mode === 'storage_failure') {
        assert.equal(stored.rowCount, 0)
        const state = await fixture.db.pool.query(
          'SELECT session_state FROM agent_session WHERE attempt_id=$1',
          [session.attempt],
        )
        assert.equal(state.rows[0].session_state, 'failed')
        return
      }
      assert.equal(stored.rowCount, 1)
      const failure = stored.rows[0].diagnostic
      assert.equal(failure.turn, '1')
      assert.equal(failure.category, mode === 'reap_pending' ? 'interrupted' : 'tool_policy')
      assert.equal(JSON.stringify(failure).includes(secret), false)
      const details = await fixture.http(
        `/agent-sessions/${session.attempt}/failures/${failure.id}`,
      )
      assert.equal(details.status, 200)
      assert.deepEqual(details.value, failure)
      for (const field of ['actorId', 'targetId', 'targetContextId'] as const) {
        await assert.rejects(
          readSessionFailure(
            fixture.api.pool,
            { ...fixture.config, [field]: randomUUID() },
            session.attempt,
            failure.id,
          ),
          /session_failure_not_found/,
        )
      }
      await assert.rejects(
        readSessionFailure(fixture.api.pool, fixture.config, randomUUID(), failure.id),
        /session_failure_not_found/,
      )
      const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      assert.equal(history.sessions[0].failure?.id, failure.id)
      assert.equal('causes' in history.sessions[0].failure!, false)
      // Recovery shows with the summary, without the details read.
      assert.equal(history.sessions[0].failure?.recovery, failure.recovery)
      assert.ok(failure.recovery.length > 0)
      const read = (
        await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
      ).value as SessionHistoryDto
      const attempt = read.session.attempts.find((item) => item.id === session.attempt)
      assert.equal(attempt?.failure?.id, failure.id)
      await fixture.db.pool.query(
        'UPDATE agent_session SET turn_count=turn_count+1 WHERE attempt_id=$1',
        [session.attempt],
      )
      const later = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      assert.equal(
        later.sessions[0].failure,
        undefined,
        'An earlier failure is never presented as current-turn details',
      )
      assert.deepEqual(
        await readSessionFailure(fixture.api.pool, fixture.config, session.attempt, failure.id),
        failure,
      )
      await assert.rejects(fixture.api.pool.query('DELETE FROM agent_session_failure'))
      await assert.rejects(
        fixture.runner.pool.query('UPDATE agent_session_failure SET diagnostic=diagnostic'),
      )
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
}

test('worker recovery retains an interruption diagnostic without provider metadata', async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  try {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'running' })
    assert.deepEqual(await interruptRunningSessions(fixture.runner.pool, fixture.config), [
      session.attempt,
    ])
    const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(stored.rowCount, 1)
    const failure = stored.rows[0].diagnostic
    assert.equal(failure.code, 'agent_worker_interrupted')
    assert.equal(failure.category, 'interrupted')
    assert.equal(failure.provider, null)
    assert.equal(failure.cli_version, null)
    const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
    assert.equal(history.sessions[0].failure?.id, failure.id)
  } finally {
    await fixture.dispose()
  }
})

test('a failure stored before its code was remapped is read with the category it was stored with', async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  try {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    await fixture.db.pool.query(
      "UPDATE agent_session SET turn_count=1, session_state='failed' WHERE attempt_id=$1",
      [session.attempt],
    )
    // As retained before agent_frame_capacity moved from provider_network to resources.
    const stored: SessionFailureDto = {
      ...sessionFailure(new NativeSessionError('agent_frame_capacity'), {
        attemptId: session.attempt,
        lineageId: session.job,
        turn: '1',
        stage: 'turn',
        provider: 'claude',
      }),
      category: 'provider_network',
      summary: 'The provider connection or protocol failed.',
      recovery: 'Check provider availability and connection settings before explicitly retrying.',
    }
    await fixture.db.pool.query(
      `INSERT INTO agent_session_failure(id, attempt_id, turn_count, diagnostic)
      VALUES ($1, $2, 1, $3::jsonb)`,
      [stored.id, session.attempt, JSON.stringify(stored)],
    )
    const details = await fixture.http(`/agent-sessions/${session.attempt}/failures/${stored.id}`)
    assert.equal(details.status, 200)
    assert.deepEqual(details.value, stored)
    const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
    const failure = history.sessions.find((item) => item.attempt_id === session.attempt)?.failure
    assert.equal(failure?.category, 'provider_network')
    assert.equal(failure?.summary, stored.summary)
    assert.equal(failure?.recovery, stored.recovery)
  } finally {
    await fixture.dispose()
  }
})

/** The advice a read gives an interruption, written out from the session runner's states. */
const RESUME_BY_MESSAGE = 'Send the session a message to continue it, or start a fresh session.'
const CANNOT_CONTINUE = "This session can't continue. Start a fresh session."

for (const route of ['host', 'vm'] as const) {
  test(`a ${route} CLI crash reads with the advice for the state it settled in`, async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const crash = new NativeSessionError('agent_process_failed')
      const deps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          'synthetic-session/1': async () => {
            // A VM guest reports the crash as the cause of a failed turn.
            throw route === 'host'
              ? crash
              : new NativeSessionError('agent_turn_failed', { cause: crash })
          },
        },
      }
      const settled = await runSessionTurn(deps, session.attempt, new AbortController().signal)
      assert.equal(settled, route === 'host' ? 'interrupted' : 'failed')
      const list = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      const failure = list.sessions.find((item) => item.attempt_id === session.attempt)?.failure
      assert.equal(failure?.category, 'interrupted')
      assert.equal(failure?.recovery, route === 'host' ? RESUME_BY_MESSAGE : CANNOT_CONTINUE)
      const read = (
        await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
      ).value as SessionHistoryDto
      const attempt = read.session.attempts.find((item) => item.id === session.attempt)
      assert.equal(attempt?.failure?.recovery, failure?.recovery)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
}

test("a stored interruption's advice follows the session's state, including advice stored earlier", async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  try {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    // As retained before the advice followed the session's state.
    const stored: SessionFailureDto = {
      ...sessionFailure(new NativeSessionError('agent_delivery_failed'), {
        attemptId: session.attempt,
        lineageId: session.job,
        turn: '1',
        stage: 'turn',
        provider: 'claude',
      }),
      recovery:
        'Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one.',
    }
    await fixture.db.pool.query(
      `INSERT INTO agent_session_failure(id, attempt_id, turn_count, diagnostic)
      VALUES ($1, $2, 1, $3::jsonb)`,
      [stored.id, session.attempt, JSON.stringify(stored)],
    )
    const expected = {
      interrupted: RESUME_BY_MESSAGE,
      failed: CANNOT_CONTINUE,
      queued: 'The session is queued to continue.',
      running:
        'Wait until the process is confirmed stopped. The session then shows how to continue it.',
    }
    for (const [state, advice] of Object.entries(expected)) {
      await fixture.db.pool.query(
        'UPDATE agent_session SET turn_count=1, session_state=$2 WHERE attempt_id=$1',
        [session.attempt, state],
      )
      const list = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      const failure = list.sessions.find((item) => item.attempt_id === session.attempt)?.failure
      assert.equal(failure?.recovery, advice, state)
    }
    // The retained record itself is unchanged.
    const details = await fixture.http(`/agent-sessions/${session.attempt}/failures/${stored.id}`)
    assert.deepEqual(details.value, stored)
  } finally {
    await fixture.dispose()
  }
})
