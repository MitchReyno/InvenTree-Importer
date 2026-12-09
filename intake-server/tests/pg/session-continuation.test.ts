import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type {
  AgentSessionListDto,
  ProcessingSnapshotDto,
  ProcessingStateDto,
  SessionContinuationDto,
  SessionHistoryDto,
  SessionStateDto,
} from '@invimport/contracts'
import { processingFixture } from '../support/processing.ts'
import { lotSession, nextSessionAttempt } from '../support/sessions.ts'
import { formedBatch, settleClear, type Fixture } from '../support/lot-pipeline.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { runSessionTurn } from '#/agents/session/session-runner.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.ts'
import { supersedeJobAttempts } from '#/processing/supersede.ts'
import { transaction } from '#/db/database.ts'

/**
 * The continuation every session read returns, checked against what the gates do. Each case is a
 * combination of facts from a fixed seed; set `CONTINUATION_SEED`, `CONTINUATION_CASES` and
 * `CONTINUATION_GROUP_CASES` to search further. A failure prints the seed and the case.
 */
const SEED = Number(process.env.CONTINUATION_SEED ?? 490)
const CASES = Number(process.env.CONTINUATION_CASES ?? 40)
const GROUP_CASES = Number(process.env.CONTINUATION_GROUP_CASES ?? 16)

/** A small seeded generator (mulberry32), so a printed seed replays the same cases. */
function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]) => values[Math.floor(next() * values.length)],
  }
}

/**
 * The session states the runner writes. `waiting_for_capacity` is a Processing state only: no
 * session path sets a session to it (`session-runner.ts` maps it, and nothing writes it).
 */
const STATES: SessionStateDto[] = [
  'queued',
  'running',
  'waiting_input',
  'finished',
  'cancelling',
  'cancelled',
  'interrupted',
  'failed',
  'waiting_for_login',
  'resume_unavailable',
]

/**
 * The attempt and job state each session state commits, as `setSessionState` writes them
 * (`attemptStateFor` in `session-runner.ts`). The generator sets states directly: reaching each
 * through the runner needs a provider turn that ends in it, and `session-failures.test.ts`
 * reaches the interrupted, failed, cancelled and reap-pending ones that way.
 */
const ATTEMPT_STATE: Record<SessionStateDto, ProcessingStateDto> = {
  queued: 'queued',
  running: 'running',
  waiting_input: 'waiting_for_user',
  finished: 'ready',
  cancelling: 'running',
  cancelled: 'cancelled',
  interrupted: 'interrupted',
  failed: 'failed',
  waiting_for_login: 'waiting_for_login',
  waiting_for_capacity: 'waiting_for_capacity',
  resume_unavailable: 'interrupted',
}

/** States Start fresh replaces (`REPLACEABLE_STATES`), so the route moves the job on. */
const REPLACEABLE = new Set([
  'cancelled',
  'failed',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])
/** Settled states whose attempt the cancellation route takes (`cancellableStates`). */
const CANCELLABLE = new Set([
  'waiting_input',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])

/** A test double for DBOS that records what the wake sweep enqueues. */
function recordingScheduler() {
  const enqueued: string[] = []
  const scheduler = {
    getWorkflow: async () => null,
    enqueue: async (_options: unknown, attemptId: string) => {
      enqueued.push(attemptId)
    },
  }
  return { enqueued, scheduler: scheduler as never }
}

type Batch = { id: string }

async function batchRevision(fixture: Fixture, batchId: string) {
  const rows = await fixture.db.pool.query<{ revision: string }>(
    'SELECT revision::text FROM capture_batch WHERE id=$1',
    [batchId],
  )
  return rows.rows[0].revision
}

async function setArchived(fixture: Fixture, batch: Batch, archived: boolean) {
  const edited = await fixture.http(`/batches/${batch.id}/edits`, {
    expected_revision: await batchRevision(fixture, batch.id),
    change: { kind: 'batch', archived },
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.value))
}

async function sessionState(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{ session_state: SessionStateDto }>(
    'SELECT session_state FROM agent_session WHERE attempt_id=$1',
    [attemptId],
  )
  return rows.rows[0].session_state
}

