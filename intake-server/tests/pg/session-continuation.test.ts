import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  READ_LEVEL_HEADER,
  type AgentSessionListDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionContinuationDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { processingFixture } from '../support/processing.ts'
import { clientLevel } from '../support/client-level.ts'
import { levelZeroIssues } from '../support/read-level-zero.ts'
import { legacySessionQuestion, lotSession, nextSessionAttempt } from '../support/sessions.ts'
import { formedBatch, settleClear, type Fixture } from '../support/lot-pipeline.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import {
  runSessionTurn,
  syntheticSessionDriver,
  type SessionDriver,
  type SessionRunnerDeps,
} from '#/agents/session/session-runner.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { supersedeJobAttempts } from '#/processing/supersede.ts'
import { transaction } from '#/db/database.ts'

/**
 * The continuation every session read returns, checked against what the runner's gates do. Each
 * case is a combination of facts from a fixed seed, settled through the runner and the routes;
 * then, without looking at the continuation, the test sees whether the inbox takes a send, whether
 * the wake sweep enqueues the session, whether a claim starts a turn, and, on a second copy of the
 * case, whether the replacement route takes Start fresh. Only then is the continuation compared
 * with what was seen. Set `CONTINUATION_SEED`, `CONTINUATION_CASES` and `CONTINUATION_GROUP_CASES`
 * to search further. A failure prints the seed and the case.
 */
const SEED = Number(process.env.CONTINUATION_SEED ?? 490)
const CASES = Number(process.env.CONTINUATION_CASES ?? 30)
const GROUP_CASES = Number(process.env.CONTINUATION_GROUP_CASES ?? 6)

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

/** How a case's turn ends, each the way the runner settles it (`runSessionTurn`). */
type Outcome =
  | 'finished'
  | 'waiting_input'
  | 'interrupted'
  | 'failed'
  | 'resume_unavailable'
  | 'waiting_for_login'
  | 'queued'

const OUTCOMES: Outcome[] = [
  'finished',
  'waiting_input',
  'interrupted',
  'failed',
  'resume_unavailable',
  'waiting_for_login',
  'queued',
]

