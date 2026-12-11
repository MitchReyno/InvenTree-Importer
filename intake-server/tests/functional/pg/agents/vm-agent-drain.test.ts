import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { processingFixture } from '../../../support/processing.ts'
import { legacySessionQuestion, lotSession, seedPhoto } from '../../../support/sessions.ts'
import { formedBatch } from '../../../support/lot-pipeline.ts'
import { promptedInbox } from '../../../support/opening-prompt.ts'
import { singleProvider } from '../../../support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { submitSessionInbox, pendingSessionInbox } from '#/agents/tools/inbox.ts'
import {
  closeWithin,
  queueSessionResume,
  runSessionTurn,
  settleCancelledIdleSessions,
  type SessionDriver,
} from '#/agents/session/session-runner.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { startProcessing } from '#/processing/commands.ts'
import { replaceSession } from '#/processing/session-replacement.ts'
import { transaction } from '#/db/database.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import {
  parkStrandedAttempts,
  requireDrainComplete,
  retainedVmWork,
  setDrainFence,
  stampDrainCompleted,
} from '#/agents/vm-drain.ts'

type Fixture = Awaited<ReturnType<typeof processingFixture>>

const VM3 = 'shared-vm-agent/3' as const

/** The sealed selection of a `/3` attempt, as a VM worker's settings would give it. */
const VM3_PROFILE = {
  id: VM3,
  agent: { provider: 'claude' as const, authentication: 'subscription' as const, model: 'haiku' },
  settingsRevision: '1',
}

