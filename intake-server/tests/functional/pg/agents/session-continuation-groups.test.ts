import { test } from 'node:test'
import type { Pool, PoolClient } from 'pg'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  continuationAdvice,
  CRASHED_TURN_LIMIT,
  READ_LEVEL,
  READ_LEVEL_HEADER,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type AgentSessionListDto,
  type ProcessingSnapshotDto,
  type SessionContinuationDto,
  type SessionContinuationWait,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { formedBatch, settleClear, type Fixture } from '../../../support/lot-pipeline.ts'
import { clientLevel } from '../../../support/client-level.ts'
import { PLAN_READ } from '../../../support/landing.ts'
import { beforeCrashIssues } from '../../../support/read-level-schemas.ts'
import { checkSessionFixture } from '../../../support/session-fixture-check.ts'
import { forHeaderReadLevel } from '#/api/read-level.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.ts'
import { createServer } from '#/api/server.ts'
import { registerHeader } from '#/header/routes.ts'
import { devConfig } from '#/config.ts'
import { countStageWork } from '#/processing/steps.ts'
import { processingSummary } from '#/processing/read.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { NativeSessionError } from '#/agents/failure-model.ts'
import { SessionResumeUnavailable } from '#/agents/session/turn-error.ts'
import { setBatchPause } from '#/agents/pause.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.ts'
import { claimLotGroups } from '#/processing/lot-claim.ts'
import { syntheticSessionDriver, type SessionDriver } from '#/agents/session/session-runner.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.ts'
import { deliverInstructions } from '#/agents/instructions.ts'
import {
  SEED,
  GROUP_CASES,
  generator,
  recordingScheduler,
  captureRevision,
  setArchived,
  sessionState,
  jobRevision,
  send,
  sendItem,
  scriptedRunner,
  type Probe,
  probe,
  clearBatchSteps,
  replace,
  readContinuation,
  assertAgrees,
  key,
} from '../../../support/continuation.ts'

/** Lot groups' continuations against their gates; see `../../../support/continuation.ts`. */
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
type GroupOutcome = 'idle' | 'interrupted' | 'failed' | 'queued' | 'resume_unavailable'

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
    case 'resume_unavailable':
      return async () => {
        throw new SessionResumeUnavailable()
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

/** Each lot's label, by its ID. */
async function lotLabels(fixture: Fixture, batchId: string) {
  const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
  return new Map(snapshot.lots.map((lot) => [lot.id, lot.label]))
}

/** A fixed time `rank` seconds after a base, for pinning an ordering key. */
const pinnedTime = (rank: number) => new Date(Date.UTC(2026, 0, 1) + rank * 1000).toISOString()

/**
 * Pins the order the claim takes the queued lots in, by label: Match queues them in one
 * transaction, so their `unclaimed_since` ties and the claim would order them by random job ID.
 */
async function pinClaimOrder(fixture: Fixture, batchId: string) {
  const labels = await lotLabels(fixture, batchId)
  const jobs = await fixture.db.pool.query<{ id: string; subject_id: string; stage: string }>(
    "SELECT id, subject_id, stage FROM processing_job WHERE batch_id=$1 AND state='unclaimed'",
    [batchId],
  )
  const ranked = [...jobs.rows].sort((left, right) =>
    `${left.stage}:${labels.get(left.subject_id)}`.localeCompare(
      `${right.stage}:${labels.get(right.subject_id)}`,
    ),
  )
  for (const [rank, job] of ranked.entries()) {
    await fixture.db.pool.query('UPDATE processing_job SET unclaimed_since=$2 WHERE id=$1', [
      job.id,
      pinnedTime(rank),
    ])
  }
}

/** A three-lot research group, its turn settled through the runner, then the case's facts. */
async function arrangeGroup(
  t: Parameters<typeof formedBatch>[0],
  facts: GroupCase,
  { pinned = false }: { pinned?: boolean } = {},
) {
  const batch: GroupBatch = await formedBatch(t, {
    stageInputs: true,
    note: '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel',
    lotsPerSession: { research: 3, images: 3 },
    // A fixture's group is anchored on the same lot every run, so its captures compare.
    ...(pinned ? { beforeClaim: pinClaimOrder } : {}),
  })
  const { fixture, batchId } = batch
  const members = await researchMembers(fixture, batchId)
  if (pinned) {
    // By label, so the case's positions (held, sender, viewer) name the same lots every run.
    const labels = await lotLabels(fixture, batchId)
    members.sort((left, right) =>
      (labels.get(left.lot_id) ?? '').localeCompare(labels.get(right.lot_id) ?? ''),
    )
  }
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
    resume_unavailable: ['resume_unavailable'],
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
  let refusedHold = false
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
    refusedHold = refused
  }
  if (facts.paused) {
    await setBatchPause(fixture.api.pool, fixture.config, batchId, true)
  }
  if (facts.archived) {
    await setArchived(fixture, batchId, true)
  }
  const causes: SessionContinuationWait[] = []
  if (held.length && !refusedHold) {
    causes.push('match')
  }
  if (facts.edited.length) {
    causes.push('identity')
  }
  return { batch, runner, members, attemptId, causes }
}