/** Settled states the cancellation route takes (`cancellableStates`). */
const CANCELLABLE = new Set([
  'waiting_input',
  'interrupted',
  'resume_unavailable',
  'waiting_for_login',
])
/** States Start fresh replaces (`REPLACEABLE_STATES`), so the route moves the job on. */
const REPLACEABLE = new Set([
  'cancelled',
  'failed',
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

async function captureRevision(fixture: Fixture, batchId: string) {
  return ((await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto).revision
}

async function setArchived(fixture: Fixture, batchId: string, archived: boolean) {
  const edited = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: await captureRevision(fixture, batchId),
    change: { kind: 'batch', archived },
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.value))
}

async function sessionState(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{ session_state: string }>(
    'SELECT session_state FROM agent_session WHERE attempt_id=$1',
    [attemptId],
  )
  return rows.rows[0].session_state
}

async function jobRevision(fixture: Fixture, jobId: string) {
  const rows = await fixture.db.pool.query<{ revision: string }>(
    'SELECT revision::text FROM processing_job WHERE id=$1',
    [jobId],
  )
  return rows.rows[0].revision
}

/** A chat send naming the session, as every page sends one; the refusal code, or `accepted`. */
async function send(fixture: Fixture, batchId: string, jobId: string, attemptId: string) {
  try {
    await submitSessionInbox(fixture.db.pool, {
      binding: fixture.config,
      batchId,
      lineageId: jobId,
      actorId: fixture.config.actorId,
      idempotencyKey: `chat:${randomUUID()}`,
      kind: 'chat',
      payload: { text: 'Check the marking again' },
      attemptId,
    })
    return 'accepted'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

/** A runner whose turns end as the current driver says; the profile is the fixture's synthetic one. */
async function scriptedRunner(
  base: Pick<SessionRunnerDeps, 'pool' | 'config' | 'toolUrl'> & {
    host?: SessionRunnerDeps['host']
  },
) {
  const root = await mkdtemp(join(tmpdir(), 'continuation-'))
  let driver: SessionDriver = async () => undefined
  const deps: SessionRunnerDeps = {
    host: { codexExecutable: 'unused', claudeExecutable: 'unused', stateRoot: root, env: {} },
    ...base,
    drivers: { 'synthetic-session/1': (turn, context) => driver(turn, context) },
  }
  return {
    deps,
    /** Runs the attempt's next claim with `next` as its driver: the runner's outcome or error. */
    async claim(attemptId: string, next: SessionDriver) {
      driver = next
      try {
        return String(await runSessionTurn(deps, attemptId, new AbortController().signal))
      } catch (error) {
        return (error as { code?: string; message?: string }).code ?? (error as Error).message
      } finally {
        driver = async () => undefined
      }
    },
    dispose: () => rm(root, { recursive: true, force: true }),
  }
}

type Runner = Awaited<ReturnType<typeof scriptedRunner>>

/** What happened to a session when the operator acted, seen without its continuation. */
interface Seen {
  /** The inbox's answer to a send naming the session, by the job it was sent from. */
  sent: Record<string, string>
  /** The wake sweep enqueued the session after the sends. */
  woke: boolean
  /** The claim's outcome: a state, `waiting`, `paused`, `archived`, or the error it threw. */
  claim: string
  /** The claim started a turn: the driver ran. */
  turn: boolean
  /** The job whose send the turn followed, or null when none started one. */
  turnAt: string | null
}

/**
 * Sends from each job in order, then the wake sweep, then a claim, as the worker does. A turn the
 * claim starts ends at once; `sendersAfterTurn` only sends, since a turn changes what follows.
 */
async function act(
  fixture: Fixture,
  runner: Runner,
  batchId: string,
  attemptId: string,
  senders: readonly string[],
): Promise<Seen> {
  const sent: Record<string, string> = {}
  let woke = false
  let claim = 'none'
  let turn = false
  let turnAt: string | null = null
  for (const sender of senders) {
    sent[sender] = await send(fixture, batchId, sender, attemptId)
    if (turn) {
      continue
    }
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    woke = enqueued.includes(attemptId)
    claim = await runner.claim(attemptId, async () => {
      turn = true
    })
    if (turn) {
      // Which send woke it; later senders only show what the inbox takes.
      turnAt = sender
    }
  }
  return { sent, woke, claim, turn, turnAt }
}

/** Clears every batch step the operator can take, in their order: Resume, then unarchive. */
async function clearBatchSteps(fixture: Fixture, batchId: string) {
  await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
  if (
    (await fixture.db.pool.query('SELECT 1 FROM capture_batch WHERE id=$1 AND archived', [batchId]))
      .rowCount
  ) {
    await setArchived(fixture, batchId, false)
  }
}

/** The replacement route's answer for the job's session: `accepted`, or its refusal code. */
async function replace(fixture: Fixture, batchId: string, jobId: string, attemptId: string) {
  const response = await fixture.http(`/batches/${batchId}/processing/${jobId}/replacement`, {
    expected_capture_revision: await captureRevision(fixture, batchId),
    expected_revision: await jobRevision(fixture, jobId),
    attempt_id: attemptId,
  })
  return response.status === 202 ? 'accepted' : (response.value as { code: string }).code
}

/** Every read's continuation for one job's view of one attempt, which must all agree. */
async function readContinuation(
  fixture: Fixture,
  batchId: string,
  jobId: string,
  attemptId: string,
  label: string,
) {
  const history = (
    await fixture.http(`/batches/${batchId}/processing/${jobId}/history?attempt_id=${attemptId}`)
  ).value as SessionHistoryDto
  const shown = history.session.attempts.find((attempt) => attempt.id === attemptId)
  assert.ok(shown?.continuation, `${label}: the history gives the continuation`)
  const continuation = shown.continuation
  const lot = shown.lots?.find((member) => member.job_id === jobId)
  if (lot) {
    assert.deepEqual(lot.continuation, continuation, `${label}: the history's lot agrees`)
  }
  const list = (await fixture.http(`/agent-sessions?batch_id=${batchId}`))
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
  const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
    .value as ProcessingSnapshotDto
  const job = snapshot.jobs.find((item) => item.id === jobId)
  if (job?.attempt_id === attemptId) {
    assert.deepEqual(job.continuation, continuation, `${label}: the Processing read agrees`)
  }
  return continuation
}

/**
 * Compares a continuation with what the gates did:
 * - `before`: the case as arranged; `after`: once the batch's steps were cleared, unless a turn
 *   already ran before;
 * - `replacement`: the route's answer on a copy of the case as arranged, then once unarchived.
 */
function assertAgrees(
  continuation: SessionContinuationDto,
  seen: {
    viewer: string
    before: Seen
    after: Seen | null
    replacement: { before: string; after: string }
  },
  label: string,
) {
  const { action, needs, lot } = continuation
  const waits = continuation.waits_for ?? []
  const { viewer, before, replacement } = seen
  const after = seen.after ?? before
  const route = lot?.via?.job_id ?? viewer
  const say = (what: string) => `${label}: ${what} (${JSON.stringify({ before, after })})`
  switch (action) {
    case 'message':
      assert.equal(
        after.sent[viewer],
        lot ? 'session_not_reading' : 'accepted',
        say("the lot's own send"),
      )
      assert.equal(after.sent[route], 'accepted', say('the send it names'))
      assert.equal(
        before.sent[route],
        needs.includes('unarchive') ? 'batch_archived' : 'accepted',
        say('the send before the steps'),
      )
      // The send it names starts a turn once nothing stands in front of it, and not before.
      assert.equal(
        before.turnAt === route,
        needs.length === 0 && waits.length === 0,
        say('a turn from its send before the steps'),
      )
      assert.equal(after.turnAt === route, waits.length === 0, say('a turn from its send'))
      // No send ahead of it (a refused viewer's) starts one.
      if (route !== viewer) {
        assert.notEqual(after.turnAt, viewer, say("a turn from the lot's own send"))
      }
      return
    case 'queued':
      if (lot) {
        assert.equal(after.sent[viewer], 'session_not_reading', say("the lot's own send"))
      }
      // The first sweep and claim, after the first send, start the queued turn.
      assert.equal(
        before.turnAt === viewer,
        needs.length === 0 && waits.length === 0,
        say('the queued turn before the steps'),
      )
      assert.equal(after.turnAt === viewer, waits.length === 0, say('the queued turn'))
      return
    case 'fresh':
      assert.equal(before.turn || after.turn, false, say('a turn'))
      assert.equal(
        replacement.before,
        needs.includes('unarchive') ? 'batch_archived' : (continuation.fresh_refusal ?? 'accepted'),
        say('Start fresh before the steps'),
      )
      assert.equal(
        replacement.after,
        continuation.fresh_refusal ?? 'accepted',
        say('Start fresh once unarchived'),
      )
      return
    case 'replaced':
    case 'history':
      assert.equal(after.sent[viewer], 'session_not_reading', say('a send naming it'))
      assert.equal(before.turn || after.turn, false, say('a turn'))
      assert.notEqual(replacement.after, 'accepted', say('Start fresh of it'))
      return
    case 'none':
      assert.equal(before.turn || after.turn, false, say('a turn'))
      if (lot) {
        assert.equal(after.sent[viewer], 'session_not_reading', say("the lot's own send"))
      }
      return
    case 'running':
      assert.fail(say('no case ends with a turn running'))
  }
}

// One-lot sessions.

type SingleCase = {
  outcome: Outcome
  job: 'current' | 'moved_on' | 'unclaimed'
  cancel: boolean
  paused: boolean
  archived: boolean
}

function singleCase(random: ReturnType<typeof generator>): SingleCase {
  const outcome = random.pick(OUTCOMES)
  const job = random.pick(['current', 'current', 'current', 'moved_on', 'unclaimed'] as const)
  return {
    outcome,
    job,
    cancel: job === 'current' && CANCELLABLE.has(outcome) && random.chance(0.4),
    paused: random.chance(0.5),
    archived: random.chance(0.4),
  }
}

/** The driver a turn ends in each outcome with, as a provider or the tools would end it. */
function endingIn(
  fixture: Fixture,
  outcome: Outcome,
  batchId: string,
  session: { job: string; attempt: string; input: string; command: string },
  lotId: string,
): SessionDriver {
  switch (outcome) {
    case 'finished':
      return async () => undefined
    case 'waiting_input':
      // An open question when the turn settles leaves it waiting for the operator.
      return async () => {
        await legacySessionQuestion(fixture, session, {
          kind: 'quantity',
          subject_id: lotId,
          prompt: 'How many are in the packet?',
          reason: 'The label only says approximately 20.',
          fields: ['quantity'],
          assumption: 'Using 20 until counted.',
        })
      }
    case 'interrupted':
      return async () => {
        throw new NativeSessionError('agent_process_failed')
      }
    case 'failed':
      return async () => {
        throw new NativeSessionError('agent_input_invalid')
      }
    case 'resume_unavailable':
      return async () => {
        throw new SessionResumeUnavailable()
      }
    case 'waiting_for_login':
      return async () => {
        throw new NativeSessionError('agent_login_required')
      }
    case 'queued':
      // An item that arrives during the turn is still pending when it settles, so it requeues.
      return async () => {
        await submitSessionInbox(fixture.db.pool, {
          binding: fixture.config,
          batchId,
          lineageId: session.job,
          actorId: fixture.config.actorId,
          idempotencyKey: `chat:${randomUUID()}`,
          kind: 'chat',
          payload: { text: 'One more thing' },
        })
      }
  }
}

/** Builds one case through the runner and the routes. */
async function arrange(fixture: Fixture, runner: Runner, facts: SingleCase) {
  const capture = await fixture.seedCapture()
  const batchId = capture.batch.id
  const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
  const settled = await runner.claim(
    session.attempt,
    endingIn(fixture, facts.outcome, batchId, session, capture.packetA.id),
  )
  assert.equal(settled, facts.outcome, `the turn settles ${facts.outcome}`)
  if (facts.job === 'moved_on') {
    if (REPLACEABLE.has(facts.outcome)) {
      assert.equal(await replace(fixture, batchId, session.job, session.attempt), 'accepted')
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
    const cancelled = await fixture.http(
      `/batches/${batchId}/processing/${session.job}/cancellation`,
      { expected_revision: await jobRevision(fixture, session.job), attempt_id: session.attempt },
    )
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
  }
  if (facts.paused) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }
  if (facts.archived) {
    await setArchived(fixture, batchId, true)
  }
  return { batchId, job: session.job, attempt: session.attempt }
}

/** Leaves a case's batch where no later case's sweep touches it. */
async function retire(fixture: Fixture, batchId: string) {
  await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
}

async function checkSingleCase(fixture: Fixture, runner: Runner, facts: SingleCase, label: string) {
  // The replacement route on a copy of its own, so its answer doesn't change what is acted on.
  const copy = await arrange(fixture, runner, facts)
  const continuation = await readContinuation(fixture, copy.batchId, copy.job, copy.attempt, label)
  const replacedBefore = await replace(fixture, copy.batchId, copy.job, copy.attempt)
  let replacedAfter = replacedBefore
  if (replacedBefore !== 'accepted') {
    await clearBatchSteps(fixture, copy.batchId)
    replacedAfter = await replace(fixture, copy.batchId, copy.job, copy.attempt)
  }
  await retire(fixture, copy.batchId)

  const { batchId, job, attempt } = await arrange(fixture, runner, facts)
  try {
    assert.deepEqual(
      await readContinuation(fixture, batchId, job, attempt, label),
      continuation,
      `${label}: both copies read alike`,
    )
    const before = await act(fixture, runner, batchId, attempt, [job])
    let after: Seen | null = null
    if (!before.turn) {
      await clearBatchSteps(fixture, batchId)
      after = await act(fixture, runner, batchId, attempt, [job])
    }
    assertAgrees(
      continuation,
      {
        viewer: job,
        before,
        after,
        replacement: { before: replacedBefore, after: replacedAfter },
      },
      label,
    )
    return continuation
  } finally {
    await retire(fixture, batchId)
  }
}

const key = (continuation: SessionContinuationDto) =>
  [
    continuation.action,
    ...continuation.needs,
    ...(continuation.waits_for ?? []).map((wait) => `waits:${wait}`),
    ...(continuation.fresh_refusal ? [`refused:${continuation.fresh_refusal}`] : []),
    ...(continuation.lot
      ? [`${continuation.lot.standing}${continuation.lot.via ? '-via' : ''}`]
      : []),
  ].join('+')

test(`the continuation of a one-lot session matches its gates (seed ${SEED}, ${CASES} cases)`, async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  const runner = await scriptedRunner({
    pool: fixture.runner.pool,
    config: fixture.config,
    toolUrl: 'http://127.0.0.1:1/unused',
  })
  const random = generator(SEED)
  const seen = new Map<string, number>()
  try {
    for (let index = 0; index < CASES; index += 1) {
      const facts = singleCase(random)
      const label = `seed ${SEED} case ${index} ${JSON.stringify(facts)}`
      try {
        const continuation = await checkSingleCase(fixture, runner, facts, label)
        seen.set(key(continuation), (seen.get(key(continuation)) ?? 0) + 1)
      } catch (error) {
        process.stderr.write(`continuation case failed: ${label}\n`)
        throw error
      }
    }
    process.stdout.write(`continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
  } finally {
    await runner.dispose()
    await fixture.dispose()
  }
})

/**
 * Hand-written regressions for each one-lot case review rounds 1 to 3 found, so a change to the
 * generator can't lose one.
 */
const REGRESSIONS: [string, SingleCase, SessionContinuationDto][] = [
  [
    'an interruption a message resumes',
    { outcome: 'interrupted', job: 'current', cancel: false, paused: false, archived: false },
    { action: 'message', needs: [] },
  ],
  [
    'an interruption in a paused batch waits for its agents',
    { outcome: 'interrupted', job: 'current', cancel: false, paused: true, archived: false },
    { action: 'message', needs: ['resume_agents'] },
  ],
  [
    'an archived and paused interruption needs both Resume and unarchive',
    { outcome: 'interrupted', job: 'current', cancel: false, paused: true, archived: true },
    { action: 'message', needs: ['resume_agents', 'unarchive'] },
  ],
  [
    'an archived VM crash settled failed needs unarchive before Start fresh',
    { outcome: 'failed', job: 'current', cancel: false, paused: false, archived: true },
    { action: 'fresh', needs: ['unarchive'], stopped: 'failed' },
  ],
  [
    'a session cancelled before the sweep reads as cancelled',
    { outcome: 'interrupted', job: 'current', cancel: true, paused: false, archived: false },
    { action: 'fresh', needs: [], stopped: 'cancelled' },
  ],
  [
    // Found by seed 4900. The replacement route refuses the archive first, then the session the
    // sweep hasn't settled yet.
    'an idle session cancelled in an archived batch is refused for the archive, then the sweep',
    { outcome: 'waiting_input', job: 'current', cancel: true, paused: false, archived: true },
    {
      action: 'fresh',
      needs: ['unarchive'],
      stopped: 'cancelled',
      fresh_refusal: 'session_not_replaceable',
    },
  ],
  [
    'a session Start fresh replaced is history',
    { outcome: 'interrupted', job: 'moved_on', cancel: false, paused: false, archived: false },
    { action: 'replaced', needs: [] },
  ],
  [
    'a session whose lot went back to the queue is history',
    { outcome: 'interrupted', job: 'unclaimed', cancel: false, paused: false, archived: false },
    { action: 'history', needs: [] },
  ],
  [
    "a session that can't be resumed needs a fresh one",
    {
      outcome: 'resume_unavailable',
      job: 'current',
      cancel: false,
      paused: false,
      archived: false,
    },
    { action: 'fresh', needs: [], stopped: 'resume_unavailable' },
  ],
  [
    'a queued session in a paused batch waits for its agents',
    { outcome: 'queued', job: 'current', cancel: false, paused: true, archived: false },
    { action: 'queued', needs: ['resume_agents'] },
  ],
  [
    'a signed-out session needs sign-in and a fresh session',
    { outcome: 'waiting_for_login', job: 'current', cancel: false, paused: false, archived: false },
    { action: 'fresh', needs: ['sign_in'], stopped: 'waiting_for_login' },
  ],
]

for (const [name, facts, expected] of REGRESSIONS) {
  test(`regression: ${name}`, async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
    const runner = await scriptedRunner({
      pool: fixture.runner.pool,
      config: fixture.config,
      toolUrl: 'http://127.0.0.1:1/unused',
    })
    try {
      assert.deepEqual(await checkSingleCase(fixture, runner, facts, name), expected)
    } finally {
      await runner.dispose()
      await fixture.dispose()
    }
  })
}

test('a running turn reads as running, and a send waits for it', async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  const runner = await scriptedRunner({
    pool: fixture.runner.pool,
    config: fixture.config,
    toolUrl: 'http://127.0.0.1:1/unused',
  })
  try {
    const capture = await fixture.seedCapture()
    const batchId = capture.batch.id
    const session = await lotSession(fixture, capture, capture.packetA, { state: 'queued' })
    let during: SessionContinuationDto | undefined
    let sent = ''
    let woke = true
    const settled = await runner.claim(session.attempt, async () => {
      during = await readContinuation(fixture, batchId, session.job, session.attempt, 'running')
      sent = await send(fixture, batchId, session.job, session.attempt)
      const { enqueued, scheduler } = recordingScheduler()
      await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
      woke = enqueued.includes(session.attempt)
    })
    assert.deepEqual(during, { action: 'running', needs: [] })
    assert.equal(sent, 'accepted')
    assert.equal(woke, false)
    // The send arrived during the turn, so the turn settles queued to read it.
    assert.equal(settled, 'queued')
  } finally {
    await runner.dispose()
    await fixture.dispose()
  }
})

test('a build from before read levels gets every read without continuations, as it validates them', async () => {
  const fixture = await processingFixture({ profileId: 'synthetic-session/1' })
  const runner = await scriptedRunner({
    pool: fixture.runner.pool,
    config: fixture.config,
    toolUrl: 'http://127.0.0.1:1/unused',
  })
  try {
    const { batchId, job, attempt } = await arrange(fixture, runner, {
      outcome: 'interrupted',
      job: 'current',
      cancel: false,
      paused: false,
      archived: false,
    })
    const levelZero = { ...clientLevel, [READ_LEVEL_HEADER]: undefined }
    const reads = [
      ['AgentSessionList', `/agent-sessions?batch_id=${batchId}`],
      ['ProcessingSnapshot', `/batches/${batchId}/processing`],
      ['SessionHistory', `/batches/${batchId}/processing/${job}/history?attempt_id=${attempt}`],
    ] as const
    for (const [name, path] of reads) {
      const current = (await fixture.http(path)).value
      const old = await fixture.http(path, undefined, undefined, levelZero)
      assert.equal(old.status, 200, name)
      assert.ok(JSON.stringify(current).includes('"continuation"'), `${name} names it for today`)
      assert.ok(!JSON.stringify(old.value).includes('"continuation"'), `${name} leaves it out`)
      assert.deepEqual(levelZeroIssues(name, old.value), [], `${name}: an old build takes it`)
      // Without the field, the old build would refuse today's response.
      assert.notDeepEqual(levelZeroIssues(name, current), [], `${name}: today's needs the level`)
      // Otherwise the response is the same.
      assert.deepEqual(
        old.value,
        JSON.parse(
          JSON.stringify(current, (field, value) => (field === 'continuation' ? undefined : value)),
        ),
        `${name}: nothing else differs`,
      )
    }
  } finally {
    await runner.dispose()
    await fixture.dispose()
  }
})

// Lot groups.

type GroupBatch = Awaited<ReturnType<typeof formedBatch>>

/** The research lots of a group batch and the attempt holding them, in job order. */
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

/** How a group's turn ends: the synthetic agent's own turn (finished or asking), or a crash. */
type GroupOutcome = 'idle' | 'interrupted' | 'failed' | 'queued'

type GroupCase = {
  outcome: GroupOutcome
  /** Lots, by position, whose observations a Capture edit changes after the turn. */
  edited: readonly number[]
  /** Lots, by position, Match holds after the turn (`/match/checks`). */
  held: readonly number[]
  /** A lot that left through the cancellation route, by position; never the anchor. */
  left: number | null
  viewer: number
  paused: boolean
  archived: boolean
}

function groupCase(random: ReturnType<typeof generator>): GroupCase {
  const outcome = random.pick(['idle', 'idle', 'interrupted', 'failed', 'queued'] as const)
  return {
    outcome,
    edited: [0, 1, 2].filter(() => random.chance(0.25)),
    held: [0, 1, 2].filter(() => random.chance(0.35)),
    left: random.chance(0.25) ? random.pick([1, 2]) : null,
    viewer: random.pick([0, 1, 2]),
    paused: random.chance(0.3),
    archived: random.chance(0.25),
  }
}

/** Changes a lot's evidence count through a Capture edit, which breaks the identity it was pinned to. */
async function editLotEvidence(fixture: Fixture, batchId: string, lotId: string) {
  const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  const lot = snapshot.lots.find((item) => item.id === lotId)!
  const observation = snapshot.evidence_observations!.find(
    (item) => item.id === lot.evidence_observation_ids![0],
  )!
  const edited = await fixture.http(`/batches/${batchId}/edits`, {
    expected_revision: snapshot.revision,
    change: {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      visible_count: (observation.visible_count ?? 0) + 10,
    },
  })
  assert.equal(edited.status, 200, JSON.stringify(edited.value))
}

/** The driver a group's turn ends with each outcome. */
/** How the group's turn ends; a queued one is submitted from `sender`, pinned so copies agree. */
function groupEnding(
  fixture: Fixture,
  outcome: GroupOutcome,
  batchId: string,
  sender: string,
): SessionDriver {
  switch (outcome) {
    case 'idle':
      return syntheticSessionDriver
    case 'interrupted':
      return async () => {
        throw new NativeSessionError('agent_process_failed')
      }
    case 'failed':
      return async () => {
        throw new NativeSessionError('agent_input_invalid')
      }
    case 'queued':
      return async (turn, context) => {
        await syntheticSessionDriver(turn, context)
        await submitSessionInbox(fixture.db.pool, {
          binding: fixture.config,
          batchId,
          lineageId: sender,
          actorId: fixture.config.actorId,
          idempotencyKey: `chat:${randomUUID()}`,
          kind: 'chat',
          payload: { text: 'One more thing' },
        })
      }
  }
}

/** A three-lot research group, its turn settled through the runner, then the case's facts. */
async function arrangeGroup(t: Parameters<typeof formedBatch>[0], facts: GroupCase) {
  const batch: GroupBatch = await formedBatch(t, {
    stageInputs: true,
    note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
    lotsPerSession: { research: 3, images: 3 },
  })
  const { fixture, batchId } = batch
  const members = await researchMembers(fixture, batchId)
  const attemptId = members[0].attempt_id!
  assert.ok(
    members.every((member) => member.attempt_id === attemptId),
    'one group holds the lots',
  )
  const runner = await scriptedRunner(batch.deps)
  t.after(() => runner.dispose())
  const settled = await runner.claim(
    attemptId,
    groupEnding(fixture, facts.outcome, batchId, members[0].job_id),
  )
  const expected = {
    idle: ['finished', 'waiting_input'],
    interrupted: ['interrupted'],
    failed: ['failed'],
    queued: ['queued'],
  }[facts.outcome]
  assert.ok(expected.includes(settled), `the group's turn settled ${settled}`)
  for (const position of facts.edited) {
    await editLotEvidence(fixture, batchId, members[position].lot_id)
  }
  if (facts.left !== null) {
    const leaving = members[facts.left]
    const cancelled = await fixture.http(
      `/batches/${batchId}/processing/${leaving.job_id}/cancellation`,
      { expected_revision: await jobRevision(fixture, leaving.job_id), attempt_id: attemptId },
    )
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.value))
  }
  // A lot that left is no longer Match's to check.
  const held = facts.held.filter((position) => position !== facts.left)
  if (held.length) {
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: held.map((position) => members[position].lot_id),
    })
    // Match refuses a failed group's lot whose evidence changed after it ran: no hold is reachable.
    const refused =
      checked.status === 409 &&
      (checked.value as { code?: string }).code === 'match_not_searchable' &&
      facts.outcome === 'failed' &&
      held.some((position) => facts.edited.includes(position))
    assert.ok(checked.status === 202 || refused, JSON.stringify(checked.value))
  }
  if (facts.paused) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }
  if (facts.archived) {
    await setArchived(fixture, batchId, true)
  }
  return { batch, runner, members, attemptId }
}