/** A `/3` actor with a provider on, and the runner's dependencies with a scripted `/3` driver. */
async function drainFixture(t: TestContext) {
  const fixture = await processingFixture({ profileId: VM3 })
  await saveAgentSettings(
    fixture.api.pool,
    fixture.config,
    singleProvider({
      expected_revision: '0',
      selection: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
      session_concurrency: 8,
    }),
  )
  const root = await mkdtemp(join(tmpdir(), 'vm-agent-drain-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // The real session tool server, so a turn's inbox reads go through `read_inbox`.
  const tools = await startSessionToolServer({
    pool: fixture.runner.pool,
    writerPool: fixture.writer.pool,
    config: fixture.config,
    statusIntervalMs: 0,
  })
  // The server before the database it uses.
  t.after(async () => {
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
    runSessionTurn(deps(driver), attemptId, new AbortController().signal)
  return { fixture, turn }
}

/** Sets the actor's fence as a drain worker's start does. */
function fence(fixture: Fixture, setBy: 'api' | 'worker' = 'worker') {
  return transaction(fixture.runner.pool, (client) =>
    setDrainFence(client, fixture.config.actorId, setBy),
  )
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

async function finished(fixture: Fixture, attemptId: string) {
  await fixture.db.pool.query(
    "UPDATE agent_session SET session_state='finished', turn_count=1 WHERE attempt_id=$1",
    [attemptId],
  )
  await fixture.db.pool.query("UPDATE processing_attempt SET state='ready' WHERE id=$1", [
    attemptId,
  ])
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
    assert.equal(row.set_by, first)
    assert.equal(row.completed_at, null)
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

  await assert.rejects(
    startProcessing(fixture.api.pool, fixture.config, capture.batch.id, randomUUID(), {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: capture.batch.revision,
      subject_ids: [capture.packetB.id],
      stages: ['research'],
    }),
    { code: 'vm_agent_draining', statusCode: 409 },
  )
  await assert.rejects(
    replaceSession(fixture.api.pool, fixture.config, capture.batch.id, interrupted.job, 'r', {
      expected_capture_revision: capture.batch.revision,
      expected_revision: '1',
      attempt_id: interrupted.attempt,
    }),
    { code: 'vm_agent_draining', statusCode: 409 },
  )
  const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
  assert.deepEqual(swept.created, [])
  assert.equal(await vm3Attempts(fixture), before)
  // The replaced attempt was not superseded: the refusal came before any write.
  assert.equal((await session(fixture, interrupted.attempt)).session_state, 'interrupted')
  const leads = await fixture.db.pool.query(
    "SELECT 1 FROM processing_job WHERE batch_id=$1 AND stage='examine'",
    [other.batch.id],
  )
  assert.equal(leads.rowCount, 0)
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
  assert.equal(started.attempt_ids.length, 1)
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
  assert.notEqual(replaced.attempt_id, interrupted.attempt)
  const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
  assert.equal(swept.created.length, 1)
  // The interrupted attempt, Start's, the replacement and the new lead.
  assert.equal(await vm3Attempts(fixture), 4)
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
    assert.equal((await session(fixture, leadAttempt)).session_state, 'finished')
  }
})

test('chat to a finished /3 session stays pending under the fence, with no turn queued', async (t) => {
  const { fixture } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const done = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await finished(fixture, done.attempt)
  await fence(fixture)
  await chat(fixture, done.job)
  const woken = await transaction(fixture.runner.pool, (client) =>
    queueSessionResume(client, done.job),
  )
  assert.equal(woken, undefined)
  assert.equal((await session(fixture, done.attempt)).session_state, 'finished')
  assert.equal(await pending(fixture, done.job), 1)
})

test('without the fence, chat to a finished /3 session queues its resume as today', async (t) => {
  const { fixture } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const done = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await finished(fixture, done.attempt)
  await chat(fixture, done.job)
  const woken = await transaction(fixture.runner.pool, (client) =>
    queueSessionResume(client, done.job),
  )
  assert.equal(woken, done.attempt)
  assert.equal((await session(fixture, done.attempt)).session_state, 'queued')
})

test('a retained queued /3 attempt drains: its turn runs and settles finished with items left pending', async (t) => {
  const { fixture, turn } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const queued = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await fence(fixture)
  // Chat lands while the turn runs; the turn reads none of it.
  const midTurn: SessionDriver = async (provider, context) => {
    await quietTurn(provider, context)
    await chat(fixture, queued.job)
  }
  assert.equal(await turn(queued.attempt, midTurn), 'finished')
  assert.deepEqual(await session(fixture, queued.attempt), {
    session_state: 'finished',
    turn_count: '1',
    startup_timeouts: 0,
    parked: null,
    slot: false,
  })
  assert.equal(await pending(fixture, queued.job), 1)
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

/** A queued resume of a session whose earlier turn reached the provider. */
async function resumable(fixture: Fixture, attemptId: string) {
  await fixture.db.pool.query(
    "UPDATE agent_session SET turn_count=1, native_session_id='vm3-conversation' WHERE attempt_id=$1",
    [attemptId],
  )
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
  await resumable(fixture, queued.attempt)
  await chat(fixture, queued.job, 'Sent before the fence.')
  await fence(fixture)
  await chat(fixture, queued.job, 'Sent after the fence.')
  const seen: InboxSeen = { prompt: '', live: [], reads: [] }
  const during = () => chat(fixture, queued.job, 'Sent while the turn runs.').then(() => undefined)
  const driver = readsInbox(seen, () => lastSeq(fixture, queued.job), during)
  assert.equal(await turn(queued.attempt, driver), 'finished')
  assert.equal(promptedInbox(seen.prompt), 0)
  assert.deepEqual(seen.live, [])
  assert.deepEqual(seen.reads, [
    { items: 0, pending: 0 },
    { items: 0, pending: 0 },
  ])
  assert.equal(await ackedSeq(fixture, queued.job), '0')
  assert.equal(await pending(fixture, queued.job), 3)
})

test('a /3 turn claimed before the fence keeps its inbox when the fence is set mid-turn', async (t) => {
  const { fixture, turn } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const queued = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await resumable(fixture, queued.attempt)
  await chat(fixture, queued.job, 'Sent before the claim.')
  const seen: InboxSeen = { prompt: '', live: [], reads: [] }
  const during = async () => {
    await fence(fixture)
    await chat(fixture, queued.job, 'Sent after the fence.')
  }
  const driver = readsInbox(seen, () => lastSeq(fixture, queued.job), during)
  assert.equal(await turn(queued.attempt, driver), 'finished')
  assert.equal((await fenceRow(fixture)).length, 1)
  assert.equal(promptedInbox(seen.prompt), 1)
  assert.equal(seen.live.length, 1)
  // Read from the start, both are still pending; the second read acknowledges them.
  assert.deepEqual(seen.reads, [
    { items: 2, pending: 2 },
    { items: 0, pending: 0 },
  ])
  assert.equal(await ackedSeq(fixture, queued.job), await lastSeq(fixture, queued.job))
  assert.equal(await pending(fixture, queued.job), 0)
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
    assert.equal(typeof (JSON.parse(opening) as { pending_inbox: unknown }).pending_inbox, 'number')
    assert.equal(promptedInbox(opening), fencedFirst ? 0 : 2)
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
    await legacySessionQuestion(fixture, queued, {
      kind: 'quantity',
      subject_id: capture.packetA.id,
      prompt: 'How many are in the packet?',
      reason: 'The label is torn.',
      fields: ['quantity'],
      assumption: 'About 20.',
    })
    await chat(fixture, queued.job)
  }
  assert.equal(await turn(queued.attempt, asks), 'waiting_input')
  assert.equal((await session(fixture, queued.attempt)).parked, null)
  assert.equal(await pending(fixture, queued.job), 1)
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
  assert.equal(await turn(queued.attempt, midTurn), 'queued')
  assert.equal((await session(fixture, queued.attempt)).parked, null)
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

  assert.equal(await turn(unstarted.attempt, sendsNothing), 'queued')
  assert.deepEqual(await session(fixture, unstarted.attempt), {
    session_state: 'queued',
    turn_count: '0',
    startup_timeouts: 0,
    parked: 'unstarted',
    slot: false,
  })
  assert.equal(await turn(timedOut.attempt, timesOut), 'queued')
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
  assert.equal(await turn(unstarted.attempt, mustNotRun), 'queued')
  assert.equal(await turn(timedOut.attempt, mustNotRun), 'queued')
  assert.equal(ran, false)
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
  assert.equal(await turn(paused.attempt, mustNotRun), 'queued')
  assert.equal((await session(fixture, paused.attempt)).parked, 'paused')
  await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, false)
  assert.equal(await turn(paused.attempt, mustNotRun), 'queued')
  assert.equal((await session(fixture, paused.attempt)).parked, 'paused')
  // Its Research and Images have no current results, so the Inventory gate is shut.
  assert.equal(await turn(inventory.attempt, mustNotRun), 'queued')
  assert.equal((await session(fixture, inventory.attempt)).parked, 'inventory_gate')
  assert.equal(ran, false)
})

test('without the fence a paused batch’s attempt stays queued and unparked, as today', async (t) => {
  const { fixture, turn } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const paused = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
  assert.equal(await turn(paused.attempt, quietTurn), 'queued')
  assert.equal((await session(fixture, paused.attempt)).parked, null)
  assert.deepEqual(await parkStrandedAttempts(fixture.runner.pool, fixture.config), [])
})

test('the parking pass parks a paused batch’s attempt whose workflow ended, and the drain completes without unpausing', async (t) => {
  const { fixture } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const stranded = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  const archivedBatch = await fixture.seedCapture()
  const archived = await lotSession(fixture, archivedBatch, archivedBatch.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
  const archiving = await fixture.http(`/batches/${archivedBatch.batch.id}/edits`, {
    expected_revision: archivedBatch.batch.revision,
    change: { kind: 'batch', archived: true },
  })
  assert.equal(archiving.status, 200)
  await fence(fixture)
  assert.deepEqual(await retainedVmWork(fixture.db.pool, fixture.config.actorId), {
    running: 0,
    queued: 2,
    heldSlots: 0,
    heldLanes: 0,
  })
  await assert.rejects(requireDrainComplete(fixture.db.pool, fixture.config.actorId), {
    message: 'vm_agent_drain_incomplete',
  })
  const parked = await parkStrandedAttempts(fixture.runner.pool, fixture.config)
  assert.deepEqual(parked.sort(), [stranded.attempt, archived.attempt].sort())
  assert.equal((await session(fixture, stranded.attempt)).parked, 'paused')
  assert.equal((await session(fixture, archived.attempt)).parked, 'archived')
  // Run again, it changes nothing.
  assert.deepEqual(await parkStrandedAttempts(fixture.runner.pool, fixture.config), [])
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  const pause = await fixture.db.pool.query('SELECT 1 FROM agent_batch_pause WHERE batch_id=$1', [
    capture.batch.id,
  ])
  assert.equal(pause.rowCount, 1)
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
  // A Resume's own statements (`setBatchPause` in `src/agents/pause.ts`): lock the batch, then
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
  assert.equal((await session(fixture, resumed.attempt)).parked, null)
  assert.equal((await session(fixture, resumed.attempt)).session_state, 'queued')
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
  // `src/agents/session/session-runner.ts`): the batch shared, which claims don't contend for,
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
    assert.equal(await claimed, 'queued')
  } finally {
    await holder.query('ROLLBACK').catch(() => undefined)
    holder.release()
  }
  assert.equal(ran, false)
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
  // `src/agents/tools/handlers.ts`): the job, attempt and session rows.
  const holder = await fixture.db.pool.connect()
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT 1 FROM processing_job WHERE id=$1 FOR UPDATE', [busy.job])
    await holder.query('SELECT 1 FROM processing_attempt WHERE id=$1 FOR UPDATE', [busy.attempt])
    await holder.query('SELECT 1 FROM agent_session WHERE attempt_id=$1 FOR UPDATE', [busy.attempt])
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
      assert.equal(await blockedBy(fixture, holderPid), false, 'the claim waited')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(outcome, 'session_not_queued')
  } finally {
    await holder.query('ROLLBACK').catch(() => undefined)
    holder.release()
  }
})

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
    assert.equal(await swept, '1')
    assert.equal(await claimed, 'cancelled')
  } finally {
    await holder.query('ROLLBACK').catch(() => undefined)
    holder.release()
  }
  assert.equal(ran, false)
  assert.equal((await session(fixture, cancelled.attempt)).session_state, 'cancelled')
})