/** A chat send naming its session, as every page sends one; the refusal code, or `accepted`. */
async function send(
  fixture: Fixture,
  batch: Batch,
  jobId: string,
  attemptId: string | undefined,
): Promise<string> {
  try {
    await submitSessionInbox(fixture.db.pool, {
      binding: fixture.config,
      batchId: batch.id,
      lineageId: jobId,
      actorId: fixture.config.actorId,
      idempotencyKey: `chat:${randomUUID()}`,
      kind: 'chat',
      payload: { text: 'Check the marking again' },
      ...(attemptId ? { attemptId } : {}),
    })
    return 'accepted'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

/**
 * Whether a send from `jobId` and the wake sweep after it continue the session: the inbox takes
 * it and the sweep queues the attempt.
 */
async function messageContinues(
  fixture: Fixture,
  batch: Batch,
  jobId: string,
  attemptId: string,
): Promise<{ sent: string; queued: boolean }> {
  const sent = await send(fixture, batch, jobId, attemptId)
  const { scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  return { sent, queued: (await sessionState(fixture, attemptId)) === 'queued' }
}

/** Every read's continuation for one job's view of one attempt, which must all agree. */
async function readContinuation(
  fixture: Fixture,
  batch: Batch,
  jobId: string,
  attemptId: string,
  label: string,
) {
  const history = (
    await fixture.http(`/batches/${batch.id}/processing/${jobId}/history?attempt_id=${attemptId}`)
  ).value as SessionHistoryDto
  const shown = history.session.attempts.find((attempt) => attempt.id === attemptId)
  assert.ok(shown?.continuation, `${label}: the history gives the continuation`)
  const continuation = shown.continuation
  const lot = shown.lots?.find((member) => member.job_id === jobId)
  if (lot) {
    assert.deepEqual(lot.continuation, continuation, `${label}: the history's lot agrees`)
  }
  const list = (await fixture.http(`/agent-sessions?batch_id=${batch.id}`))
    .value as AgentSessionListDto
  const row = list.sessions.find((item) => item.attempt_id === attemptId && item.job_id === jobId)
  if (row) {
    assert.deepEqual(row.continuation, continuation, `${label}: the Agents row agrees`)
  }
  for (const item of list.sessions.filter((item) => item.attempt_id === attemptId)) {
    const listed = item.lots?.find((member) => member.job_id === jobId)
    if (listed) {
      assert.deepEqual(listed.continuation, continuation, `${label}: the Agents row's lot agrees`)
    }
  }
  const snapshot = (await fixture.http(`/batches/${batch.id}/processing`))
    .value as ProcessingSnapshotDto
  const job = snapshot.jobs.find((item) => item.id === jobId)
  if (job?.attempt_id === attemptId) {
    assert.deepEqual(job.continuation, continuation, `${label}: the Processing read agrees`)
  }
  return continuation
}

/** The batch gates a step clears, so a prerequisite can be cleared to see the gate accept. */
async function clearStep(
  fixture: Fixture,
  batch: Batch,
  step: SessionContinuationDto['needs'][number],
) {
  if (step === 'resume_agents') {
    await setBatchPause(fixture.api.pool, fixture.config, batch.id, false)
  }
  if (step === 'unarchive') {
    await setArchived(fixture, batch, false)
  }
  // Signing in has no server gate: a fresh session for a signed-out agent fails its first turn.
}

/**
 * Checks a continuation against the gates for a session of one job:
 * - `message`: the inbox takes a send and the sweep queues it, once each step is cleared and not
 *   before;
 * - `queued`: the sweep enqueues its turn, once each step is cleared and not before;
 * - `fresh`: Start fresh is accepted once the batch is unarchived, and not before;
 * - `replaced` and `history`: no send names it, and no wake queues it;
 * - any other action: no send and sweep continue it.
 */
async function assertGates(
  fixture: Fixture,
  batch: Batch,
  view: { jobId: string; attemptId: string },
  continuation: SessionContinuationDto,
  label: string,
) {
  const { action, needs } = continuation
  const { jobId, attemptId } = view
  if (action === 'message') {
    const sender = continuation.lot?.via?.job_id ?? jobId
    if (continuation.lot) {
      assert.equal(
        await send(fixture, batch, jobId, attemptId),
        'session_not_reading',
        `${label}: the lot's own send is refused`,
      )
    }
    for (const [index, step] of needs.entries()) {
      const before = await messageContinues(fixture, batch, sender, attemptId)
      assert.equal(before.queued, false, `${label}: continues before ${step}`)
      if (step === 'unarchive') {
        assert.equal(before.sent, 'batch_archived', `${label}: archived send`)
      }
      if (index === 0 && step === 'resume_agents' && !needs.includes('unarchive')) {
        assert.equal(before.sent, 'accepted', `${label}: a paused batch takes the send`)
      }
      await clearStep(fixture, batch, step)
    }
    const after = await messageContinues(fixture, batch, sender, attemptId)
    assert.deepEqual(after, { sent: 'accepted', queued: true }, `${label}: message continues it`)
    return
  }
  if (action === 'queued') {
    for (const step of needs) {
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      assert.equal(enqueued.includes(attemptId), false, `${label}: claimed before ${step}`)
      await clearStep(fixture, batch, step)
    }
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    assert.equal(enqueued.includes(attemptId), true, `${label}: the queue takes it`)
    return
  }
  if (action === 'fresh') {
    const eligible = () =>
      transaction(fixture.api.pool, async (client) =>
        (await startFreshEligibility(client, fixture.config, [jobId])).get(jobId)!,
      )
    for (const step of needs) {
      if (step === 'unarchive') {
        // Only a session that isn't replaceable is refused before the archive check
        // (`startFreshEligibility`), as a cancel is before the sweep settles its row.
        const first =
          continuation.fresh_refusal === 'session_not_replaceable'
            ? 'session_not_replaceable'
            : 'batch_archived'
        assert.deepEqual(
          await eligible(),
          { allowed: false, reason: first },
          `${label}: Start fresh before unarchiving`,
        )
      }
      await clearStep(fixture, batch, step)
    }
    const expected = continuation.fresh_refusal
      ? { allowed: false, reason: continuation.fresh_refusal }
      : { allowed: true }
    assert.deepEqual(await eligible(), expected, `${label}: Start fresh`)
    return
  }
  if (action === 'replaced' || action === 'history') {
    assert.equal(
      await send(fixture, batch, jobId, attemptId),
      'session_not_reading',
      `${label}: a send naming it is refused`,
    )
  }
  // Nothing the operator sends continues it: not a send naming it, nor the lot's own lineage.
  for (const named of [attemptId, undefined]) {
    const before = await sessionState(fixture, attemptId)
    await send(fixture, batch, jobId, named)
    const { scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    const after = await sessionState(fixture, attemptId)
    assert.ok(after === before || after !== 'queued', `${label}: a send woke a ${action} session`)
  }
}

type SingleCase = {
  state: SessionStateDto
  job: 'current' | 'moved_on' | 'unclaimed'
  cancel: boolean
  paused: boolean
  archived: boolean
}

function singleCase(random: ReturnType<typeof generator>): SingleCase {
  const state = random.pick(STATES)
  const job = random.pick(['current', 'current', 'current', 'moved_on', 'unclaimed'] as const)
  return {
    state,
    job,
    cancel: job === 'current' && CANCELLABLE.has(state) && random.chance(0.4),
    paused: random.chance(0.5),
    archived: random.chance(0.4),
  }
}

/** Sets a session's state, with the attempt and job states it commits (`ATTEMPT_STATE`). */
async function setState(
  fixture: Fixture,
  session: { job: string; attempt: string },
  state: SessionStateDto,
) {
  await fixture.db.pool.query(
    'UPDATE agent_session SET session_state=$2, turn_count=GREATEST(turn_count,1) WHERE attempt_id=$1',
    [session.attempt, state],
  )
  await fixture.db.pool.query('UPDATE processing_attempt SET state=$2 WHERE id=$1', [
    session.attempt,
    ATTEMPT_STATE[state],
  ])
  await fixture.db.pool.query('UPDATE processing_job SET state=$2 WHERE id=$1', [
    session.job,
    ATTEMPT_STATE[state],
  ])
}

/** Builds one case's facts through the routes where one reaches the fact. */
async function arrange(
  fixture: Fixture,
  facts: SingleCase,
): Promise<{ batch: Batch; session: { job: string; attempt: string } }> {
  const capture = await fixture.seedCapture()
  const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
  await setState(fixture, session, facts.state)
  if (facts.job === 'moved_on') {
    const revisions = await fixture.db.pool.query<{ job: string; batch: string }>(
      `SELECT job.revision::text AS job, batch.revision::text AS batch
       FROM processing_job job JOIN capture_batch batch ON batch.id = job.batch_id WHERE job.id=$1`,
      [session.job],
    )
    const fresh = REPLACEABLE.has(facts.state)
      ? await fixture.http(`/batches/${capture.batch.id}/processing/${session.job}/replacement`, {
          expected_capture_revision: revisions.rows[0].batch,
          expected_revision: revisions.rows[0].job,
          attempt_id: session.attempt,
        })
      : undefined
    if (fresh) {
      assert.equal(fresh.status, 202, JSON.stringify(fresh.value))
    } else {
      // A retry or restart takes over from a session Start fresh doesn't replace; the helper
      // seals the next attempt as `nextSessionAttempt`'s callers' retries do.
      await nextSessionAttempt(fixture, capture, session, capture.packetA, 2, {
        id: 'synthetic-session/1',
      })
    }
  }
  if (facts.job === 'unclaimed') {
    // A `/7` lot Start fresh or Match requeues waits unclaimed (`queueLotWork`); this fixture's
    // session has no lot pipeline, so the requeue is written as `lot-groups.test.ts` writes it.
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, session.job)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
           revision=revision+1 WHERE id=$1`,
        [session.job],
      )
    })
  }
  if (facts.cancel) {
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [session.job],
    )
    const cancelled = await fixture.http(
      `/batches/${capture.batch.id}/processing/${session.job}/cancellation`,
      { expected_revision: revision.rows[0].revision, attempt_id: session.attempt },
    )
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
  }
  if (facts.paused) {
    await setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true)
  }
  if (facts.archived) {
    await setArchived(fixture, capture.batch, true)
  }
  return { batch: capture.batch, session }
}

/** Leaves a case's batch where no later case's sweep touches it. */
async function retire(fixture: Fixture, batch: Batch) {
  await setBatchPause(fixture.api.pool, fixture.config, batch.id, true)
}

async function checkSingleCase(fixture: Fixture, facts: SingleCase, label: string) {
  const { batch, session } = await arrange(fixture, facts)
  try {
    const continuation = await readContinuation(fixture, batch, session.job, session.attempt, label)
    await assertGates(
      fixture,
      batch,
      { jobId: session.job, attemptId: session.attempt },
      continuation,
      label,
    )
    return continuation
  } finally {
    await retire(fixture, batch)
  }
}

test(`the continuation of a one-lot session matches its gates (seed ${SEED}, ${CASES} cases)`, async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  const random = generator(SEED)
  const seen = new Map<string, number>()
  try {
    for (let index = 0; index < CASES; index += 1) {
      const facts = singleCase(random)
      const label = `seed ${SEED} case ${index} ${JSON.stringify(facts)}`
      try {
        const continuation = await checkSingleCase(fixture, facts, label)
        const key = `${continuation.action}${continuation.needs.length ? `+${continuation.needs.join('+')}` : ''}`
        seen.set(key, (seen.get(key) ?? 0) + 1)
      } catch (error) {
        process.stderr.write(`continuation case failed: ${label}\n`)
        throw error
      }
    }
    process.stdout.write(`continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
  } finally {
    await fixture.dispose()
  }
})

/**
 * Hand-written regressions for each case review rounds 1 and 2 found, so a change to the
 * generator can't lose one.
 */
const REGRESSIONS: Record<string, SingleCase> = {
  'an interruption a message resumes': {
    state: 'interrupted',
    job: 'current',
    cancel: false,
    paused: false,
    archived: false,
  },
  'an interruption in a paused batch waits for its agents': {
    state: 'interrupted',
    job: 'current',
    cancel: false,
    paused: true,
    archived: false,
  },
  'an archived and paused interruption needs both Resume and unarchive': {
    state: 'interrupted',
    job: 'current',
    cancel: false,
    paused: true,
    archived: true,
  },
  'an archived VM crash settled failed needs unarchive before Start fresh': {
    state: 'failed',
    job: 'current',
    cancel: false,
    paused: false,
    archived: true,
  },
  'a session cancelled before the sweep reads as cancelled': {
    state: 'interrupted',
    job: 'current',
    cancel: true,
    paused: false,
    archived: false,
  },
  // Found by seed 4900: Start fresh waits for the sweep, then for the archive.
  'an idle session cancelled in an archived batch waits for the sweep before Start fresh': {
    state: 'waiting_input',
    job: 'current',
    cancel: true,
    paused: false,
    archived: true,
  },
  'a session Start fresh replaced is history': {
    state: 'interrupted',
    job: 'moved_on',
    cancel: false,
    paused: false,
    archived: false,
  },
  'a session whose lot went back to the queue is history': {
    state: 'interrupted',
    job: 'unclaimed',
    cancel: false,
    paused: false,
    archived: false,
  },
  "a session that can't be resumed needs a fresh one": {
    state: 'resume_unavailable',
    job: 'current',
    cancel: false,
    paused: false,
    archived: false,
  },
  'a queued session in a paused batch waits for its agents': {
    state: 'queued',
    job: 'current',
    cancel: false,
    paused: true,
    archived: false,
  },
}

const REGRESSION_EXPECTED: Record<string, SessionContinuationDto> = {
  'an interruption a message resumes': { action: 'message', needs: [] },
  'an interruption in a paused batch waits for its agents': {
    action: 'message',
    needs: ['resume_agents'],
  },
  'an archived and paused interruption needs both Resume and unarchive': {
    action: 'message',
    needs: ['resume_agents', 'unarchive'],
  },
  'an archived VM crash settled failed needs unarchive before Start fresh': {
    action: 'fresh',
    needs: ['unarchive'],
    stopped: 'failed',
  },
  'a session cancelled before the sweep reads as cancelled': {
    action: 'fresh',
    needs: [],
    stopped: 'cancelled',
  },
  'an idle session cancelled in an archived batch waits for the sweep before Start fresh': {
    action: 'fresh',
    needs: ['unarchive'],
    stopped: 'cancelled',
    fresh_refusal: 'session_not_replaceable',
  },
  'a session Start fresh replaced is history': { action: 'replaced', needs: [] },
  'a session whose lot went back to the queue is history': { action: 'history', needs: [] },
  "a session that can't be resumed needs a fresh one": {
    action: 'fresh',
    needs: [],
    stopped: 'resume_unavailable',
  },
  'a queued session in a paused batch waits for its agents': {
    action: 'queued',
    needs: ['resume_agents'],
  },
}

for (const [name, facts] of Object.entries(REGRESSIONS)) {
  test(`regression: ${name}`, async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    try {
      const { batch, session } = await arrange(fixture, facts)
      const continuation = await readContinuation(
        fixture,
        batch,
        session.job,
        session.attempt,
        name,
      )
      assert.deepEqual(continuation, REGRESSION_EXPECTED[name])
      await assertGates(
        fixture,
        batch,
        { jobId: session.job, attemptId: session.attempt },
        continuation,
        name,
      )
    } finally {
      await fixture.dispose()
    }
  })
}

type GroupBatch = Awaited<ReturnType<typeof formedBatch>>

/** The research lots of a group batch and the attempt holding them. */
async function researchMembers(fixture: Fixture, batchId: string) {
  const rows = await fixture.db.pool.query<{
    job_id: string
    lot_id: string
    attempt_id: string | null
  }>(
    `SELECT j.id AS job_id, j.subject_id AS lot_id, j.current_attempt_id AS attempt_id
       FROM processing_job j WHERE j.batch_id=$1 AND j.stage='research' ORDER BY j.id`,
    [batchId],
  )
  return rows.rows
}

/**
 * Acknowledges everything a group's lineages hold, as the session's `read_inbox` does, so each
 * case's wake is decided by its own send. Written directly: the turn that reads them is the
 * runner's, which these cases don't run.
 */
async function acknowledgeAll(fixture: Fixture, batchId: string) {
  await fixture.db.pool.query(
    `INSERT INTO agent_session_cursor(session_lineage_id, acked_seq, acked_at)
     SELECT x.session_lineage_id, max(x.seq), now() FROM agent_session_inbox x
       JOIN agent_session_lineage l ON l.id = x.session_lineage_id WHERE l.batch_id=$1
      GROUP BY x.session_lineage_id
     ON CONFLICT (session_lineage_id) DO UPDATE SET acked_seq=EXCLUDED.acked_seq, acked_at=now()`,
    [batchId],
  )
  await fixture.db.pool.query(
    `INSERT INTO processing_group_control_cursor(lineage_id, acked_seq)
     SELECT x.session_lineage_id, max(x.seq) FROM agent_session_inbox x
       JOIN processing_lot_group g ON g.lineage_id = x.session_lineage_id
       JOIN processing_attempt a ON a.id = g.attempt_id WHERE a.batch_id=$1
      GROUP BY x.session_lineage_id
     ON CONFLICT (lineage_id) DO UPDATE SET acked_seq=EXCLUDED.acked_seq`,
    [batchId],
  )
}

type GroupCase = {
  state: 'waiting_input' | 'finished' | 'interrupted' | 'failed'
  held: string[]
  viewer: string
  paused: boolean
  archived: boolean
}

test(`the continuation of each lot of a group session matches its gates (seed ${SEED}, ${GROUP_CASES} cases)`, async (t) => {
  const batch: GroupBatch = await formedBatch(t, {
    stageInputs: true,
    note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
    lotsPerSession: { research: 3, images: 3 },
  })
  const { fixture, batchId } = batch
  const random = generator(SEED + 1)
  const initial = await researchMembers(fixture, batchId)
  const attemptId = initial[0].attempt_id!
  assert.ok(
    initial.every((member) => member.attempt_id === attemptId),
    'one group holds the lots',
  )
  await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
  const target = { id: batchId }
  const seen = new Map<string, number>()
  /** Arranges one group case through the routes, then checks its continuation against the gates. */
  async function groupCase(facts: GroupCase, label: string) {
    try {
      // Reset what the previous case left: no holds, live batch, the drawn session state.
      await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
      if (
        (
          await fixture.db.pool.query('SELECT 1 FROM capture_batch WHERE id=$1 AND archived', [
            batchId,
          ])
        ).rowCount
      ) {
        await setArchived(fixture, target, false)
      }
      await settleClear(fixture)
      if (facts.held.length) {
        const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
          lot_ids: facts.held,
        })
        assert.equal(checked.status, 202, JSON.stringify(checked.value))
      }
      // The group's session state is set directly, as in the one-lot cases.
      await fixture.db.pool.query('UPDATE agent_session SET session_state=$2 WHERE attempt_id=$1', [
        attemptId,
        facts.state,
      ])
      await acknowledgeAll(fixture, batchId)
      if (facts.paused) {
        await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
      }
      if (facts.archived) {
        await setArchived(fixture, target, true)
      }
      const continuation = await readContinuation(fixture, target, facts.viewer, attemptId, label)
      const key = `${continuation.action}${continuation.lot ? `:${continuation.lot.standing}${continuation.lot.via ? '-via' : '-none'}` : ''}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
      if (continuation.action === 'none' && continuation.lot) {
        // No lot can carry a message: the viewer's own send is refused, and no other lot's
        // send wakes the session.
        assert.equal(
          await send(fixture, target, facts.viewer, attemptId),
          'session_not_reading',
          `${label}: the viewer's send`,
        )
        for (const member of await researchMembers(fixture, batchId)) {
          const outcome = await messageContinues(fixture, target, member.job_id, attemptId)
          assert.equal(outcome.queued, false, `${label}: ${member.lot_id} woke it`)
        }
        return continuation
      }
      await assertGates(fixture, target, { jobId: facts.viewer, attemptId }, continuation, label)
      return continuation
    } catch (error) {
      process.stderr.write(`group continuation case failed: ${label}\n`)
      throw error
    }
  }

  // Named regressions first, while all three lots are still in the group.
  const lots = initial.map((member) => member.lot_id)
  const jobs = initial.map((member) => member.job_id)
  const live = { paused: false, archived: false }
  const GROUP_REGRESSIONS: [string, GroupCase, (c: SessionContinuationDto) => void][] = [
    [
      'a lot Match holds messages the session through a lot still in it',
      { state: 'interrupted', held: [lots[0]], viewer: jobs[0], ...live },
      (c) => {
        assert.equal(c.action, 'message')
        assert.equal(c.lot?.standing, 'held')
        assert.ok(c.lot?.via && c.lot.via.lot_id !== lots[0])
      },
    ],
    [
      'with every lot held, no lot can message the session',
      { state: 'interrupted', held: lots, viewer: jobs[1], ...live },
      (c) =>
        assert.deepEqual(c, { action: 'none', needs: [], lot: { standing: 'held', via: null } }),
    ],
    [
      // Start fresh's Match gate is the viewing lot's own (`startFreshEligibility`).
      "a stopped group's held lot waits for Match before a fresh session",
      { state: 'failed', held: [lots[0]], viewer: jobs[0], ...live },
      (c) =>
        assert.deepEqual(c, {
          action: 'fresh',
          needs: [],
          stopped: 'failed',
          fresh_refusal: 'match_waiting',
        }),
    ],
    [
      "an archived batch doesn't hide that Match holds a stopped group's lot",
      { state: 'failed', held: [lots[0]], viewer: jobs[0], paused: true, archived: true },
      (c) =>
        assert.deepEqual(c, {
          action: 'fresh',
          needs: ['unarchive'],
          stopped: 'failed',
          fresh_refusal: 'match_waiting',
        }),
    ],
  ]
  for (const [name, facts, expected] of GROUP_REGRESSIONS) {
    expected(await groupCase(facts, `group regression: ${name}`))
  }

  for (let index = 0; index < GROUP_CASES; index += 1) {
    // Halfway, a lot leaves through the cancellation route; three quarters in, Match requeues one.
    const members = await researchMembers(fixture, batchId)
    if (index === Math.floor(GROUP_CASES / 2) || index === Math.floor((3 * GROUP_CASES) / 4)) {
      const leaving = members.find(
        (member, position) => position > 0 && member.attempt_id === attemptId,
      )
      if (leaving && index === Math.floor(GROUP_CASES / 2)) {
        const revision = await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [leaving.job_id],
        )
        const cancelled = await fixture.http(
          `/batches/${batchId}/processing/${leaving.job_id}/cancellation`,
          { expected_revision: revision.rows[0].revision, attempt_id: attemptId },
        )
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
      } else if (leaving) {
        // Match's regroup requeues a lot (`queueLotWork`), written as `lot-groups.test.ts` does.
        await transaction(fixture.writer.pool, async (client) => {
          await supersedeJobAttempts(client, leaving.job_id)
          await client.query(
            `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed',
               unclaimed_since=now(), revision=revision+1 WHERE id=$1`,
            [leaving.job_id],
          )
        })
      }
    }
    const facts: GroupCase = {
      state: random.pick([
        'waiting_input',
        'finished',
        'interrupted',
        'interrupted',
        'failed',
      ] as const),
      held: members.filter(() => random.chance(0.4)).map((member) => member.lot_id),
      viewer: random.pick(members).job_id,
      paused: random.chance(0.3),
      archived: random.chance(0.25),
    }
    const label = `seed ${SEED + 1} group case ${index} ${JSON.stringify(facts)}`
    await groupCase(facts, label)
  }
  process.stdout.write(`group continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
})