/**
 * One group case: the replacement route on its own copy, then, on another, sends from the viewing
 * lot, the lot the continuation names and every other lot, with the sweep and a claim after each.
 */
async function checkGroupCase(
  t: Parameters<typeof formedBatch>[0],
  facts: GroupCase,
  label: string,
) {
  try {
    const copy = await arrangeGroup(t, facts)
    const copyViewer = copy.members[facts.viewer].job_id
    const { fixture: copyFixture, batchId: copyBatch } = copy.batch
    const continuation = await readContinuation(
      copyFixture,
      copyBatch,
      copyViewer,
      copy.attemptId,
      label,
    )
    const replacedBefore = await replace(copyFixture, copyBatch, copyViewer, copy.attemptId)
    let replacedAfter = replacedBefore
    if (replacedBefore !== 'accepted') {
      await clearBatchSteps(copyFixture, copyBatch)
      replacedAfter = await replace(copyFixture, copyBatch, copyViewer, copy.attemptId)
    }

    const { batch, runner, members, attemptId } = await arrangeGroup(t, facts)
    const { fixture, batchId } = batch
    const viewer = members[facts.viewer].job_id
    // Lot IDs differ between the copies, and which peer the server names among equals may too.
    const positions = (read: SessionContinuationDto) =>
      read.lot ? { ...read, lot: { ...read.lot, via: read.lot.via !== null } } : read
    const current = await readContinuation(fixture, batchId, viewer, attemptId, label)
    assert.deepEqual(
      positions(current),
      positions(continuation),
      `${label}: both copies read alike`,
    )
    const shown = current
    // The viewer first, then the lot the continuation names, then the rest, in job order.
    const via = shown.lot?.via?.job_id
    const senders = [
      viewer,
      ...(via && via !== viewer ? [via] : []),
      ...members.map((member) => member.job_id).filter((job) => job !== viewer && job !== via),
    ]
    const before = await act(fixture, runner, batchId, attemptId, senders)
    let after: Seen | null = null
    if (!before.turn) {
      await clearBatchSteps(fixture, batchId)
      after = await act(fixture, runner, batchId, attemptId, senders)
    }
    assertAgrees(
      shown,
      { viewer, before, after, replacement: { before: replacedBefore, after: replacedAfter } },
      label,
    )
    return shown
  } catch (error) {
    process.stderr.write(`group continuation case failed: ${label}\n`)
    throw error
  }
}