test('the drain completes at once with no unfinished /3 session', async (t) => {
  const { fixture } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const done = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  await finished(fixture, done.attempt)
  await fence(fixture)
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
})

test('a cancelled attempt whose reap is unconfirmed keeps the drain incomplete until its slot is freed', async (t) => {
  const { fixture } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const cancelled = await lotSession(fixture, capture, capture.packetA, {
    state: 'running',
    profile: VM3_PROFILE,
  })
  // Cancelled while its VM turn ran; the worker stopped before the guest confirmed the reap.
  await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
    cancelled.attempt,
  ])
  await fixture.db.pool.query(
    "UPDATE agent_session SET session_state='cancelling', turn_count=1 WHERE attempt_id=$1",
    [cancelled.attempt],
  )
  await fixture.db.pool.query(
    `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child,vm_command)
     VALUES($1,0,$2,now(),1,'vm','{}')`,
    [fixture.identity.actor, cancelled.attempt],
  )
  await fence(fixture)
  assert.deepEqual(await retainedVmWork(fixture.db.pool, fixture.config.actorId), {
    running: 1,
    queued: 0,
    heldSlots: 1,
    heldLanes: 0,
  })
  await assert.rejects(requireDrainComplete(fixture.db.pool, fixture.config.actorId), {
    message: 'vm_agent_drain_incomplete',
  })
  // The guest confirms the reap: the slot is freed and the session settles cancelled.
  await fixture.db.pool.query(
    'UPDATE agent_slot SET attempt_id=NULL,claimed_at=NULL,turn=NULL,turn_child=NULL,vm_command=NULL WHERE attempt_id=$1',
    [cancelled.attempt],
  )
  await fixture.db.pool.query(
    "UPDATE agent_session SET session_state='cancelled' WHERE attempt_id=$1",
    [cancelled.attempt],
  )
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
})