/**
 * Clears Match's gate, the one a test can clear without a new lead identity, on a copy the steps
 * were already cleared on, and checks that its wait goes while what else is named stays the
 * runner's: still one of the facts' causes.
 */
async function clearMatchGate(
  copy: Awaited<ReturnType<typeof arrangeGroup>>,
  facts: GroupCase,
  continuation: SessionContinuationDto,
  label: string,
) {
  if (!continuation.waits_for?.includes('match')) {
    return
  }
  const { fixture, batchId } = copy.batch
  await settleClear(fixture)
  const viewer = copy.members[facts.viewer].job_id
  const cleared = await readContinuation(fixture, batchId, viewer, copy.attemptId, label)
  const waits = cleared.waits_for ?? []
  assert.ok(!waits.includes('match'), `${label}: Match's wait goes once Match clears`)
  for (const wait of waits) {
    assert.ok(copy.causes.includes(wait), `${label}: once Match clears, waits for ${wait}`)
  }
}

/** Lot IDs differ between copies, and which peer the server names among equals may too. */
const positions = (read: SessionContinuationDto) =>
  read.lot ? { ...read, lot: { ...read.lot, via: read.lot.via !== null } } : read

/**
 * One group case: the replacement route on a copy of its own, then, each on a further copy, the
 * sweep and a claim with no message and after a send from each lot the checks use.
 */