test(`the continuation of each lot of a group session matches its gates (seed ${SEED + 1}, ${GROUP_CASES} cases)`, async (t) => {
  const random = generator(SEED + 1)
  const seen = new Map<string, number>()
  for (let index = 0; index < GROUP_CASES; index += 1) {
    const facts = groupCase(random)
    const label = `seed ${SEED + 1} group case ${index} ${JSON.stringify(facts)}`
    await t.test(label, async (st) => {
      const continuation = await checkGroupCase(st, facts, label)
      seen.set(key(continuation), (seen.get(key(continuation)) ?? 0) + 1)
    })
  }
  process.stdout.write(`group continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`)
})

const LIVE = { paused: false, archived: false, edited: [], left: null } as const

/** Hand-written group regressions for each case review rounds 2 and 3 found. */
const GROUP_REGRESSIONS: [string, GroupCase, (c: SessionContinuationDto) => void][] = [
  [
    'a lot Match holds messages the session through a lot still in it',
    { ...LIVE, outcome: 'interrupted', held: [0], viewer: 0 },
    (c) => {
      assert.equal(c.action, 'message')
      assert.equal(c.lot?.standing, 'held')
      assert.ok(c.lot?.via)
    },
  ],
  [
    'with every lot held, no lot can message the session until Match clears one',
    { ...LIVE, outcome: 'interrupted', held: [0, 1, 2], viewer: 1 },
    (c) =>
      assert.deepEqual(c, {
        action: 'none',
        needs: [],
        lot: { standing: 'held', via: null },
        waits_for: ['match'],
      }),
  ],
  [
    'with every lot held in a paused batch, Resume still stands before Match',
    { ...LIVE, outcome: 'idle', held: [0, 1, 2], viewer: 2, paused: true },
    (c) =>
      assert.deepEqual(c, {
        action: 'none',
        needs: ['resume_agents'],
        lot: { standing: 'held', via: null },
        waits_for: ['match'],
      }),
  ],
  [
    // Round 3: settled through the runner, not by writing the session row `failed`.
    'a group the runner settles failed is replaced by a fresh session through its anchor lot',
    { ...LIVE, outcome: 'failed', held: [], viewer: 0 },
    (c) => assert.deepEqual(c, { action: 'fresh', needs: [], stopped: 'failed' }),
  ],
  [
    "a failed group's lot that Match holds, in an archived batch, reads as history",
    { ...LIVE, outcome: 'failed', held: [0], viewer: 0, paused: true, archived: true },
    (c) => assert.deepEqual(c, { action: 'history', needs: [] }),
  ],
  [
    // The inbox still takes the lot's send, but delivery leaves the lot out until a new identity.
    'a Capture edit that breaks a lot’s sealed identity queues its message without a turn',
    { ...LIVE, outcome: 'interrupted', held: [], edited: [0], viewer: 0 },
    (c) => assert.deepEqual(c, { action: 'message', needs: [], waits_for: ['identity'] }),
  ],
  [
    'a queued group whose every lot Match holds waits for Match, not for a slot',
    { ...LIVE, outcome: 'queued', held: [0, 1, 2], viewer: 0 },
    (c) =>
      assert.deepEqual(c, {
        action: 'queued',
        needs: [],
        waits_for: ['match'],
        lot: { standing: 'held', via: null },
      }),
  ],
  [
    // Found by the large run: the pending item is the held lot's, so the claim puts the session back.
    'a queued group whose pending lots can no longer run reads as idle, so a message wakes it',
    { ...LIVE, outcome: 'queued', edited: [1], held: [0], viewer: 1, archived: true },
    (c) => {
      assert.equal(c.action, 'message')
      assert.deepEqual(c.needs, ['unarchive'])
    },
  ],
]

