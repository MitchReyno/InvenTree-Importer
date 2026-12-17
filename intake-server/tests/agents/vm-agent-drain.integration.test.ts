import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, type TestContext, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession, lotSession, seedPhoto } from '#test/support/sessions.ts'
import { ScriptedScheduler } from '#test/support/session-scheduler.ts'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { promptedInbox } from '#test/support/opening-prompt.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { submitSessionInbox, pendingSessionInbox } from '#/agents/tools/inbox.service.ts'
import {
  closeWithin,
  runSessionTurn,
  settleCancelledIdleSessions,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { SessionCapacityUnavailable, type SessionTurn } from '#/agents/session/session-adapters.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { dispatchProcessingCommands } from '#/processing/delivery.service.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { cancelProcessing, startProcessing } from '#/processing/jobs/jobs.service.ts'
import { recoverHeldCapacity } from '#/agents/held-capacity.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { transaction } from '#/db/database.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import {
  enterDrain,
  parkStrandedAttempts,
  admitSwitchedChild,
  requireDrainComplete,
  retainedVmWork,
  stampDrainCompleted,
} from '#/agents/vm-drain.service.ts'

useSystemClock()

describe('vm-agent-drain', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const VM3 = 'shared-vm-agent/3' as const

  /** The sealed selection of a `/3` attempt, as a VM worker's settings would give it. */
  const VM3_PROFILE = {
    id: VM3,
    agent: { provider: 'claude' as const, authentication: 'subscription' as const, model: 'haiku' },
    settingsRevision: '1',
  }

  /** A `/3` actor with a provider on, and the runner's dependencies with a scripted `/3` driver. */
  async function drainFixture(t: TestContext, { concurrency = 8 } = {}) {
    // Registered first, so turns are aborted and joined before the server and database go.
    const own = ownedResources(t)
    const fixture = await processingFixture({ profileId: VM3 })
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: '0',
        selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
        session_concurrency: concurrency,
      }),
    )
    const root = await mkdtemp(join(tmpdir(), 'vm-agent-drain-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    // The real session tool server, so a turn's inbox reads go through `read_inbox`.
    const tools = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    // The server before the database it uses.
    testCleanup(t).after(async () => {
      await tools.close()
      await fixture.dispose()
    })
    const deps = (driver: SessionDriver) => ({
      pool: fixture.runner.pool,
      config: fixture.config,
      host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
      toolUrl: tools.url,
      drivers: { [VM3]: driver },
    })
    const turn = (attemptId: string, driver: SessionDriver) =>
      ownedTask(own, (signal) => runSessionTurn(deps(driver), attemptId, signal))
    return { fixture, turn, deps, own, scheduler: () => new ScriptedScheduler(own) }
  }

  type DrainTurn = Awaited<ReturnType<typeof drainFixture>>['turn']

  /** Sets the actor's fence as a drain worker's start does. */
  function fence(fixture: Fixture, setBy: 'api' | 'worker' = 'worker') {
    return enterDrain(fixture.runner.pool, fixture.config.actorId, setBy)
  }

  async function fenceRow(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{
      set_by: string
      set_at: Date
      completed_at: Date | null
    }>('SELECT set_by,set_at,completed_at FROM agent_vm_drain_fence WHERE actor_id=$1', [
      fixture.config.actorId,
    ])
    return rows.rows
  }

  async function session(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{
      session_state: string
      turn_count: string
      startup_timeouts: number
      parked: string | null
      slot: boolean
    }>(
      `SELECT s.session_state, s.turn_count::text, s.startup_timeouts, p.reason AS parked,
       EXISTS (SELECT 1 FROM agent_slot l WHERE l.attempt_id=s.attempt_id) AS slot
     FROM agent_session s LEFT JOIN agent_session_parked p ON p.attempt_id=s.attempt_id
     WHERE s.attempt_id=$1`,
      [attemptId],
    )
    return rows.rows[0]
  }

  async function vm3Attempts(fixture: Fixture) {
    const rows = await fixture.db.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM processing_attempt WHERE profile_id=$1`,
      [VM3],
    )
    return Number(rows.rows[0].count)
  }

  function chat(fixture: Fixture, lineageId: string, text = 'Check the back label.') {
    return submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      lineageId,
      actorId: fixture.identity.actor,
      idempotencyKey: randomUUID(),
      kind: 'chat',
      payload: { text },
    })
  }

  function pending(fixture: Fixture, lineageId: string) {
    return transaction(fixture.runner.pool, (client) => pendingSessionInbox(client, lineageId))
  }

  /** The batch's Examine lead attempt and its job. */
  async function leadOf(fixture: Fixture, batchId: string) {
    const rows = await fixture.db.pool.query<{ attempt: string; job: string }>(
      `SELECT a.id AS attempt, a.job_id AS job FROM processing_attempt a
     JOIN processing_job j ON j.id=a.job_id
     WHERE j.batch_id=$1 AND j.subject_id IS NULL AND j.stage='examine'`,
      [batchId],
    )
    assert.strictEqual(rows.rowCount, 1)
    return rows.rows[0]
  }

  /** A driver that runs a turn and ends it without touching the inbox. */
  const quietTurn: SessionDriver = async (turn) => {
    await turn.onStarted({ providerSessionId: 'vm3-conversation', actualModel: 'haiku' })
  }

  /** What a VM guest reports for a CLI that didn't accept the session's setup in time. */
  function guestAdmissionTimeout() {
    return new NativeSessionError('agent_turn_failed', {
      cause: new NativeSessionError('agent_admission_timeout'),
    })
  }

  /** A real first turn that sees chat arrive while it runs, so it settles back in the queue. */
  async function requeuedByChat(
    fixture: Fixture,
    turn: DrainTurn,
    queued: { attempt: string; job: string },
    text?: string,
  ) {
    const midTurn: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      await chat(fixture, queued.job, text)
    }
    assert.strictEqual(await turn(queued.attempt, midTurn), 'queued')
  }

  /** Calls one session tool as the turn's CLI would, through the real tool server. */
  async function callTool(turn: SessionTurn, name: string, args: Record<string, unknown>) {
    const client = new Client({ name: 'vm3-drain', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(turn.toolUrl), {
        requestInit: { headers: { Authorization: `Bearer ${turn.capability}` } },
      }),
    )
    try {
      return await client.callTool({ name, arguments: args })
    } finally {
      await closeWithin(client, 5_000)
    }
  }

  /**
   * A turn cancelled through Review while its VM turn runs, whose worker stops before the guest
   * confirms the reap (`ResearchReapPendingError`): its slot stays held.
   */
  function cancelledUnreaped(fixture: Fixture, job: string): SessionDriver {
    return async (provider, context) => {
      await quietTurn(provider, context)
      await context.recordChild!({ kind: 'vm', command: JSON.stringify({ turn: 'cancelled' }) })
      const rows = await fixture.db.pool.query<{ revision: string; batch_id: string }>(
        'SELECT revision::text, batch_id FROM processing_job WHERE id=$1',
        [job],
      )
      await cancelProcessing(
        fixture.api.pool,
        fixture.config,
        rows.rows[0].batch_id,
        job,
        randomUUID(),
        {
          expected_revision: rows.rows[0].revision,
          attempt_id: context.identity.attemptId,
        },
      )
      throw new ResearchReapPendingError()
    }
  }

  /** The worker's reap check, with the guest confirming every VM turn gone. */
  async function reapConfirmed(fixture: Fixture) {
    const lock = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
    try {
      await recoverHeldCapacity(lock.owner, fixture.config, {
        confirmVmReaped: async () => true,
      })
    } finally {
      lock.owner.release(true)
    }
  }

  /** The resume sweep's run, with a scheduler that records what it enqueues. */
  async function sweep(fixture: Fixture) {
    const scheduled = new ScriptedScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduled.client())
    return scheduled.enqueued().map((workflow) => ScriptedScheduler.attemptOf(workflow))
  }

  test('the fence keeps whichever setter wrote it first; a second setter changes nothing', async (t) => {
    // The children themselves, in either order, are the process test's.
    for (const [first, second] of [
      ['worker', 'api'],
      ['api', 'worker'],
    ] as const) {
      const { fixture } = await drainFixture(t)
      assert.deepEqual(await fenceRow(fixture), [])
      await fence(fixture, first)
      const [row] = await fenceRow(fixture)
      await fence(fixture, second)
      assert.deepEqual(await fenceRow(fixture), [row])
      assert.strictEqual(row.set_by, first)
      assert.strictEqual(row.completed_at, null)
    }
  })

  test('with the fence set, Start and replacement refuse before writing and the trigger forms no lead', async (t) => {
    const { fixture } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const interrupted = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
      [interrupted.attempt],
    )
    await fixture.db.pool.query("UPDATE processing_attempt SET state='interrupted' WHERE id=$1", [
      interrupted.attempt,
    ])
    const other = await fixture.seedCapture()
    await seedPhoto(fixture, other.batch.id, { width: 640, height: 480 }, 'Tray', 60)
    await fence(fixture)
    const before = await vm3Attempts(fixture)

    await expect(
      startProcessing(fixture.api.pool, fixture.config, capture.batch.id, randomUUID(), {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetB.id],
        stages: ['research'],
      }),
    ).rejects.toMatchObject({ code: 'vm_agent_draining', statusCode: 409 })
    await expect(
      replaceSession(fixture.api.pool, fixture.config, capture.batch.id, interrupted.job, 'r', {
        expected_capture_revision: capture.batch.revision,
        expected_revision: '1',
        attempt_id: interrupted.attempt,
      }),
    ).rejects.toMatchObject({ code: 'vm_agent_draining', statusCode: 409 })
    const swept = await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    assert.deepEqual(swept.created, [])
    assert.strictEqual(await vm3Attempts(fixture), before)
    // The replaced attempt was not superseded: the refusal came before any write.
    assert.strictEqual((await session(fixture, interrupted.attempt)).session_state, 'interrupted')
    const leads = await fixture.db.pool.query(
      "SELECT 1 FROM processing_job WHERE batch_id=$1 AND stage='examine'",
      [other.batch.id],
    )
    assert.strictEqual(leads.rowCount, 0)
  })

  test('with the setting off and no fence ever set, Start, replacement and the trigger work as today', async (t) => {
    const { fixture } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const interrupted = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='interrupted' WHERE attempt_id=$1",
      [interrupted.attempt],
    )
    await fixture.db.pool.query("UPDATE processing_attempt SET state='interrupted' WHERE id=$1", [
      interrupted.attempt,
    ])
    const other = await fixture.seedCapture()
    await seedPhoto(fixture, other.batch.id, { width: 640, height: 480 }, 'Tray', 60)
    const started = (await startProcessing(
      fixture.api.pool,
      fixture.config,
      capture.batch.id,
      randomUUID(),
      {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetB.id],
        stages: ['research'],
      },
    )) as { attempt_ids: string[] }
    assert.strictEqual(started.attempt_ids.length, 1)
    const replaced = (await replaceSession(
      fixture.api.pool,
      fixture.config,
      capture.batch.id,
      interrupted.job,
      randomUUID(),
      {
        expected_capture_revision: capture.batch.revision,
        expected_revision: '1',
        attempt_id: interrupted.attempt,
      },
    )) as { attempt_id: string }
    assert.notStrictEqual(replaced.attempt_id, interrupted.attempt)
    const swept = await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    assert.strictEqual(swept.created.length, 1)
    // The interrupted attempt, Start's, the replacement and the new lead.
    assert.strictEqual(await vm3Attempts(fixture), 4)
    assert.deepEqual(await fenceRow(fixture), [])
  })

  test('under the fence a stable identity queues no /3 successor; without it, it does', async (t) => {
    for (const fenced of [false, true]) {
      const { fixture, lot, leadAttempt } = await formedBatch(t, {
        profileId: VM3,
        beforeLeadTurn: fenced ? async (given) => fence(given) : undefined,
      })
      const led = await lot('led 0603 red')
      const rows = await fixture.db.pool.query<{ stage: string; profile_id: string }>(
        `SELECT j.stage, a.profile_id FROM processing_job j
       JOIN processing_attempt a ON a.id=j.current_attempt_id
       WHERE j.subject_id=$1 AND j.stage IN ('research','images') ORDER BY j.stage`,
        [led.id],
      )
      assert.deepEqual(
        rows.rows.map((row) => [row.stage, row.profile_id]),
        fenced
          ? []
          : [
              ['images', VM3],
              ['research', VM3],
            ],
        `fenced=${fenced}`,
      )
      // The lead was queued before the fence, so it ran: the drain finishes its work.
      assert.strictEqual((await session(fixture, leadAttempt)).session_state, 'finished')
    }
  })

  test('chat to a finished /3 session stays pending under the fence, with no turn queued', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const done = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    assert.strictEqual(await turn(done.attempt, quietTurn), 'finished')
    await fence(fixture)
    await chat(fixture, done.job)
    assert.deepEqual(await sweep(fixture), [])
    assert.strictEqual((await session(fixture, done.attempt)).session_state, 'finished')
    assert.strictEqual(await pending(fixture, done.job), 1)
  })

  test('without the fence, chat to a finished /3 session queues its resume as today', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const done = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    assert.strictEqual(await turn(done.attempt, quietTurn), 'finished')
    await chat(fixture, done.job)
    assert.deepEqual(await sweep(fixture), [done.attempt])
    assert.strictEqual((await session(fixture, done.attempt)).session_state, 'queued')
  })

  test('a retained queued /3 attempt drains: its turn runs and settles finished with items left pending', async (t) => {
    const { fixture, deps, scheduler } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    // Started before the drain, its command not yet run.
    const started = (await startProcessing(
      fixture.api.pool,
      fixture.config,
      capture.batch.id,
      randomUUID(),
      {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['research'],
      },
    )) as { attempt_ids: string[] }
    const [attempt] = started.attempt_ids
    const job = (
      await fixture.db.pool.query<{ job_id: string }>(
        'SELECT job_id FROM processing_attempt WHERE id=$1',
        [attempt],
      )
    ).rows[0].job_id
    await fence(fixture)
    const scheduled = scheduler()
    assert.strictEqual(
      await dispatchProcessingCommands(fixture.runner.pool, scheduled.client(), fixture.config),
      1,
    )
    // Chat lands while the turn runs; the turn reads none of it.
    const midTurn: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      await chat(fixture, job)
    }
    const [workflow] = scheduled.enqueued()
    assert.strictEqual(await scheduled.run(workflow, deps(midTurn)), 'finished')
    assert.deepEqual(await session(fixture, attempt), {
      session_state: 'finished',
      turn_count: '1',
      startup_timeouts: 0,
      parked: null,
      slot: false,
    })
    assert.strictEqual(await pending(fixture, job), 1)
    assert.deepEqual(await sweep(fixture), [])
  })

  /** What one turn was given of its inbox, through the real tool server. */
  interface InboxSeen {
    prompt: string
    live: bigint[]
    reads: { items: number; pending: number }[]
  }

  /**
   * A driver that reads its inbox as a session does: live delivery, then `read_inbox` from the
   * start and again acknowledging up to `ackTo`. `during` runs after the turn starts.
   */
  function readsInbox(seen: InboxSeen, ackTo: () => Promise<string>, during?: () => Promise<void>) {
    const driver: SessionDriver = async (turn) => {
      seen.prompt = turn.text
      await turn.onStarted({ providerSessionId: 'vm3-conversation', actualModel: 'haiku' })
      await during?.()
      const live = await turn.nextDelivery()
      if (live) {
        seen.live.push(live.seq)
        turn.onDelivered(live.seq)
      }
      const client = new Client({ name: 'vm3-drain', version: '1' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(turn.toolUrl), {
          requestInit: { headers: { Authorization: `Bearer ${turn.capability}` } },
        }),
      )
      try {
        for (const after of ['0', await ackTo()]) {
          const result = await client.callTool({
            name: 'read_inbox',
            arguments: { after_seq: after },
          })
          const content = result.structuredContent as { items: unknown[]; pending_inbox: number }
          seen.reads.push({ items: content.items.length, pending: content.pending_inbox })
        }
      } finally {
        await closeWithin(client, 5_000)
      }
    }
    return driver
  }

  async function lastSeq(fixture: Fixture, lineageId: string) {
    const rows = await fixture.db.pool.query<{ seq: string }>(
      'SELECT coalesce(max(seq),0)::text AS seq FROM agent_session_inbox WHERE session_lineage_id=$1',
      [lineageId],
    )
    return rows.rows[0].seq
  }

  async function ackedSeq(fixture: Fixture, lineageId: string) {
    const rows = await fixture.db.pool.query<{ acked: string }>(
      'SELECT acked_seq::text AS acked FROM agent_session_cursor WHERE session_lineage_id=$1',
      [lineageId],
    )
    return rows.rows[0]?.acked ?? '0'
  }

  test('a /3 turn claimed under the fence is given no inbox item, sent before or after the fence, and acknowledges none', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await requeuedByChat(fixture, turn, queued, 'Sent before the fence.')
    await fence(fixture)
    await chat(fixture, queued.job, 'Sent after the fence.')
    const seen: InboxSeen = { prompt: '', live: [], reads: [] }
    const during = () =>
      chat(fixture, queued.job, 'Sent while the turn runs.').then(() => undefined)
    const driver = readsInbox(seen, () => lastSeq(fixture, queued.job), during)
    assert.strictEqual(await turn(queued.attempt, driver), 'finished')
    assert.strictEqual(promptedInbox(seen.prompt), 0)
    assert.deepEqual(seen.live, [])
    assert.deepEqual(seen.reads, [
      { items: 0, pending: 0 },
      { items: 0, pending: 0 },
    ])
    assert.strictEqual(await ackedSeq(fixture, queued.job), '0')
    assert.strictEqual(await pending(fixture, queued.job), 3)
  })

  test('a /3 turn claimed before the fence keeps its inbox when the fence is set mid-turn', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await requeuedByChat(fixture, turn, queued, 'Sent before the claim.')
    const seen: InboxSeen = { prompt: '', live: [], reads: [] }
    const during = async () => {
      await fence(fixture)
      await chat(fixture, queued.job, 'Sent after the fence.')
    }
    const driver = readsInbox(seen, () => lastSeq(fixture, queued.job), during)
    assert.strictEqual(await turn(queued.attempt, driver), 'finished')
    assert.strictEqual((await fenceRow(fixture)).length, 1)
    assert.strictEqual(promptedInbox(seen.prompt), 1)
    assert.strictEqual(seen.live.length, 1)
    // Read from the start, both are still pending; the second read acknowledges them.
    assert.deepEqual(seen.reads, [
      { items: 2, pending: 2 },
      { items: 0, pending: 0 },
    ])
    assert.strictEqual(await ackedSeq(fixture, queued.job), await lastSeq(fixture, queued.job))
    assert.strictEqual(await pending(fixture, queued.job), 0)
  })

  test('a fresh /3 turn claimed under the fence counts no pending item in its opening; unfenced, it counts them', async (t) => {
    for (const fencedFirst of [false, true]) {
      const { fixture, turn } = await drainFixture(t)
      const capture = await fixture.seedCapture()
      const queued = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      await chat(fixture, queued.job, 'Sent before the first turn.')
      await chat(fixture, queued.job, 'And another.')
      if (fencedFirst) {
        await fence(fixture)
      }
      let opening = ''
      const firstTurn: SessionDriver = async (provider, context) => {
        opening = provider.text
        await quietTurn(provider, context)
      }
      await turn(queued.attempt, firstTurn)
      // The fresh form: the JSON opening, not the resumed sentence.
      assert.strictEqual(
        typeof (JSON.parse(opening) as { pending_inbox: unknown }).pending_inbox,
        'number',
      )
      assert.strictEqual(promptedInbox(opening), fencedFirst ? 0 : 2)
    }
  })

  test('a turn settling with unread items under the fence waits on its open question instead of requeueing', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    const asks: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      const asked = await callTool(provider, 'ask', syntheticQuestion(capture.packetA.id))
      assert.notStrictEqual(asked.isError, true)
      await chat(fixture, queued.job)
    }
    assert.strictEqual(await turn(queued.attempt, asks), 'waiting_input')
    assert.strictEqual((await session(fixture, queued.attempt)).parked, null)
    assert.strictEqual(await pending(fixture, queued.job), 1)
  })

  test('without the fence a turn with unread items goes back to the queue as today', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    const midTurn: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      await chat(fixture, queued.job)
    }
    assert.strictEqual(await turn(queued.attempt, midTurn), 'queued')
    assert.strictEqual((await session(fixture, queued.attempt)).parked, null)
  })

  test('under the fence an unstarted turn and an admission timeout are parked, not requeued', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const unstarted = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    const timedOut = await lotSession(fixture, capture, capture.packetB, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    const sendsNothing: SessionDriver = async () => {
      throw new SessionCapacityUnavailable()
    }

    const timesOut: SessionDriver = async (_provider, context) => {
      await context.recordChild!({ kind: 'vm', command: '{}' })
      throw guestAdmissionTimeout()
    }

    assert.strictEqual(await turn(unstarted.attempt, sendsNothing), 'queued')
    assert.deepEqual(await session(fixture, unstarted.attempt), {
      session_state: 'queued',
      turn_count: '0',
      startup_timeouts: 0,
      parked: 'unstarted',
      slot: false,
    })
    assert.strictEqual(await turn(timedOut.attempt, timesOut), 'queued')
    assert.deepEqual(await session(fixture, timedOut.attempt), {
      session_state: 'queued',
      turn_count: '1',
      startup_timeouts: 1,
      parked: 'startup_timeout',
      slot: false,
    })
    // A parked attempt is never claimed again: its driver is not called.
    let ran = false
    const mustNotRun: SessionDriver = async () => {
      ran = true
    }
    assert.strictEqual(await turn(unstarted.attempt, mustNotRun), 'queued')
    assert.strictEqual(await turn(timedOut.attempt, mustNotRun), 'queued')
    assert.strictEqual(ran, false)
    const work = await retainedVmWork(fixture.db.pool, fixture.config.actorId)
    assert.deepEqual(work, { running: 0, queued: 0, heldSlots: 0, heldLanes: 0 })
  })

  test('a fenced claim parks a paused batch’s attempt and a gated Inventory, and unpausing keeps it parked', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const paused = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    const inventory = await lotSession(fixture, capture, capture.packetB, {
      state: 'queued',
      profile: VM3_PROFILE,
      stage: 'inventory',
    })
    await fence(fixture)
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
    let ran = false
    const mustNotRun: SessionDriver = async () => {
      ran = true
    }
    assert.strictEqual(await turn(paused.attempt, mustNotRun), 'queued')
    assert.strictEqual((await session(fixture, paused.attempt)).parked, 'paused')
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, false)
    assert.strictEqual(await turn(paused.attempt, mustNotRun), 'queued')
    assert.strictEqual((await session(fixture, paused.attempt)).parked, 'paused')
    // Its Research and Images have no current results, so the Inventory gate is shut.
    assert.strictEqual(await turn(inventory.attempt, mustNotRun), 'queued')
    assert.strictEqual((await session(fixture, inventory.attempt)).parked, 'inventory_gate')
    assert.strictEqual(ran, false)
  })

  test('without the fence a paused batch’s attempt stays queued and unparked, as today', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const paused = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
    assert.strictEqual(await turn(paused.attempt, quietTurn), 'queued')
    assert.strictEqual((await session(fixture, paused.attempt)).parked, null)
    assert.deepEqual(await parkStrandedAttempts(fixture.runner.pool, fixture.config), [])
  })

  test('a paused batch’s command workflow ends with its attempt queued; the drain parks it and completes without unpausing', async (t) => {
    const { fixture, deps, scheduler: scripted } = await drainFixture(t)
    const scheduled = scripted()
    const scheduler = scheduled.client()
    const pausedBatch = await fixture.seedCapture()
    const archivedBatch = await fixture.seedCapture()
    for (const capture of [pausedBatch, archivedBatch]) {
      await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
    }
    const start = async (capture: typeof pausedBatch) => {
      const started = (await startProcessing(
        fixture.api.pool,
        fixture.config,
        capture.batch.id,
        randomUUID(),
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: capture.batch.revision,
          subject_ids: [capture.packetA.id],
          stages: ['research'],
        },
      )) as { attempt_ids: string[] }
      return started.attempt_ids[0]
    }
    const stranded = await start(pausedBatch)
    const archived = await start(archivedBatch)
    // Before the drain: each command workflow runs its claim, which leaves the attempt queued.
    assert.strictEqual(
      await dispatchProcessingCommands(fixture.runner.pool, scheduler, fixture.config),
      2,
    )
    let ran = false
    const mustNotRun: SessionDriver = async () => {
      ran = true
    }
    for (const workflow of scheduled.enqueued()) {
      assert.strictEqual(await scheduled.run(workflow, deps(mustNotRun)), 'queued')
      assert.strictEqual(workflow.status, 'SUCCESS')
    }
    for (const attemptId of [stranded, archived]) {
      assert.deepEqual(await session(fixture, attemptId), {
        session_state: 'queued',
        turn_count: '0',
        startup_timeouts: 0,
        parked: null,
        slot: false,
      })
    }
    const current = (await fixture.http(`/batches/${archivedBatch.batch.id}`)).value as {
      revision: string
    }
    const archiving = await fixture.http(`/batches/${archivedBatch.batch.id}/edits`, {
      expected_revision: current.revision,
      change: { kind: 'batch', archived: true },
    })
    assert.strictEqual(archiving.status, 200)

    // The drain starts. The sweep wakes neither, so only the pass can let the drain finish.
    await enterDrain(fixture.runner.pool, fixture.config.actorId, 'worker')
    assert.strictEqual(await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler), 0)
    assert.deepEqual(scheduled.enqueued(), [])
    await expect(
      requireDrainComplete(fixture.db.pool, fixture.config.actorId),
    ).rejects.toMatchObject({
      message: 'vm_agent_drain_incomplete',
    })
    const parked = await parkStrandedAttempts(fixture.runner.pool, fixture.config)
    assert.deepEqual(parked.sort(), [stranded, archived].sort())
    assert.strictEqual((await session(fixture, stranded)).parked, 'paused')
    assert.strictEqual((await session(fixture, archived)).parked, 'archived')
    // Run again, it changes nothing.
    assert.deepEqual(await parkStrandedAttempts(fixture.runner.pool, fixture.config), [])
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
    const pause = await fixture.db.pool.query('SELECT 1 FROM agent_batch_pause WHERE batch_id=$1', [
      pausedBatch.batch.id,
    ])
    assert.strictEqual(pause.rowCount, 1)
    assert.strictEqual(ran, false)
  })

  test('during the drain, queued work of a profile this worker can’t run holds no place in the slot order or the wake scan', async (t) => {
    const { fixture, deps, scheduler } = await drainFixture(t, { concurrency: 1 })
    const capture = await fixture.seedCapture()
    const vm1 = { ...VM3_PROFILE, id: 'shared-vm-agent/1' as const }
    // Left by a launch with VM tools off: a `/1` lead, which goes first in the slot order, and more
    // `/1` lot sessions than one wake scan reads, all queued before the `/3` work.
    const lead = await leadSession(fixture, capture, { state: 'queued', profile: vm1 })
    // One job per lot and stage, so 13 batches of two lots in two stages.
    for (let index = 0; index < 13; index++) {
      const batch = await fixture.seedCapture()
      for (const packet of [batch.packetA, batch.packetB]) {
        for (const stage of ['research', 'images'] as const) {
          await lotSession(fixture, batch, packet, { state: 'queued', profile: vm1, stage })
        }
      }
    }
    const retained = await lotSession(fixture, capture, capture.packetB, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    // Requeued after an earlier turn, so the resume sweep, not a command workflow, runs it.
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      retained.attempt,
    ])
    await enterDrain(fixture.runner.pool, fixture.config.actorId, 'worker')
    const scheduled = scheduler()
    assert.strictEqual(
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduled.client()),
      1,
    )
    const [resume] = scheduled.enqueued()
    assert.strictEqual(ScriptedScheduler.attemptOf(resume), retained.attempt)
    // The worker's one slot goes to the `/3` turn; the `/1` lead stays queued for a `/1` worker.
    assert.strictEqual(await scheduled.run(resume, deps(quietTurn)), 'finished')
    assert.strictEqual((await session(fixture, retained.attempt)).session_state, 'finished')
    assert.strictEqual((await session(fixture, lead.attempt)).session_state, 'queued')
    // The completion check counts `/3` work only, so the `/1` lead doesn't hold the drain.
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  })

  test('during the drain, a newer lead whose command workflow ended is woken ahead of more older lot sessions than one scan reads', async (t) => {
    const { fixture, deps, scheduler } = await drainFixture(t, { concurrency: 1 })
    // More `/3` lot sessions than one scan reads, each requeued after an earlier turn, all queued
    // before the lead. One job per lot and stage, so 13 batches of two lots in two stages.
    const lots: string[] = []
    for (let index = 0; index < 13; index++) {
      const batch = await fixture.seedCapture()
      for (const packet of [batch.packetA, batch.packetB]) {
        for (const stage of ['research', 'images'] as const) {
          const queued = await lotSession(fixture, batch, packet, {
            state: 'queued',
            profile: VM3_PROFILE,
            stage,
          })
          lots.push(queued.attempt)
        }
      }
    }
    await fixture.db.pool.query(
      'UPDATE agent_session SET turn_count=1 WHERE attempt_id = ANY($1::uuid[])',
      [lots],
    )
    // The lead, from real evidence, its command workflow run while its batch is paused, so it
    // ends with the lead still queued; then Resume.
    const capture = await fixture.seedCapture()
    await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 }, 'Tape front')
    assert.strictEqual(
      (
        await triggerExamine(fixture.writer.pool, fixture.config, {
          quietMs: 0,
        })
      ).created.length,
      1,
    )
    const lead = await leadOf(fixture, capture.batch.id)
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
    const scheduled = scheduler()
    const client = scheduled.client()
    assert.strictEqual(
      await dispatchProcessingCommands(fixture.runner.pool, client, fixture.config),
      1,
    )
    const [command] = scheduled.enqueued()
    assert.strictEqual(await scheduled.run(command, deps(quietTurn)), 'queued')
    assert.strictEqual(command.status, 'SUCCESS')
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, false)

    await enterDrain(fixture.runner.pool, fixture.config.actorId, 'worker')
    // Every lot claim waits for the lead, so the scan must reach it.
    await wakePendingSessions(fixture.runner.pool, fixture.config, client)
    const woken = scheduled.enqueued().map((workflow) => ScriptedScheduler.attemptOf(workflow))
    assert.strictEqual(woken[0], lead.attempt)
    // The lead takes the one slot, then the lots run in the order the sweeps wake them.
    for (let round = 0; round < 3; round++) {
      for (const workflow of scheduled.enqueued()) {
        assert.strictEqual(await scheduled.run(workflow, deps(quietTurn)), 'finished')
      }
      await wakePendingSessions(fixture.runner.pool, fixture.config, client)
    }
    assert.strictEqual((await session(fixture, lead.attempt)).session_state, 'finished')
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  })

  test('direct switched admission fences late chat and evidence for a finished VM lead across restart', async (t) => {
    const { fixture, deps, scheduler } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 }, 'Front')
    const trigger = () =>
      triggerExamine(fixture.writer.pool, fixture.config, {
        quietMs: 0,
      })
    assert.strictEqual((await trigger()).created.length, 1)
    const lead = await leadOf(fixture, capture.batch.id)
    const scheduled = scheduler()
    const client = scheduled.client()
    await dispatchProcessingCommands(fixture.runner.pool, client, fixture.config)
    assert.strictEqual(await scheduled.run(scheduled.enqueued()[0], deps(quietTurn)), 'finished')
    assert.deepEqual(await fenceRow(fixture), [])
    const actor = fixture.config.actorId
    await admitSwitchedChild(fixture.api.pool, actor, 'api')
    await chat(fixture, lead.job)
    await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 }, 'Back')
    assert.strictEqual((await trigger()).notified.length, 1)
    assert.strictEqual(await wakePendingSessions(fixture.runner.pool, fixture.config, client), 0)
    assert.strictEqual(await pending(fixture, lead.job), 2)
    await admitSwitchedChild(fixture.runner.pool, actor, 'worker')
    await admitSwitchedChild(fixture.runner.pool, actor, 'worker')
    await requireDrainComplete(fixture.db.pool, actor)
  })

  test('evidence uploaded while a drained lead’s turn runs stays pending after it settles, and queues no /3 turn', async (t) => {
    const { fixture, deps, scheduler } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 }, 'Tape front')
    const trigger = () =>
      triggerExamine(fixture.writer.pool, fixture.config, {
        quietMs: 0,
      })
    assert.strictEqual((await trigger()).created.length, 1)
    const lead = await leadOf(fixture, capture.batch.id)
    // The lead's first turn, run by its command workflow, sees chat arrive and settles queued.
    const scheduled = scheduler()
    const client = scheduled.client()
    assert.strictEqual(
      await dispatchProcessingCommands(fixture.runner.pool, client, fixture.config),
      1,
    )
    const firstTurn: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      await chat(fixture, lead.job)
    }
    assert.strictEqual(await scheduled.run(scheduled.enqueued()[0], deps(firstTurn)), 'queued')

    await fence(fixture)
    const attempts = await vm3Attempts(fixture)
    await wakePendingSessions(fixture.runner.pool, fixture.config, client)
    const [resume] = scheduled.enqueued()
    assert.strictEqual(ScriptedScheduler.attemptOf(resume), lead.attempt)
    // The operator adds a photo while the lead's turn runs; the trigger notifies the lead.
    let notice: string | undefined
    const midTurn: SessionDriver = async (provider, context) => {
      await quietTurn(provider, context)
      const back = await seedPhoto(
        fixture,
        capture.batch.id,
        { width: 768, height: 512 },
        'Tape back',
      )
      assert.deepEqual(await trigger(), { created: [], notified: [back.version], failed: [] })
      notice = back.version
    }
    assert.strictEqual(await scheduled.run(resume, deps(midTurn)), 'finished')
    const item = await fixture.db.pool.query<{ seq: string }>(
      `SELECT seq::text FROM agent_session_inbox
     WHERE session_lineage_id=$1 AND kind='evidence' AND payload->>'version_id'=$2`,
      [lead.job, notice],
    )
    assert.strictEqual(item.rowCount, 1)
    assert.ok(BigInt(item.rows[0].seq) > BigInt(await ackedSeq(fixture, lead.job)))
    assert.strictEqual((await session(fixture, lead.attempt)).session_state, 'finished')
    assert.strictEqual(await vm3Attempts(fixture), attempts)
    assert.deepEqual(await sweep(fixture), [])
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  })

  test('the parking pass waits for a Resume committing on the batch and then leaves its attempt queued', async (t) => {
    const { fixture } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const resumed = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
    await fence(fixture)
    // A Resume's own statements (`setBatchPause` in `src/agents/pause.service.ts`): lock the batch, then
    // delete its pause row, held open until the pass waits on the batch.
    const holder = await fixture.db.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [capture.batch.id])
      await holder.query('DELETE FROM agent_batch_pause WHERE batch_id=$1', [capture.batch.id])
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      const pass = parkStrandedAttempts(fixture.runner.pool, fixture.config)
      for (let tries = 0; ; tries++) {
        const blocked = await fixture.db.pool.query(
          `SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,
          [holderPid],
        )
        if (blocked.rowCount) {
          break
        }
        assert.ok(tries < 100, 'the pass never waited on the batch')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.deepEqual(await pass, [])
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
    assert.strictEqual((await session(fixture, resumed.attempt)).parked, null)
    assert.strictEqual((await session(fixture, resumed.attempt)).session_state, 'queued')
  })

  /** The sessions waiting on a lock `holderPid` holds. */
  async function blockedBy(fixture: Fixture, holderPid: number) {
    const blocked = await fixture.db.pool.query(
      `SELECT 1 FROM pg_stat_activity
      WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))`,
      [holderPid],
    )
    return (blocked.rowCount ?? 0) > 0
  }

  test('a claim waits for a duplicate claim that parks the attempt, then leaves it parked', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const duplicate = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      duplicate.attempt,
    ])
    await fence(fixture)
    // A duplicate workflow's claim parking the attempt (`runSessionTurn`'s claim in
    // `src/agents/session/session-runner.service.ts`): the batch shared, which claims don't contend for,
    // the job, attempt and session rows, then the mark, held open until this claim waits on it.
    const holder = await fixture.db.pool.connect()
    let ran = false
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR SHARE', [capture.batch.id])
      await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [duplicate.job])
      await holder.query('SELECT 1 FROM processing_attempt WHERE id=$1 FOR UPDATE', [
        duplicate.attempt,
      ])
      await holder.query('SELECT 1 FROM agent_session WHERE attempt_id=$1 FOR UPDATE', [
        duplicate.attempt,
      ])
      await holder.query(
        "INSERT INTO agent_session_parked(attempt_id,reason) VALUES($1,'unstarted')",
        [duplicate.attempt],
      )
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      const claimed = turn(duplicate.attempt, async () => {
        ran = true
      })
      for (let tries = 0; !(await blockedBy(fixture, holderPid)); tries++) {
        assert.ok(tries < 100, 'the claim never waited on the duplicate')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.strictEqual(await claimed, 'queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
    assert.strictEqual(ran, false)
    assert.deepEqual(await session(fixture, duplicate.attempt), {
      session_state: 'queued',
      turn_count: '1',
      startup_timeouts: 0,
      parked: 'unstarted',
      slot: false,
    })
  })

  test('a claim of a running session refuses without waiting on its locks', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const busy = await lotSession(fixture, capture, capture.packetA, {
      state: 'running',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    // A tool call's transaction on the running session (`requireRunningSession` in
    // `src/agents/tools/handlers.service.ts`): the job, attempt and session rows.
    const holder = await fixture.db.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [busy.job])
      await holder.query('SELECT 1 FROM processing_attempt WHERE id=$1 FOR UPDATE', [busy.attempt])
      await holder.query('SELECT 1 FROM agent_session WHERE attempt_id=$1 FOR UPDATE', [
        busy.attempt,
      ])
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      let outcome: string | undefined
      const claimed = turn(busy.attempt, async () => undefined).then(
        (state) => String(state),
        (error: Error) => error.message,
      )
      void claimed.then((value) => {
        outcome = value
      })
      while (outcome === undefined) {
        assert.strictEqual(await blockedBy(fixture, holderPid), false, 'the claim waited')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.strictEqual(outcome, 'session_not_queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
  })

  for (const hold of ['paused', 'archived'] as const) {
    test(`without the fence a duplicate wake of a running turn whose batch is ${hold} returns queued without waiting, as today`, async (t) => {
      const { fixture, turn } = await drainFixture(t)
      const capture = await fixture.seedCapture()
      const busy = await lotSession(fixture, capture, capture.packetA, {
        state: 'queued',
        profile: VM3_PROFILE,
      })
      let started!: () => void
      const running = new Promise<void>((resolve) => (started = resolve))
      let finish!: () => void
      const finishing = new Promise<void>((resolve) => (finish = resolve))
      const first = turn(busy.attempt, async (provider, context) => {
        started()
        await finishing
        await quietTurn(provider, context)
      })
      await running
      try {
        // The operator holds the batch while the first wake's turn runs.
        if (hold === 'paused') {
          await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
        } else {
          const current = (await fixture.http(`/batches/${capture.batch.id}`)).value as {
            revision: string
          }
          const archiving = await fixture.http(`/batches/${capture.batch.id}/edits`, {
            expected_revision: current.revision,
            change: { kind: 'batch', archived: true },
          })
          assert.strictEqual(archiving.status, 200)
        }
        // A tool call's transaction on the running session (`requireRunningSession` in
        // `src/agents/tools/handlers.service.ts`) holds its job, attempt and session rows.
        const holder = await fixture.db.pool.connect()
        try {
          await holder.query('BEGIN')
          await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [busy.job])
          await holder.query('SELECT 1 FROM processing_attempt WHERE id=$1 FOR UPDATE', [
            busy.attempt,
          ])
          await holder.query('SELECT 1 FROM agent_session WHERE attempt_id=$1 FOR UPDATE', [
            busy.attempt,
          ])
          const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
            .rows[0].pid
          let outcome: string | undefined
          void turn(busy.attempt, async () => {
            throw new Error('the duplicate ran')
          }).then(
            (state) => (outcome = String(state)),
            (error: Error) => (outcome = error.message),
          )
          while (outcome === undefined) {
            assert.strictEqual(await blockedBy(fixture, holderPid), false, 'the claim waited')
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          assert.strictEqual(outcome, 'queued')
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined)
          holder.release()
        }
        assert.strictEqual((await session(fixture, busy.attempt)).session_state, 'running')
      } finally {
        // Released even when an assertion fails, so the first turn ends before the fixture.
        finish()
      }
      await first
      assert.strictEqual((await session(fixture, busy.attempt)).parked, null)
    })
  }

  test('a claim and the cancellation sweep on one cancelled queued attempt take its locks in one order', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const cancelled = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    // Cancelled after its workflow was dispatched, before the claim.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      cancelled.attempt,
    ])
    // Something holding the job row (as every session transition takes it) lines the two up: the
    // real sweep waits on the job first, then the claim, so the sweep takes the job and attempt
    // first once the holder commits.
    const holder = await fixture.db.pool.connect()
    let ran = false
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [cancelled.job])
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      // A second waiter on one row queues behind the first, so it is blocked by the first.
      const waiters = async () =>
        (
          await fixture.db.pool.query(
            `SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND pid<>$1
              AND cardinality(pg_blocking_pids(pid)) > 0`,
            [holderPid],
          )
        ).rowCount ?? 0
      const swept = settleCancelledIdleSessions(fixture.runner.pool, fixture.config).then(
        (count) => String(count),
        (error: Error) => error.message,
      )
      for (let tries = 0; (await waiters()) < 1; tries++) {
        assert.ok(tries < 100, 'the sweep never waited on the job')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      const claimed = turn(cancelled.attempt, async () => {
        ran = true
      }).then(
        (state) => String(state),
        (error: Error) => error.message,
      )
      for (let tries = 0; (await waiters()) < 2; tries++) {
        assert.ok(tries < 100, 'the claim never waited')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query('COMMIT')
      assert.strictEqual(await swept, '1')
      assert.strictEqual(await claimed, 'cancelled')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
    assert.strictEqual(ran, false)
    assert.strictEqual((await session(fixture, cancelled.attempt)).session_state, 'cancelled')
  })

  test('a stale claim that finds its session already running in a paused batch writes no parked mark', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const stale = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    // While this claim is between its unlocked read and the batch lock, a first claim commits the
    // turn running (`setSessionState`) and an operator pauses the batch (`setBatchPause` in
    // `src/agents/pause.service.ts`: the batch locked for update, then its pause row). One transaction
    // stands in for both, holding the batch until the claim waits on it.
    const holder = await fixture.db.pool.connect()
    let ran = false
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR UPDATE', [capture.batch.id])
      const holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid
      const claimed = turn(stale.attempt, async () => {
        ran = true
      }).then(
        (state) => String(state),
        (error: Error) => error.message,
      )
      for (let tries = 0; !(await blockedBy(fixture, holderPid)); tries++) {
        assert.ok(tries < 100, 'the claim never waited on the batch')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await holder.query("UPDATE agent_session SET session_state='running' WHERE attempt_id=$1", [
        stale.attempt,
      ])
      await holder.query("UPDATE processing_attempt SET state='running' WHERE id=$1", [
        stale.attempt,
      ])
      await holder.query('INSERT INTO agent_batch_pause(batch_id,actor_id) VALUES($1,$2)', [
        capture.batch.id,
        fixture.config.actorId,
      ])
      await holder.query('COMMIT')
      assert.strictEqual(await claimed, 'queued')
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
    assert.strictEqual(ran, false)
    assert.strictEqual((await session(fixture, stale.attempt)).session_state, 'running')
    assert.strictEqual((await session(fixture, stale.attempt)).parked, null)
  })

  test('the drain completes at once with no unfinished /3 session', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const done = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    assert.strictEqual(await turn(done.attempt, quietTurn), 'finished')
    await fence(fixture)
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  })

  test('a cancelled attempt whose reap is unconfirmed keeps the drain incomplete until its slot is freed', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const cancelled = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    await expect(
      turn(cancelled.attempt, cancelledUnreaped(fixture, cancelled.job)),
    ).rejects.toThrow(ResearchReapPendingError)
    const held = await retainedVmWork(fixture.db.pool, fixture.config.actorId)
    assert.strictEqual(held.heldSlots, 1)
    const otherActor = randomUUID()
    const sameTarget = await retainedVmWork(fixture.db.pool, otherActor, fixture.identity.target)
    assert.strictEqual(sameTarget.heldSlots, 1)
    const otherTarget = await retainedVmWork(fixture.db.pool, otherActor, randomUUID())
    assert.strictEqual(otherTarget.heldSlots, 0)
    await expect(
      requireDrainComplete(fixture.db.pool, fixture.config.actorId),
    ).rejects.toMatchObject({
      message: 'vm_agent_drain_incomplete',
    })
    await reapConfirmed(fixture)
    assert.deepEqual(await retainedVmWork(fixture.db.pool, fixture.config.actorId), {
      running: 0,
      queued: 0,
      heldSlots: 0,
      heldLanes: 0,
    })
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  })

  test('requireDrainComplete, the check both switched starts call, refuses retained /3 work with no fence ever set, and passes once the drain completes', async (t) => {
    const { fixture, turn, deps, own } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    // A queued, claimable `/3` attempt, then a held slot, each refuse on their own.
    await expect(
      requireDrainComplete(fixture.db.pool, fixture.config.actorId),
    ).rejects.toMatchObject({
      message: 'vm_agent_drain_incomplete',
      code: 'vm_agent_drain_incomplete',
      context: {
        running: 0,
        queued: 1,
        held_slots: 0,
        held_lanes: 0,
        setting: 'INTAKE_VM_AGENT_DRAIN',
      },
    })
    assert.strictEqual(await turn(queued.attempt, quietTurn), 'finished')
    // A `/1` turn from a launch with VM tools off, cancelled with its reap unconfirmed: no `/3`
    // work is left, but the actor's slot is still held.
    const vm1 = { ...VM3_PROFILE, id: 'shared-vm-agent/1' as const }
    const earlier = await lotSession(fixture, capture, capture.packetB, {
      state: 'queued',
      profile: vm1,
    })
    const vm1Worker = {
      ...deps(quietTurn),
      config: { ...fixture.config, profileId: vm1.id },
      drivers: { [vm1.id]: cancelledUnreaped(fixture, earlier.job) },
    }
    await expect(
      ownedTask(own, (signal) => runSessionTurn(vm1Worker, earlier.attempt, signal)),
    ).rejects.toThrow(ResearchReapPendingError)
    assert.deepEqual(await retainedVmWork(fixture.db.pool, fixture.config.actorId), {
      running: 0,
      queued: 0,
      heldSlots: 1,
      heldLanes: 0,
    })
    await expect(
      requireDrainComplete(fixture.db.pool, fixture.config.actorId),
    ).rejects.toMatchObject({
      message: 'vm_agent_drain_incomplete',
    })
    await reapConfirmed(fixture)
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
    // No fence was set, so there is nothing to stamp.
    assert.strictEqual(await stampDrainCompleted(fixture.db.pool, fixture.config.actorId), false)
    assert.deepEqual(await fenceRow(fixture), [])
  })

  test('a set fence is stamped completed once, by the first switched worker start that passes', async (t) => {
    const { fixture, turn } = await drainFixture(t)
    const capture = await fixture.seedCapture()
    const queued = await lotSession(fixture, capture, capture.packetA, {
      state: 'queued',
      profile: VM3_PROFILE,
    })
    await fence(fixture)
    await expect(
      requireDrainComplete(fixture.db.pool, fixture.config.actorId),
    ).rejects.toMatchObject({
      message: 'vm_agent_drain_incomplete',
    })
    assert.strictEqual(await turn(queued.attempt, quietTurn), 'finished')
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
    assert.strictEqual(await stampDrainCompleted(fixture.runner.pool, fixture.config.actorId), true)
    const [stamped] = await fenceRow(fixture)
    assert.notStrictEqual(stamped.completed_at, null)
    assert.strictEqual(
      await stampDrainCompleted(fixture.runner.pool, fixture.config.actorId),
      false,
    )
    assert.deepEqual(await fenceRow(fixture), [stamped])
    // Completed, the fence still refuses a `/3` resume.
    await chat(fixture, queued.job)
    assert.deepEqual(await sweep(fixture), [])
  })

  test('a genuinely fresh actor admits a switched start', async (t) => {
    const { fixture } = await drainFixture(t)
    await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
    await requireDrainComplete(fixture.api.pool, fixture.config.actorId)
    await requireDrainComplete(fixture.runner.pool, fixture.config.actorId)
  })
})