async function checkGroupCase(
  t: Parameters<typeof formedBatch>[0],
  facts: GroupCase,
  label: string,
) {
  try {
    const copy = await arrangeGroup(t, facts)
    const jobs = copy.members.map((member) => member.job_id)
    const viewer = jobs[facts.viewer]
    const { fixture: copyFixture, batchId: copyBatch } = copy.batch
    const continuation = await readContinuation(
      copyFixture,
      copyBatch,
      viewer,
      copy.attemptId,
      label,
    )
    const replacedBefore = await replace(copyFixture, copyBatch, viewer, copy.attemptId)
    let replacedAfter = replacedBefore
    if (replacedBefore !== 'accepted') {
      await clearBatchSteps(copyFixture, copyBatch)
      replacedAfter = await replace(copyFixture, copyBatch, viewer, copy.attemptId)
    }
    const probed = async (sender: number | null) => {
      const next = await arrangeGroup(t, facts)
      const { fixture, batchId } = next.batch
      const read = await readContinuation(
        fixture,
        batchId,
        next.members[facts.viewer].job_id,
        next.attemptId,
        label,
      )
      assert.deepEqual(positions(read), positions(continuation), `${label}: every copy reads alike`)
      const from = sender === null ? null : next.members[sender].job_id
      return { copy: next, probe: await probe(fixture, next.runner, batchId, next.attemptId, from) }
    }
    const lone = await probed(null)
    const alone = lone.probe
    // The lots whose sends the checks use: the viewer's and the lot it names; for `none`, every lot.
    const via = continuation.lot?.via?.job_id
    const senders = jobs.filter(
      (job) => continuation.action === 'none' || job === viewer || job === via,
    )
    const from: Record<string, Probe> = {}
    for (const job of senders) {
      from[job] = (await probed(jobs.indexOf(job))).probe
    }
    assertAgrees(
      continuation,
      {
        viewer,
        alone,
        from,
        replacement: { before: replacedBefore, after: replacedAfter },
        // TODO(#542): a queued group runs without delivering the viewing lot's message when a
        // Capture edit broke that lot's identity, and the continuation doesn't say so.
        undeliveredViewer: facts.edited.includes(facts.viewer),
        causes: copy.causes,
      },
      label,
    )
    await clearMatchGate(lone.copy, facts, continuation, label)
    return continuation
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
      // Its taken message waits for the edited lot's identity, not for Match or Inventory.
      assert.deepEqual(c.waits_for, ['identity'])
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

test("a peer's turn after Resume leaves an answer unread on a lot a Capture edit took out of delivery", async (t) => {
  const { batch, runner, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'idle',
    held: [],
    viewer: 1,
  })
  const { fixture, batchId } = batch
  const [peer, lot] = members
  const job = (
    (await fixture.http(`/batches/${batchId}/processing`)).value as ProcessingSnapshotDto
  ).jobs.find((item) => item.id === lot.job_id)!
  const asked = job.questions.find((question) => question.state === 'open')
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
  await editLotEvidence(fixture, batchId, lot.lot_id)
  assert.equal(await send(fixture, batchId, peer.job_id, attemptId, 'From the peer'), 'accepted')
  // TODO(#542): the answering lot's continuation names only Resume, not the broken identity.
  await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
  const { enqueued, scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  assert.equal(enqueued.includes(attemptId), true, 'Resume wakes the group')
  const texts: string[] = []
  let ran = false
  await runner.claim(attemptId, async (session) => {
    ran = true
    for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
      texts.push(item.text)
      session.onDelivered(item.seq)
    }
  })
  assert.equal(ran, true, "the peer's message starts a turn")
  assert.ok(
    texts.some((text) => text.includes('From the peer')),
    'the turn reads the peer',
  )
  const unread = await fixture.db.pool.query<{ unread: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM agent_session_inbox x
       WHERE x.session_lineage_id=$1 AND x.kind='answer'
         AND x.seq > COALESCE((SELECT acked_seq FROM agent_session_cursor
                                WHERE session_lineage_id=$1), 0)) AS unread`,
    [lot.job_id],
  )
  assert.equal(unread.rows[0].unread, true, 'the answer is still unread')
})

test("a failure's details give the advice the viewing lot's history gives, and only for its lots", async (t) => {
  const { batch, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'interrupted',
    held: [],
    viewer: 1,
  })
  const { fixture, batchId } = batch
  const historyFailure = async (jobId: string) => {
    const history = (
      await fixture.http(`/batches/${batchId}/processing/${jobId}/history?attempt_id=${attemptId}`)
    ).value as SessionHistoryDto
    const failure = history.session.attempts.find((attempt) => attempt.id === attemptId)?.failure
    assert.ok(failure, 'the history gives the failure')
    return failure
  }
  const details = (jobId?: string) =>
    fixture.http(
      `/agent-sessions/${attemptId}/failures/${failureId}${jobId ? `?job_id=${jobId}` : ''}`,
    )
  // The attempt's own job is the anchor; Match holds it (position 0 is the anchor's lot only by
  // job order, so read which it is).
  const own = await fixture.db.pool.query<{ job_id: string }>(
    'SELECT job_id FROM processing_attempt WHERE id=$1',
    [attemptId],
  )
  const anchor = members.find((member) => member.job_id === own.rows[0].job_id)!
  const peer = members.find((member) => member !== anchor)!
  const fromPeer = await historyFailure(peer.job_id)
  const failureId = fromPeer.id
  const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
    lot_ids: [anchor.lot_id],
  })
  assert.equal(checked.status, 202, JSON.stringify(checked.value))
  const heldPeer = await historyFailure(peer.job_id)
  const fromAnchor = await historyFailure(anchor.job_id)
  // Match holds the anchor, so the two lots' advice differs.
  assert.notEqual(heldPeer.recovery, fromAnchor.recovery)
  const peerDetails = await details(peer.job_id)
  assert.equal(peerDetails.status, 200, JSON.stringify(peerDetails.value))
  assert.equal((peerDetails.value as { recovery: string }).recovery, heldPeer.recovery)
  const ownDetails = await details()
  assert.equal((ownDetails.value as { recovery: string }).recovery, fromAnchor.recovery)
  // A job the session doesn't serve isn't a view of it.
  const other = await fixture.db.pool.query<{ id: string }>(
    `SELECT id FROM processing_job WHERE batch_id=$1 AND stage <> 'research' LIMIT 1`,
    [batchId],
  )
  assert.equal((await details(other.rows[0].id)).status, 404)
})

const ITEM_ID = /Inbox item ([0-9a-f-]{36})/g

/** A group turn that takes its pending items, reports their delivery, then crashes. */
function crashAfterReading(offered: string[][]): SessionDriver {
  return async (turn) => {
    const ids: string[] = []
    for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
      ids.push(...[...item.text.matchAll(ITEM_ID)].map((match) => match[1]))
      turn.onDelivered(item.seq)
    }
    offered.push(ids)
    throw new NativeSessionError('agent_process_failed')
  }
}

/** Crashes the group's turns on a message from `sender` until it is crash-limited. */
async function crashGroupToLimit(
  batch: GroupBatch,
  runner: Awaited<ReturnType<typeof scriptedRunner>>,
  attemptId: string,
  sender: string,
) {
  const { fixture, batchId } = batch
  const sent = await sendItem(fixture, batchId, sender, attemptId, 'Check the marking again')
  assert.equal(sent.answer, 'accepted')
  const offered: string[][] = []
  const rounds: string[] = []
  for (let round = 1; round <= CRASHED_TURN_LIMIT; round += 1) {
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    rounds.push(
      enqueued.includes(attemptId)
        ? await runner.claim(attemptId, crashAfterReading(offered))
        : 'not woken',
    )
  }
  // The arranged turn crashed first, so the limit is reached one round early.
  assert.deepEqual(rounds, [
    ...Array.from({ length: CRASHED_TURN_LIMIT - 1 }, () => 'interrupted'),
    'not woken',
  ])
  assert.deepEqual(
    offered,
    Array.from({ length: CRASHED_TURN_LIMIT - 1 }, () => [sent.itemId]),
    'each crashed turn took the same message',
  )
  return sent.itemId!
}

test('a group whose turns keep crashing on a lot message stops waking, and Start fresh restarts one lot', async (t) => {
  const { batch, runner, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'interrupted',
    held: [],
    viewer: 0,
  })
  const { fixture, batchId } = batch
  const sender = members[1].job_id
  const first = await crashGroupToLimit(batch, runner, attemptId, sender)
  assert.equal(await sessionState(fixture, attemptId), 'interrupted')
  // Every lot's view says to start a fresh session for that lot, and a further message wakes
  // nothing.
  for (const member of members) {
    const continuation = await readContinuation(
      fixture,
      batchId,
      member.job_id,
      attemptId,
      member.lot_id,
    )
    assert.deepEqual(continuation, {
      action: 'fresh',
      needs: [],
      stopped: 'crashed',
      lot_group: true,
    })
    assert.equal(
      continuationAdvice(continuation),
      `This session's last ${CRASHED_TURN_LIMIT} turns stopped before they finished, so it won't continue by itself or on a message. A fresh session starts with its unread messages. This session also works on other lots: a fresh session is for this lot only, and each other lot needs its own Start fresh. Start a fresh session.`,
    )
  }
  // Tabs at read levels 1 and 2 (as shipped on main) read the same stop as `failed`, with no
  // `lot_group`, and their schemas take it.
  for (const level of ['1', '2']) {
    for (const member of members) {
      const older = await fixture.http(
        `/batches/${batchId}/processing/${member.job_id}/history?attempt_id=${attemptId}`,
        undefined,
        undefined,
        { ...clientLevel, [READ_LEVEL_HEADER]: level },
      )
      assert.equal(older.status, 200)
      assert.deepEqual(beforeCrashIssues('SessionHistory', older.value), [], `level ${level}`)
      const shown = (older.value as SessionHistoryDto).session.attempts.find(
        (attempt) => attempt.id === attemptId,
      )
      assert.deepEqual(
        shown?.continuation,
        { action: 'fresh', needs: [], stopped: 'failed' },
        `level ${level}`,
      )
    }
  }
  const further = await sendItem(fixture, batchId, sender, attemptId, 'One more thing')
  assert.equal(further.answer, 'accepted')
  const { enqueued, scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  assert.deepEqual(enqueued, [])
  // Start fresh moves only the sender's lot to a new group, which is given its unread messages.
  assert.equal(await replace(fixture, batchId, sender, attemptId), 'accepted')
  await claimLotGroups(fixture.writer.pool, fixture.config)
  const moved = await fixture.db.pool.query<{ current_attempt_id: string | null }>(
    'SELECT current_attempt_id FROM processing_job WHERE id=$1',
    [sender],
  )
  const restarted = moved.rows[0].current_attempt_id
  assert.ok(restarted && restarted !== attemptId, 'the lot has a new session')
  const given: string[] = []
  const settled = await runner.claim(restarted, async (turn, context) => {
    given.push(...[...turn.text.matchAll(ITEM_ID)].map((match) => match[1]))
    for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
      given.push(...[...item.text.matchAll(ITEM_ID)].map((match) => match[1]))
      turn.onDelivered(item.seq)
    }
    await syntheticSessionDriver(turn, context)
  })
  assert.ok(['finished', 'waiting_input'].includes(settled), `the restarted lot's turn: ${settled}`)
  assert.deepEqual([...new Set(given)].sort(), [first, further.itemId!].sort())
  // The other lots stay on the stopped group until each is started fresh.
  for (const member of members.filter((member) => member.job_id !== sender)) {
    assert.deepEqual(
      await readContinuation(fixture, batchId, member.job_id, attemptId, member.lot_id),
      { action: 'fresh', needs: [], stopped: 'crashed', lot_group: true },
    )
  }
  // Once all but one lot are started fresh, the last has no other lot to name.
  const remaining = members.filter((member) => member.job_id !== sender)
  for (const member of remaining.slice(0, -1)) {
    assert.equal(await replace(fixture, batchId, member.job_id, attemptId), 'accepted')
  }
  const last = remaining.at(-1)!
  const alone = await readContinuation(fixture, batchId, last.job_id, attemptId, last.lot_id)
  assert.deepEqual(alone, { action: 'fresh', needs: [], stopped: 'crashed' })
  assert.equal(
    continuationAdvice(alone),
    `This session's last ${CRASHED_TURN_LIMIT} turns stopped before they finished, so it won't continue by itself or on a message. A fresh session starts with its unread messages. Start a fresh session.`,
  )
})

test('a one-lot group that reaches the crash limit names no other lot', async (t) => {
  const batch: GroupBatch = await formedBatch(t, { stageInputs: true })
  const { fixture, batchId } = batch
  const lot = (await researchMembers(fixture, batchId))[0]
  const attemptId = lot.attempt_id!
  const group = await fixture.db.pool.query(
    'SELECT 1 FROM processing_lot_group WHERE attempt_id=$1',
    [attemptId],
  )
  assert.equal(group.rowCount, 1, 'the claimer made a group of one lot')
  const runner = await scriptedRunner(batch.deps)
  t.after(() => runner.dispose())
  assert.equal(await runner.claim(attemptId, crashAfterReading([])), 'interrupted')
  await crashGroupToLimit(batch, runner, attemptId, lot.job_id)
  const continuation = await readContinuation(fixture, batchId, lot.job_id, attemptId, lot.lot_id)
  assert.deepEqual(continuation, { action: 'fresh', needs: [], stopped: 'crashed' })
  assert.ok(!continuationAdvice(continuation)!.includes('other lot'))
})

test("crash-limited groups take no place in the sweep's page of groups", async (t) => {
  const { batch, runner, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'interrupted',
    held: [],
    viewer: 0,
  })
  const { fixture, batchId } = batch
  await crashGroupToLimit(batch, runner, attemptId, members[1].job_id)
  // The batch's Images group, healthy, becomes the newer of the two with a message waiting.
  const images = await fixture.db.pool.query<{ job_id: string; attempt_id: string }>(
    `SELECT j.id AS job_id, j.current_attempt_id AS attempt_id FROM processing_job j
      WHERE j.batch_id=$1 AND j.stage='images' ORDER BY j.id`,
    [batchId],
  )
  const healthy = images.rows[0]
  assert.ok(
    images.rows.every((row) => row.attempt_id === healthy.attempt_id),
    'one Images group',
  )
  // A turn that reads what it is given, then the synthetic agent's own work.
  const reads: SessionDriver = async (turn, context) => {
    for (let item = await turn.nextDelivery(); item; item = await turn.nextDelivery()) {
      turn.onDelivered(item.seq)
    }
    await syntheticSessionDriver(turn, context)
  }
  const idle = ['finished', 'waiting_input']
  assert.ok(idle.includes(await runner.claim(healthy.attempt_id, reads)), 'its first turn')
  // Woken for a message after the stopped group's last wake, so it is queued the later.
  assert.equal(await send(fixture, batchId, healthy.job_id, healthy.attempt_id), 'accepted')
  const { enqueued, scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  assert.deepEqual(enqueued, [healthy.attempt_id])
  assert.ok(idle.includes(await runner.claim(healthy.attempt_id, reads)), 'its woken turn')
  assert.equal(await send(fixture, batchId, healthy.job_id, healthy.attempt_id), 'accepted')
  const lineages = await fixture.db.pool.query<{ attempt_id: string; lineage_id: string }>(
    'SELECT attempt_id, lineage_id FROM processing_lot_group WHERE attempt_id = ANY($1::uuid[])',
    [[attemptId, healthy.attempt_id]],
  )
  const lineageOf = new Map(lineages.rows.map((row) => [row.attempt_id, row.lineage_id]))
  // Both have a message past their cursor. The real sweep, with its own page, tries to queue only
  // the healthy one: the stopped group never reaches a wake, so it takes no place in the page.
  const observed = plannedWakes(fixture.runner.pool)
  const next = recordingScheduler()
  await wakePendingSessions(observed.pool, fixture.config, next.scheduler)
  assert.deepEqual(next.enqueued, [healthy.attempt_id])
  assert.ok(observed.planned.has(lineageOf.get(healthy.attempt_id)!), 'the healthy group is woken')
  assert.ok(
    !observed.planned.has(lineageOf.get(attemptId)!),
    'the stopped group never reaches a wake',
  )
})

/**
 * A pool that notes the lineage of every wake the sweep starts: the latest-session read each
 * `queueSessionResume` makes first, with the lineage as its parameter.
 */
function plannedWakes(pool: Pool) {
  const planned = new Set<string>()
  const note = (args: unknown[]) => {
    const query = args[0] as string | { text?: string; values?: unknown[] }
    const text = typeof query === 'string' ? query : query?.text
    // Drizzle passes the parameters beside its query object; plain calls inside it or beside a string.
    const values = (typeof query === 'string' ? args[1] : (query?.values ?? args[1])) as
      unknown[] | undefined
    if (text?.includes(PLAN_READ)) {
      for (const value of values ?? []) {
        if (typeof value === 'string') {
          planned.add(value)
        }
      }
    }
  }
  const wrapClient = (client: PoolClient) =>
    new Proxy(client, {
      get(target, property) {
        if (property === 'query') {
          return (...args: unknown[]) => {
            note(args)
            return (target.query as (...given: unknown[]) => unknown)(...args)
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  const wrapped = new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') {
        return async () => wrapClient(await target.connect())
      }
      if (property === 'query') {
        return (...args: unknown[]) => {
          note(args)
          return (target.query as (...given: unknown[]) => unknown)(...args)
        }
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { pool: wrapped, planned }
}

test("a delivery counts an idle group's wake once, never more wakes than sessions, and a replay none", async (t) => {
  const { batch, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'idle',
    held: [],
    viewer: 0,
  })
  const { fixture, batchId } = batch
  assert.ok(members.length >= 2, 'the group has several lots')
  await fixture.db.pool.query(
    `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
     VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
    [batchId, 'Keep the reels apart.', fixture.identity.actor],
  )
  // Each lot's inbox takes the instruction, but a group's lots share one session, counted once.
  const live = await fixture.db.pool.query<{ attempts: number; rows: number }>(
    `SELECT count(DISTINCT w.attempt_id)::int AS attempts, count(*)::int AS rows
     FROM processing_lot_work w JOIN agent_session s ON s.attempt_id=w.attempt_id
     WHERE w.batch_id=$1 AND s.session_state NOT IN ('cancelling','cancelled','failed')
       AND (w.group_lineage_id IS NULL OR w.membership_state='active')`,
    [batchId],
  )
  assert.ok(live.rows[0].rows > live.rows[0].attempts, 'some session has several lots')
  // The batch's other idle sessions are given a message and woken, as the sweep does, so they
  // wait in the queue, which a delivery never wakes: the group is the only session it can count.
  const others = await fixture.db.pool.query<{ attempt_id: string; job_id: string }>(
    `SELECT DISTINCT ON (s.attempt_id) s.attempt_id, w.job_id
     FROM agent_session s JOIN processing_lot_work w ON w.attempt_id=s.attempt_id
     WHERE w.batch_id=$1 AND s.attempt_id<>$2
       AND s.session_state IN ('waiting_input','finished','interrupted')
     ORDER BY s.attempt_id, w.job_id`,
    [batchId, attemptId],
  )
  for (const other of others.rows) {
    const sent = await sendItem(fixture, batchId, other.job_id, other.attempt_id, 'Look again')
    assert.equal(sent.answer, 'accepted')
  }
  const { enqueued, scheduler } = recordingScheduler()
  await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
  for (const other of others.rows) {
    assert.ok(enqueued.includes(other.attempt_id), 'the sweep queued it')
    assert.equal(await sessionState(fixture, other.attempt_id), 'queued')
  }
  assert.ok(!enqueued.includes(attemptId), 'the group had nothing to wake for')
  assert.ok(['finished', 'waiting_input'].includes((await sessionState(fixture, attemptId))!))
  assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
    sessions: live.rows[0].attempts,
    woken: 1,
  })
  // Each of the group's lots holds the instruction on its own inbox.
  const landed = await fixture.db.pool.query<{ job_id: string }>(
    `SELECT i.session_lineage_id AS job_id FROM agent_session_inbox i
     WHERE i.kind='instruction' AND i.payload->>'text'='Keep the reels apart.'
       AND i.session_lineage_id = ANY($1::uuid[])`,
    [members.map((member) => member.job_id)],
  )
  assert.deepEqual(
    landed.rows.map((row) => row.job_id).sort(),
    members.map((member) => member.job_id).sort(),
  )
  // A replay gives nothing new, so it wakes nothing.
  assert.deepEqual(await deliverInstructions(fixture.api.pool, fixture.config, batchId), {
    sessions: live.rows[0].attempts,
    woken: 0,
  })
})

test('a Match-held lot of a crash-limited group reads Waiting on Match from every view', async (t) => {
  const { batch, runner, members, attemptId } = await arrangeGroup(t, {
    ...LIVE,
    outcome: 'interrupted',
    held: [2],
    viewer: 2,
  })
  const { fixture, batchId } = batch
  await crashGroupToLimit(batch, runner, attemptId, members[1].job_id)
  const held = members[2]
  // The session's advice is still Start fresh, refused while Match holds the lot; the held lot
  // keeps its standing beside it.
  const expected = {
    action: 'fresh',
    needs: [],
    stopped: 'crashed',
    lot_group: true,
    fresh_refusal: 'match_waiting',
    lot: { standing: 'held', via: null },
  }
  // The history (`readContinuation` checks the session list and Processing read agree with it).
  assert.deepEqual(
    await readContinuation(fixture, batchId, held.job_id, attemptId, held.lot_id),
    expected,
  )
  const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
    .value as ProcessingSnapshotDto
  assert.deepEqual(snapshot.jobs.find((job) => job.id === held.job_id)?.continuation, expected)
  const list = (await fixture.http(`/agent-sessions?batch_id=${batchId}`))
    .value as AgentSessionListDto
  const listed = list.sessions
    .find((session) => session.attempt_id === attemptId)
    ?.lots?.find((lot) => lot.job_id === held.job_id)
  assert.equal(listed?.held, true)
  assert.deepEqual(listed?.continuation, expected)
  const row = list.sessions.find((session) => session.attempt_id === attemptId)!
  const peer = row.lots!.find((lot) => lot.job_id !== held.job_id && lot.membership === 'active')!
  // The row is keyed to an unheld lot, which Start fresh takes: its continuation has no refusal
  // and no standing, and the row's eligibility agrees.
  assert.notEqual(row.job_id, held.job_id)
  const unheld = { action: 'fresh', needs: [], stopped: 'crashed', lot_group: true }
  assert.deepEqual(row.continuation, unheld)
  assert.deepEqual(row.start_fresh, { allowed: true })
  assert.deepEqual(peer.continuation, unheld)
  const history = (
    await fixture.http(
      `/batches/${batchId}/processing/${held.job_id}/history?attempt_id=${attemptId}`,
    )
  ).value as SessionHistoryDto
  const inHistory = history.session.attempts
    .find((attempt) => attempt.id === attemptId)
    ?.lots?.find((lot) => lot.job_id === held.job_id)
  assert.equal(inHistory?.held, true)
  // The held lot's own history refuses Start fresh, as its continuation does.
  assert.deepEqual(history.session.start_fresh, { allowed: false, reason: 'match_waiting' })
  // The advice is the same as without the standing.
  const { lot: _standing, ...withoutStanding } = expected
  assert.equal(
    continuationAdvice(snapshot.jobs.find((job) => job.id === held.job_id)!.continuation!),
    continuationAdvice(withoutStanding as SessionContinuationDto),
  )
})

/** A dev server's configuration, for the header route a test serves on its own. */
const routeConfig = devConfig({
  INTAKE_ORIGIN: 'http://127.0.0.1:4333',
  INTAKE_CREDENTIAL_REF: 'continuation-groups',
  INTAKE_DEV_API_KEY: 'synthetic-only',
})

// A lot cancelled out of a group keeps the group's attempt for its history; the session's
// standing (crash-limited, or can't resume) is not the cancelled job's.
for (const outcome of ['crash-limited', 'resume_unavailable'] as const) {
  test(`a lot cancelled out of a ${outcome} group reads Cancelled in /header-work, not failed`, async (t) => {
    const { batch, runner, members, attemptId } = await arrangeGroup(t, {
      ...LIVE,
      outcome: outcome === 'crash-limited' ? 'interrupted' : 'resume_unavailable',
      held: [],
      viewer: 0,
    })
    const { fixture, batchId } = batch
    if (outcome === 'crash-limited') {
      await crashGroupToLimit(batch, runner, attemptId, members[0].job_id)
    }
    const cancelled = members[1].job_id
    const cancellation = await fixture.http(
      `/batches/${batchId}/processing/${cancelled}/cancellation`,
      { expected_revision: await jobRevision(fixture, cancelled), attempt_id: attemptId },
    )
    assert.equal(cancellation.status, 200, JSON.stringify(cancellation.value))
    const peers = members.filter((member) => member.job_id !== cancelled).map((m) => m.job_id)
    const app = createServer(routeConfig)
    registerHeader(
      app,
      routeConfig,
      Object.assign(async () => Promise.reject(new Error('not read')), {
        check: async () => Promise.reject(new Error('not read')),
        reset: () => undefined,
      }),
      (open) => headerWork(fixture.db.pool, fixture.config as unknown as HeaderReadConfig, open),
    )
    t.after(() => app.close())
    const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    assert.equal(snapshot.jobs.find((job) => job.id === cancelled)?.state, 'cancelled')
    const live = new Set(snapshot.jobs.flatMap((job) => (job.subject_id ? [job.subject_id] : [])))
    const counted = countStageWork(snapshot.jobs, live).research
    // The summary the header and the counts read carries the session's standing on its
    // interrupted jobs only.
    const client = await fixture.db.pool.connect()
    try {
      const capture = await captureInTransaction(client, fixture.config, batchId)
      const summary = await processingSummary(client, fixture.config, capture.snapshot)
      const left = summary.jobs.find((job) => job.id === cancelled)
      assert.equal(left?.state, 'cancelled')
      assert.equal(left?.session_state, undefined)
      assert.equal(left?.continuation, undefined)
      for (const peer of summary.jobs.filter((job) => peers.includes(job.id))) {
        assert.equal(peer.state, 'interrupted')
        assert.equal(peer.session_state, outcome === 'crash-limited' ? 'interrupted' : outcome)
      }
    } finally {
      client.release()
    }
    for (const open of [batchId, undefined]) {
      for (const level of ['0', '1', '2', '3']) {
        const label = `level ${level}, ${open ? 'inside' : 'outside'} the batch`
        const response = await app.inject({
          method: 'GET',
          url: `/api/v1/header-work${open ? `?batch_id=${open}` : ''}`,
          headers: {
            host: '127.0.0.1:4333',
            ...(level === '0' ? {} : { [READ_LEVEL_HEADER]: level }),
          },
        })
        assert.equal(response.statusCode, 200, response.body)
        const read = response.json() as HeaderWorkDto
        const items = read.work.filter((entry) => entry.kind === 'processing')
        const left = items.find((entry) => entry.id === cancelled)
        if (open) {
          assert.ok(left, `${label}: the open batch lists the cancelled lot`)
        }
        if (left?.kind === 'processing') {
          assert.equal(left.state, 'cancelled', label)
          assert.deepEqual(left.steps, [{ stage: 'research', state: 'cancelled' }], label)
          assert.equal(left.resume_unavailable, undefined, label)
        }
        for (const peer of items.filter((entry) => peers.includes(entry.id))) {
          if (peer.kind === 'processing' && level >= '2') {
            assert.equal(peer.state, 'interrupted', label)
            assert.equal(peer.resume_unavailable, true, label)
          }
        }
        // The header's counts agree with the Processing read's: the peers failed, the cancelled
        // lot not among them.
        const steps = read.batch_steps?.find((entry) => entry.batch_id === batchId)?.steps
        if (open) {
          assert.ok(steps, `${label}: the open batch is counted`)
        }
        if (steps) {
          assert.equal(steps.research.failed, counted.failed, label)
          assert.equal(steps.research.waiting, counted.waiting, label)
        }
      }
    }
    assert.equal(counted.failed, peers.length)
    assert.equal(counted.waiting, 0)
  })
}

/** The reads a browser makes of a group's session, captured as the frontend's fixtures read them. */
async function captureReads(
  fixture: Fixture,
  batchId: string,
  attemptId: string,
  viewJob: string,
  extra: Record<string, string> = {},
) {
  const read = async (path: string) => {
    const response = await fixture.http(path)
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(response.value)}`)
    return response.value
  }
  const capture = (await read(`/batches/${batchId}`)) as CaptureSnapshotDto
  const header = await headerWork(
    fixture.db.pool,
    fixture.config as unknown as HeaderReadConfig,
    batchId,
  )
  // Each group's sort keys as the database holds them (`group-members.ts` orders members by them:
  // the anchor, then join time, then job ID), so every view's order is checked against the rule.
  const members = await fixture.db.pool.query<{
    attempt: string
    anchor: string
    members: { job_id: string; joined_at: string }[]
  }>(
    `SELECT m.attempt_id AS attempt, a.job_id AS anchor,
            json_agg(json_build_object('job_id', m.job_id, 'joined_at', m.joined_at)
                     ORDER BY m.job_id) AS members
       FROM processing_attempt_lot m
       JOIN processing_attempt a ON a.id = m.attempt_id
       JOIN processing_job j ON j.id = m.job_id
      WHERE j.batch_id = $1
      GROUP BY m.attempt_id, a.job_id
      ORDER BY m.attempt_id`,
    [batchId],
  )
  return {
    ids: { batch: batchId, attempt: attemptId, view: viewJob, ...extra },
    groups: members.rows,
    // The batch's lots, as Processing labels them.
    batch: {
      id: capture.id,
      archived: capture.archived,
      lots: capture.lots.map((lot) => ({
        id: lot.id,
        label: lot.label,
        part_subject_id: lot.part_subject_id ?? null,
      })),
      parts: [],
    },
    processing: await read(`/batches/${batchId}/processing`),
    list: await read(`/agent-sessions?batch_id=${batchId}`),
    history: await read(
      `/batches/${batchId}/processing/${viewJob}/history?attempt_id=${attemptId}`,
    ),
    header: forHeaderReadLevel({ [READ_LEVEL_HEADER]: String(READ_LEVEL) }, header),
  }
}

// The frontend's interrupted-session fixtures, each built through the runner and the real routes,
// and checked against what is stored (`UPDATE_SESSION_FIXTURES=1` writes them instead).
for (const name of ['interrupted', 'resume_unavailable'] as const) {
  test(`the frontend's ${name} group fixture is what the server reads`, async (t) => {
    const { batch, members, attemptId } = await arrangeGroup(
      t,
      { ...LIVE, outcome: name, held: [], viewer: 0 },
      { pinned: true },
    )
    await checkSessionFixture(
      `group-${name}`,
      await captureReads(batch.fixture, batch.batchId, attemptId, members[0].job_id),
    )
  })
}

test("the frontend's crash-limited group fixtures are what the server reads", async (t) => {
  for (const held of [false, true]) {
    const { batch, runner, members, attemptId } = await arrangeGroup(
      t,
      { ...LIVE, outcome: 'interrupted', held: held ? [2] : [], viewer: 0 },
      { pinned: true },
    )
    await crashGroupToLimit(batch, runner, attemptId, members[1].job_id)
    const view = held ? members[2] : members[0]
    await checkSessionFixture(
      held ? 'group-crash-limited-held' : 'group-crash-limited',
      await captureReads(
        batch.fixture,
        batch.batchId,
        attemptId,
        view.job_id,
        held ? { held: members[2].job_id } : {},
      ),
    )
  }
})
