import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import {
  interruptRunningSessions,
  runSessionTurn,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.service.ts'
import { NativeSessionError, providerError, sessionFailure } from './failures/failure-model.ts'
import { finalFrame, readFinalFrame, turnEndError, turnEndOf } from './shared-vm/turns/turn-end.ts'
import { readSessionFailure } from './failures/failures.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  READ_LEVEL_HEADER,
  type SessionFailureDto,
  type SessionHistoryDto,
  type AgentSessionListDto,
} from '@invimport/contracts'
import { codexRequestRefused } from '#/agents/session/codex-items.ts'
import { captureLogs } from '#test/support/logs.ts'
import { clientLevel } from '#test/support/client-level.ts'

useSystemClock()

describe('session-failures', () => {
  /**
   * The advice a read gives an interruption, written out from what the runner does next:
   * `RESUMABLE` and the wake sweep (`session-runner.ts`, `session-execution.ts`) resume an
   * interrupted session on a message, unless its batch is paused or archived or a newer session
   * replaced it; a VM crash settles `failed`.
   */
  const RESUME_BY_MESSAGE = 'Send the session a message to continue it.'
  const CANNOT_CONTINUE = "This session can't continue. Start a fresh session."
  const SETTLING =
    'Wait until the process is confirmed stopped. The session then shows how to continue it.'
  const QUEUED = 'The session is queued to continue.'
  const PAUSED =
    "The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it."
  const ARCHIVED =
    'The batch is archived. Press Resume archived batch, then send the session a message to continue it.'
  /** Unarchiving clears only the archive flag; the wake sweep still skips a paused batch. */
  const ARCHIVED_AND_PAUSED =
    "The batch's agents are paused. The batch is archived. Resume the batch's agents, then press Resume archived batch, then send the session a message to continue it."
  // With a message already taken, the sweep queues the session once the gates clear: no send is needed.
  const PAUSED_WITH_MESSAGE =
    "The batch's agents are paused. Resume the batch's agents, then the queued session continues."
  const ARCHIVED_WITH_MESSAGE =
    'The batch is archived. Press Resume archived batch, then the queued session continues.'
  const ARCHIVED_AND_PAUSED_WITH_MESSAGE =
    "The batch's agents are paused. The batch is archived. Resume the batch's agents, then press Resume archived batch, then the queued session continues."
  const REPLACED = "A newer session took over from this one, so this one won't continue."
  const CANCELLED = "This session was cancelled, so it won't continue. Start a fresh session."
  /** What `failure-model.ts` writes for a CLI crash, kept as stored. */
  const STORED_CLI_CRASH =
    'If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing.'

  for (const mode of ['retained', 'storage_failure', 'reap_pending'] as const) {
    test(`session failure ${mode} preserves settlement, scope and safe details`, async (t) => {
      const logs = captureLogs(t, { keep: ({ event }) => event === 'session_reap_pending' })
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
                throw new ResearchReapPendingError({
                  cause: new Error(secret),
                  interruption: new NativeSessionError('agent_frame_capacity'),
                })
              }
              throw new NativeSessionError('agent_tool_refused', { cause: new Error(secret) })
            },
          },
        }
        if (mode === 'reap_pending') {
          await expect(
            runSessionTurn(deps, session.attempt, new AbortController().signal),
          ).rejects.toThrow(ResearchReapPendingError)
          assert.strictEqual(
            await eventCount(),
            eventsBefore + 1,
            'An open panel learns of the diagnostic',
          )
          assert.deepEqual(
            logs.records.map((record) => record.attempt_id),
            [session.attempt],
            'The interruption is logged once, by its attempt',
          )
        } else {
          assert.strictEqual(
            await runSessionTurn(deps, session.attempt, new AbortController().signal),
            'failed',
          )
        }
        const slots = await fixture.db.pool.query(
          'SELECT attempt_id FROM agent_slot WHERE attempt_id=$1',
          [session.attempt],
        )
        assert.strictEqual(slots.rowCount, mode === 'reap_pending' ? 1 : 0)
        const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
          'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
          [session.attempt],
        )
        if (mode === 'storage_failure') {
          assert.strictEqual(stored.rowCount, 0)
          const state = await fixture.db.pool.query(
            'SELECT session_state FROM agent_session WHERE attempt_id=$1',
            [session.attempt],
          )
          assert.strictEqual(state.rows[0].session_state, 'failed')
          return
        }
        assert.strictEqual(stored.rowCount, 1)
        const failure = stored.rows[0].diagnostic
        assert.strictEqual(failure.turn, '1')
        // What cut the turn short is kept by its code; the original error is only logged.
        assert.deepEqual(
          failure.causes.map((cause) => cause.code),
          mode === 'reap_pending' ? ['agent_frame_capacity'] : ['agent_unknown'],
        )
        assert.strictEqual(
          failure.category,
          mode === 'reap_pending' ? 'interrupted' : 'tool_policy',
        )
        assert.strictEqual(JSON.stringify(failure).includes(secret), false)
        // A reap leaves the turn running with its slot held, so its advice is to wait.
        const shown = {
          ...failure,
          recovery: mode === 'reap_pending' ? SETTLING : failure.recovery,
        }
        const details = await fixture.http(
          `/agent-sessions/${session.attempt}/failures/${failure.id}`,
        )
        assert.strictEqual(details.status, 200)
        assert.deepEqual(details.value, shown)
        for (const field of ['actorId', 'targetId', 'targetContextId'] as const) {
          await expect(
            readSessionFailure(
              fixture.api.pool,
              { ...fixture.config, [field]: randomUUID() },
              session.attempt,
              failure.id,
            ),
          ).rejects.toThrow(/session_failure_not_found/)
        }
        await expect(
          readSessionFailure(fixture.api.pool, fixture.config, randomUUID(), failure.id),
        ).rejects.toThrow(/session_failure_not_found/)
        const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
        assert.strictEqual(history.sessions[0].failure?.id, failure.id)
        assert.strictEqual('causes' in history.sessions[0].failure!, false)
        // Recovery shows with the summary, without the details read.
        assert.strictEqual(history.sessions[0].failure?.recovery, shown.recovery)
        assert.ok(failure.recovery.length > 0)
        const read = (
          await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
        ).value as SessionHistoryDto
        const attempt = read.session.attempts.find((item) => item.id === session.attempt)
        assert.strictEqual(attempt?.failure?.id, failure.id)
        await fixture.db.pool.query(
          'UPDATE agent_session SET turn_count=turn_count+1 WHERE attempt_id=$1',
          [session.attempt],
        )
        const later = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
        assert.strictEqual(
          later.sessions[0].failure,
          undefined,
          'An earlier failure is never presented as current-turn details',
        )
        assert.deepEqual(
          await readSessionFailure(fixture.api.pool, fixture.config, session.attempt, failure.id),
          shown,
        )
        await expect(fixture.api.pool.query('DELETE FROM agent_session_failure')).rejects.toThrow()
        await expect(
          fixture.runner.pool.query('UPDATE agent_session_failure SET diagnostic=diagnostic'),
        ).rejects.toThrow()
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
      assert.strictEqual(stored.rowCount, 1)
      const failure = stored.rows[0].diagnostic
      assert.strictEqual(failure.code, 'agent_worker_interrupted')
      assert.strictEqual(failure.category, 'interrupted')
      assert.strictEqual(failure.provider, null)
      assert.strictEqual(failure.cli_version, null)
      const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      assert.strictEqual(history.sessions[0].failure?.id, failure.id)
    } finally {
      await fixture.dispose()
    }
  })

  test('the details read names a refused tool only for a build that knows the field', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      await fixture.db.pool.query(
        "UPDATE agent_session SET turn_count=1, session_state='failed' WHERE attempt_id=$1",
        [session.attempt],
      )
      const refused = codexRequestRefused('item/tool/requestUserInput')
      const stored = sessionFailure(refused, {
        attemptId: session.attempt,
        lineageId: session.job,
        turn: '1',
        stage: 'turn',
        provider: 'codex',
      })
      await fixture.db.pool.query(
        `INSERT INTO agent_session_failure(id, attempt_id, turn_count, diagnostic)
      VALUES ($1, $2, 1, $3::jsonb)`,
        [stored.id, session.attempt, JSON.stringify(stored)],
      )
      const path = `/agent-sessions/${session.attempt}/failures/${stored.id}`
      const current = (await fixture.http(path)).value as SessionFailureDto
      assert.deepEqual(current.refused_tool, {
        event: 'request',
        type: 'item/tool/requestUserInput',
        server: null,
        tool: null,
      })
      const older = await fixture.http(path, undefined, undefined, {
        ...clientLevel,
        [READ_LEVEL_HEADER]: '4',
      })
      const { refused_tool: _added, ...rest } = current
      assert.strictEqual(older.status, 200)
      assert.deepEqual(older.value, rest)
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
      assert.strictEqual(details.status, 200)
      assert.deepEqual(details.value, stored)
      const history = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      const failure = history.sessions.find((item) => item.attempt_id === session.attempt)?.failure
      assert.strictEqual(failure?.category, 'provider_network')
      assert.strictEqual(failure?.summary, stored.summary)
      assert.strictEqual(failure?.recovery, stored.recovery)
    } finally {
      await fixture.dispose()
    }
  })

  for (const route of ['host', 'vm'] as const) {
    test(`a usage limit on a ${route} turn is stored and read as the account's limit`, async () => {
      const profileId = route === 'host' ? 'native-agent/2' : 'shared-vm-agent/1'
      const fixture = await processingFixture({ profileId })
      const root = await mkdtemp(join(tmpdir(), 'session-usage-limit-'))
      try {
        const capture = await fixture.seedCapture()
        const session = await lotSession(fixture, capture, capture.packetA, {
          state: 'queued',
          profile: {
            id: profileId,
            agent: { provider: 'codex', authentication: 'api_key', model: 'gpt-5.5' },
            settingsRevision: '1',
          },
        })
        const limit = new NativeSessionError('agent_turn_failed', {
          providerError: providerError('codex', { kind: 'usageLimitExceeded' }),
        })
        const acrossTheVm = () =>
          turnEndError(readFinalFrame(finalFrame(turnEndOf(limit)), 'codex', () => {})!)
        const deps = {
          pool: fixture.runner.pool,
          config: fixture.config,
          host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
          toolUrl: 'http://127.0.0.1:1/unused',
          drivers: {
            [profileId]: async () => {
              throw route === 'host' ? limit : acrossTheVm()
            },
          },
        }
        const settled = await runSessionTurn(deps, session.attempt, new AbortController().signal)
        // The advice changes; how the turn settles does not.
        assert.strictEqual(settled, 'failed')
        const expected: Partial<SessionFailureDto> = {
          category: 'resources',
          summary: "The provider account's usage limit was reached.",
          recovery:
            "Check the account's credit or plan with the provider. Once it has credit or its limit resets, run the step again.",
        }
        const list = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
        const listed = list.sessions.find((item) => item.attempt_id === session.attempt)!.failure!
        const history = (
          await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
        ).value as SessionHistoryDto
        const attempt = history.session.attempts.find((item) => item.id === session.attempt)!
        const details = await fixture.http(
          `/agent-sessions/${session.attempt}/failures/${listed.id}`,
        )
        for (const failure of [listed, attempt.failure, details.value]) {
          assert.deepInclude(failure as SessionFailureDto, expected)
        }
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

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
        assert.strictEqual(settled, route === 'host' ? 'interrupted' : 'failed')
        const list = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
        const failure = list.sessions.find((item) => item.attempt_id === session.attempt)?.failure
        assert.strictEqual(failure?.category, 'interrupted')
        assert.strictEqual(
          failure?.recovery,
          route === 'host' ? RESUME_BY_MESSAGE : CANNOT_CONTINUE,
        )
        const read = (
          await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/history`)
        ).value as SessionHistoryDto
        const attempt = read.session.attempts.find((item) => item.id === session.attempt)
        assert.strictEqual(attempt?.failure?.recovery, failure?.recovery)
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  /** A synthetic session whose every turn the provider CLI ends by crashing, as on a host. */
  async function crashingSession(
    fixture: Awaited<ReturnType<typeof processingFixture>>,
    root: string,
  ) {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    const deps = {
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
      toolUrl: 'http://127.0.0.1:1/unused',
      drivers: {
        'synthetic-session/1': async () => {
          throw new NativeSessionError('agent_process_failed')
        },
      },
    }
    assert.strictEqual(
      await runSessionTurn(deps, session.attempt, new AbortController().signal),
      'interrupted',
    )
    const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
      'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
      [session.attempt],
    )
    const failure = stored.rows[0].diagnostic
    /** The advice every read gives this failure: the list, the history and the details. */
    const advice = async (attemptId = session.attempt) => {
      const list = (await fixture.http('/agent-sessions')).value as AgentSessionListDto
      const listed = list.sessions.find((item) => item.attempt_id === attemptId)?.failure?.recovery
      const history = (
        await fixture.http(
          `/batches/${capture.batch.id}/processing/${session.job}/history?attempt_id=${attemptId}`,
        )
      ).value as SessionHistoryDto
      const read = history.session.attempts.find((item) => item.id === attemptId)?.failure?.recovery
      const details = await readSessionFailure(
        fixture.api.pool,
        fixture.config,
        attemptId,
        failure.id,
      )
      assert.strictEqual(read, details.recovery, 'the history and the details agree')
      if (listed !== undefined) {
        assert.strictEqual(listed, details.recovery, 'the list and the details agree')
      }
      return details.recovery
    }
    const state = async (attemptId = session.attempt) =>
      (
        await fixture.db.pool.query<{ session_state: string }>(
          'SELECT session_state FROM agent_session WHERE attempt_id=$1',
          [attemptId],
        )
      ).rows[0].session_state
    // A test double for DBOS: the wake sweep only enqueues the turn it queued.
    const scheduler = {
      getWorkflow: async () => ({ status: 'SUCCESS' }),
      enqueue: async () => undefined,
    } as never
    const wake = () => wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    const message = (key: string) =>
      submitSessionInbox(fixture.db.pool, {
        binding: fixture.config,
        batchId: capture.batch.id,
        lineageId: session.job,
        actorId: fixture.config.actorId,
        idempotencyKey: key,
        kind: 'chat',
        payload: { text: 'Check the marking again' },
      })
    return { capture, session, failure, advice, state, wake, message }
  }

  test('a newly captured crash keeps its stored advice, and every read gives the advice for now', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
    try {
      const { capture, failure, advice, state, wake, message } = await crashingSession(
        fixture,
        root,
      )
      assert.strictEqual(failure.recovery, STORED_CLI_CRASH, "the stored text is the writer's")
      assert.strictEqual(await advice(), RESUME_BY_MESSAGE)
      // Paused: the sweep leaves the session as it is, so a message waits for Resume.
      await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
      assert.strictEqual(await advice(), PAUSED)
      await message('while-paused')
      await wake()
      assert.strictEqual(await state(), 'interrupted')
      assert.strictEqual(await advice(), PAUSED_WITH_MESSAGE)
      // Resumed: the same message wakes it.
      await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, false)
      await wake()
      assert.strictEqual(await state(), 'queued')
      assert.strictEqual(await advice(), QUEUED)
      const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
        'SELECT diagnostic FROM agent_session_failure WHERE id=$1',
        [failure.id],
      )
      assert.strictEqual(
        stored.rows[0].diagnostic.recovery,
        STORED_CLI_CRASH,
        'reads never rewrite it',
      )
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  for (const taken of [false, true]) {
    test(`an interruption in an archived batch names each batch gate${taken ? ', with a message taken' : ''}, and the sweep agrees`, async () => {
      const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
      const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
      try {
        const { capture, advice, state, wake, message } = await crashingSession(fixture, root)
        if (taken) {
          await message('before-archive')
        }
        const revision = (
          await fixture.db.pool.query<{ revision: string }>(
            'SELECT revision::text FROM capture_batch WHERE id=$1',
            [capture.batch.id],
          )
        ).rows[0].revision
        const archived = await fixture.http(`/batches/${capture.batch.id}/edits`, {
          expected_revision: revision,
          change: { kind: 'batch', archived: true },
        })
        assert.strictEqual(archived.status, 200)
        await wake()
        assert.strictEqual(await state(), 'interrupted')
        assert.strictEqual(await advice(), taken ? ARCHIVED_WITH_MESSAGE : ARCHIVED)
        // Paused as well: unarchiving alone is not enough, the agents need Resume too.
        await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
        assert.strictEqual(
          await advice(),
          taken ? ARCHIVED_AND_PAUSED_WITH_MESSAGE : ARCHIVED_AND_PAUSED,
        )
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  test('after Start fresh the replaced session reads as history and is never woken', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
    try {
      const { capture, session, advice, state, wake, message } = await crashingSession(
        fixture,
        root,
      )
      const revisions = await fixture.db.pool.query<{ job: string; batch: string }>(
        `SELECT job.revision::text AS job, batch.revision::text AS batch
       FROM processing_job job JOIN capture_batch batch ON batch.id = job.batch_id WHERE job.id=$1`,
        [session.job],
      )
      const replaced = await fixture.http(
        `/batches/${capture.batch.id}/processing/${session.job}/replacement`,
        {
          expected_capture_revision: revisions.rows[0].batch,
          expected_revision: revisions.rows[0].job,
          attempt_id: session.attempt,
        },
      )
      assert.strictEqual(replaced.status, 202)
      const fresh = (replaced.value as { attempt_ids: string[] }).attempt_ids[0]
      assert.notStrictEqual(fresh, session.attempt)
      // The idle sweep leaves the old session interrupted; only the newest of a lineage wakes.
      await message('after-fresh')
      await wake()
      assert.strictEqual(await state(), 'interrupted')
      assert.strictEqual(await advice(), REPLACED)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a turn the reaper has not confirmed says to wait, then resumes by message once interrupted', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
    try {
      const capture = await fixture.seedCapture()
      const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
      const deps: SessionRunnerDeps = {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
        toolUrl: 'http://127.0.0.1:1/unused',
        drivers: {
          // A VM turn whose guest has not yet confirmed its worker gone.
          'synthetic-session/1': async (_turn, context) => {
            await context.recordChild!({ kind: 'vm', command: '{"turn":"reap"}' })
            throw new ResearchReapPendingError()
          },
        },
      }
      await expect(
        runSessionTurn(deps, session.attempt, new AbortController().signal),
      ).rejects.toThrow(ResearchReapPendingError)
      const stored = await fixture.db.pool.query<{ diagnostic: SessionFailureDto }>(
        'SELECT diagnostic FROM agent_session_failure WHERE attempt_id=$1',
        [session.attempt],
      )
      const failure = stored.rows[0].diagnostic
      const details = () =>
        readSessionFailure(fixture.api.pool, fixture.config, session.attempt, failure.id)
      assert.strictEqual((await details()).recovery, SETTLING)
      // The startup check (`recoverHeldCapacity`) releases the slot once the guest confirms the
      // worker removed, and interrupts the session (`interruptHeldSession`).
      const { owner } = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
      try {
        const outcomes = await recoverHeldCapacity(owner, fixture.config, {
          confirmVmReaped: async () => true,
        })
        assert.deepEqual(
          outcomes.map((outcome) => [outcome.attemptId, outcome.released]),
          [[session.attempt, true]],
        )
      } finally {
        owner.release(true)
      }
      const state = await fixture.db.pool.query(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [session.attempt],
      )
      assert.strictEqual(state.rows[0].session_state, 'interrupted')
      assert.strictEqual((await details()).recovery, RESUME_BY_MESSAGE)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('cancelling an interrupted session reads as cancelled, not as one a message resumes', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const root = await mkdtemp(join(tmpdir(), 'session-advice-'))
    try {
      const { capture, session, advice, state, wake } = await crashingSession(fixture, root)
      const revision = (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [session.job],
        )
      ).rows[0].revision
      const cancelled = await fixture.http(
        `/batches/${capture.batch.id}/processing/${session.job}/cancellation`,
        { expected_revision: revision, attempt_id: session.attempt },
      )
      assert.strictEqual(cancelled.status, 200)
      // The cancel is committed before the worker's sweep writes the session row.
      assert.strictEqual(await state(), 'interrupted')
      assert.strictEqual(await advice(), CANCELLED)
      // The sweep settles an idle cancelled session (`settleCancelledIdleSessions`).
      await wake()
      assert.strictEqual(await state(), 'cancelled')
      assert.strictEqual(await advice(), CANCELLED)
    } finally {
      await fixture.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})