test('the switched start refuses retained /3 work with no fence ever set, and admits once the drain completes', async (t) => {
  const { fixture, turn } = await drainFixture(t)
  const capture = await fixture.seedCapture()
  const queued = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: VM3_PROFILE,
  })
  // A queued, claimable `/3` attempt, then a held slot, each refuse on their own.
  await assert.rejects(requireDrainComplete(fixture.db.pool, fixture.config.actorId), {
    message: 'vm_agent_drain_incomplete',
  })
  assert.equal(await turn(queued.attempt, quietTurn), 'finished')
  await fixture.db.pool.query(
    // The turn's claim made the actor's slot rows; one is held again.
    `UPDATE agent_slot SET attempt_id=$2,claimed_at=now(),turn=2,turn_child='host'
     WHERE actor_id=$1 AND slot_index=0`,
    [fixture.identity.actor, queued.attempt],
  )
  await assert.rejects(requireDrainComplete(fixture.db.pool, fixture.config.actorId), {
    message: 'vm_agent_drain_incomplete',
  })
  await fixture.db.pool.query(
    'UPDATE agent_slot SET attempt_id=NULL,claimed_at=NULL,turn=NULL,turn_child=NULL WHERE actor_id=$1',
    [fixture.identity.actor],
  )
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  // No fence was set, so there is nothing to stamp.
  assert.equal(await stampDrainCompleted(fixture.db.pool, fixture.config.actorId), false)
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
  await assert.rejects(requireDrainComplete(fixture.db.pool, fixture.config.actorId), {
    message: 'vm_agent_drain_incomplete',
  })
  assert.equal(await turn(queued.attempt, quietTurn), 'finished')
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  assert.equal(await stampDrainCompleted(fixture.runner.pool, fixture.config.actorId), true)
  const [stamped] = await fenceRow(fixture)
  assert.notEqual(stamped.completed_at, null)
  assert.equal(await stampDrainCompleted(fixture.runner.pool, fixture.config.actorId), false)
  assert.deepEqual(await fenceRow(fixture), [stamped])
  // Completed, the fence still refuses a `/3` resume.
  await chat(fixture, queued.job)
  const woken = await transaction(fixture.runner.pool, (client) =>
    queueSessionResume(client, queued.job),
  )
  assert.equal(woken, undefined)
})

test('a genuinely fresh actor admits a switched start', async (t) => {
  const { fixture } = await drainFixture(t)
  await requireDrainComplete(fixture.db.pool, fixture.config.actorId)
  await requireDrainComplete(fixture.api.pool, fixture.config.actorId)
  await requireDrainComplete(fixture.runner.pool, fixture.config.actorId)
})
