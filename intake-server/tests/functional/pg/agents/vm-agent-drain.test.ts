import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processingFixture } from '../../../support/processing.ts'
import { legacySessionQuestion, lotSession, seedPhoto } from '../../../support/sessions.ts'
import { formedBatch } from '../../../support/lot-pipeline.ts'
import { singleProvider } from '../../../support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { submitSessionInbox, pendingSessionInbox } from '#/agents/tools/inbox.ts'
import {
  queueSessionResume,
  runSessionTurn,
  type SessionDriver,
} from '#/agents/session/session-runner.ts'
import { SessionCapacityUnavailable } from '#/agents/session/session-adapters.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { triggerExamine } from '#/processing/examine-trigger.ts'
import { startProcessing } from '#/processing/commands.ts'
import { replaceSession } from '#/processing/session-replacement.ts'
import { transaction } from '#/db/database.ts'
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
  t.after(() => fixture.dispose())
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
  const deps = (driver: SessionDriver) => ({
    pool: fixture.runner.pool,
    config: fixture.config,
    host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
    toolUrl: 'http://127.0.0.1:1/unused',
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

test('the fence is written once, by whichever child starts first, and nothing clears it', async (t) => {
  const { fixture } = await drainFixture(t)
  assert.deepEqual(await fenceRow(fixture), [])
  await fence(fixture, 'api')
  const [first] = await fenceRow(fixture)
  // The worker starting after the API changes nothing.
  await fence(fixture, 'worker')
  assert.deepEqual(await fenceRow(fixture), [first])
  assert.equal(first.set_by, 'api')
  assert.equal(first.completed_at, null)
  // A worker or API restarted with the setting off writes nothing, so the fence stands.
  assert.deepEqual(await fenceRow(fixture), [first])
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
  const swept = await triggerExamine(fixture.writer.pool, fixture.config, { quietMs: 0 })
  assert.equal(swept.created.length, 1)
  assert.equal(await vm3Attempts(fixture), 2)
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