for (const [name, facts, expected] of GROUP_REGRESSIONS) {
  test(`group regression: ${name}`, async (t) => {
    expected(await checkGroupCase(t, facts, `group regression: ${name}`))
  })
}

test('an answer to a held lot in a paused batch stays unread when Match clears, and Resume delivers it', async (t) => {
  const { batch, runner, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'idle',
    held: [],
    viewer: 1,
  })
  const { fixture, batchId } = batch
  // The synthetic group turn asks about its second lot.
  const lot = members[1]
  const processing = async () =>
    (
      (await fixture.http(`/batches/${batchId}/processing`)).value as ProcessingSnapshotDto
    ).jobs.find((job) => job.id === lot.job_id)!
  const asked = (await processing()).questions.find((question) => question.state === 'open')
  assert.ok(asked, 'the turn asked about the lot')
  await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
    schema_version: 'bench-intake-answer/2',
    expected_question_revision: asked.revision,
    expected_capture_revision: await captureRevision(fixture, batchId),
    attempt_id: asked.attempt_id,
    input_sha256: asked.input_sha256,
    steps: [
      { step_id: 'left', value: { kind: 'number', value: '12', basis: 'counted' } },
      { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
    ],
  })
  assert.equal(answered.status, 200, JSON.stringify(answered.value))
  const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.lot_id] })
  assert.equal(checked.status, 202, JSON.stringify(checked.value))
  const unread = async () => {
    const rows = await fixture.db.pool.query<{ unread: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM agent_session_inbox x
         WHERE x.session_lineage_id=$1 AND x.kind='answer'
           AND x.seq > COALESCE((SELECT acked_seq FROM agent_session_cursor
                                  WHERE session_lineage_id=$1), 0)) AS unread`,
      [lot.job_id],
    )
    return rows.rows[0].unread
  }
  const read = () => readContinuation(fixture, batchId, lot.job_id, attemptId, 'answered lot')
  const held = await read()
  assert.equal(held.lot?.standing, 'held')
  assert.deepEqual(held.needs, ['resume_agents'])
  assert.equal(await unread(), true)

  // Match clears the lot, but the batch is still paused: nothing reads the answer.
  await settleClear(fixture)
  const cleared = await read()
  assert.deepEqual(cleared.needs, ['resume_agents'])
  assert.equal(cleared.lot, undefined)
  assert.equal(cleared.waits_for, undefined)
  const { enqueued, scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  assert.equal(enqueued.includes(attemptId), false)
  let ran = false
  // A paused claim leaves the session queued without a turn.
  assert.equal(
    await runner.claim(attemptId, async () => {
      ran = true
    }),
    'queued',
  )
  assert.equal(ran, false)
  assert.equal(await unread(), true)

  // Resume: the sweep wakes the group, and its turn reads the answer.
  await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
  const resumed = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, resumed.scheduler)
  assert.equal(resumed.enqueued.includes(attemptId), true)
  assert.equal(await sessionState(fixture, attemptId), 'queued')
  await runner.claim(attemptId, syntheticSessionDriver)
  assert.equal(await unread(), false)
})
