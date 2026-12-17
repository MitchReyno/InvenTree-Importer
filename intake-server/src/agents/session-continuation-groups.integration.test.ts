import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { afterAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionContinuationDto,
  type SessionContinuationWait,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { formedBatch, settleClear, type Fixture } from '#test/support/lot-pipeline.ts'
import { NativeSessionError } from './failures/failure-model.ts'
import { setBatchPause } from '#/agents/pause.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import {
  syntheticSessionDriver,
  type SessionDriver,
} from '#/agents/session/session-runner.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import {
  SEED,
  GROUP_CASES,
  generator,
  recordingScheduler,
  captureRevision,
  setArchived,
  sessionState,
  send,
  scriptedRunner,
  type Probe,
  probe,
  clearBatchSteps,
  replace,
  readContinuation,
  assertAgrees,
  key,
} from '#test/support/continuation.ts'
import { executedTuples, testCleanup } from '@invimport/test-kit'

useSystemClock()

describe('session-continuation-groups', () => {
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
    assert.strictEqual(edited.status, 200, JSON.stringify(edited.value))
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
    testCleanup(t).after(() => runner.dispose())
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
      // An evidence edit may have requeued this job since the original group settled.
      const snapshot = await fixture.db.pool.query<{
        revision: string
        current_attempt_id: string | null
      }>('SELECT revision::text, current_attempt_id FROM processing_job WHERE id=$1', [
        leaving.job_id,
      ])
      const { revision, current_attempt_id } = snapshot.rows[0]
      const cancelled = await fixture.http(
        `/batches/${batchId}/processing/${leaving.job_id}/cancellation`,
        { expected_revision: revision, attempt_id: current_attempt_id ?? undefined },
      )
      assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
      assert.deepEqual(
        (cancelled.value as { attempt_ids: string[] }).attempt_ids,
        current_attempt_id ? [current_attempt_id] : [],
      )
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
        assert.deepEqual(
          positions(read),
          positions(continuation),
          `${label}: every copy reads alike`,
        )
        const from = sender === null ? null : next.members[sender].job_id
        return {
          copy: next,
          probe: await probe(fixture, next.runner, batchId, next.attemptId, from),
        }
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

  describe(`the continuation of each lot of a group session matches its gates (seed ${SEED + 1}, ${GROUP_CASES} cases)`, () => {
    const random = generator(SEED + 1)
    const seen = new Map<string, number>()
    // Counted inside each case, so a run that skips some cases reports only those it started.
    // TODO(#727): a filtered run records how many cases started, not which.
    let started = 0
    for (let index = 0; index < GROUP_CASES; index += 1) {
      const facts = groupCase(random)
      const label = `seed ${SEED + 1} group case ${index} ${JSON.stringify(facts)}`
      test(label, async (t) => {
        started += 1
        const continuation = await checkGroupCase(t, facts, label)
        seen.set(key(continuation), (seen.get(key(continuation)) ?? 0) + 1)
      })
    }

    afterAll(() => {
      process.stdout.write(
        `group continuations seen: ${JSON.stringify(Object.fromEntries(seen))}\n`,
      )
      executedTuples('intake/continuation-groups', 'group')
        .add(SEED + 1, started)
        .report()
    })
  })

  const LIVE = { paused: false, archived: false, edited: [], left: null } as const

  /** Hand-written group regressions for each case review rounds 2 and 3 found. */
  const GROUP_REGRESSIONS: [string, GroupCase, (c: SessionContinuationDto) => void][] = [
    [
      'a lot Match holds messages the session through a lot still in it',
      { ...LIVE, outcome: 'interrupted', held: [0], viewer: 0 },
      (c) => {
        assert.strictEqual(c.action, 'message')
        assert.strictEqual(c.lot?.standing, 'held')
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
        assert.strictEqual(c.action, 'message')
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

  test('a requeued research lot can leave a failed group after a peer evidence edit', async (t) => {
    await checkGroupCase(
      t,
      { ...LIVE, outcome: 'failed', edited: [0, 1], held: [0], left: 2, viewer: 2 },
      'requeued lot leaves',
    )
  })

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
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [lot.lot_id],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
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
    assert.strictEqual(held.lot?.standing, 'held')
    assert.deepEqual(held.needs, ['resume_agents'])
    assert.strictEqual(await unread(), true)

    // Match clears the lot, but the batch is still paused: nothing reads the answer.
    await settleClear(fixture)
    const cleared = await read()
    assert.deepEqual(cleared.needs, ['resume_agents'])
    assert.strictEqual(cleared.lot, undefined)
    assert.strictEqual(cleared.waits_for, undefined)
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    assert.strictEqual(enqueued.includes(attemptId), false)
    let ran = false
    // A paused claim leaves the session queued without a turn.
    assert.strictEqual(
      await runner.claim(attemptId, async () => {
        ran = true
      }),
      'queued',
    )
    assert.strictEqual(ran, false)
    assert.strictEqual(await unread(), true)

    // Resume: the sweep wakes the group, and its turn reads the answer.
    await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
    const resumed = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, resumed.scheduler)
    assert.strictEqual(resumed.enqueued.includes(attemptId), true)
    assert.strictEqual(await sessionState(fixture, attemptId), 'queued')
    await runner.claim(attemptId, syntheticSessionDriver)
    assert.strictEqual(await unread(), false)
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
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    await editLotEvidence(fixture, batchId, lot.lot_id)
    assert.strictEqual(
      await send(fixture, batchId, peer.job_id, attemptId, 'From the peer'),
      'accepted',
    )
    // TODO(#542): the answering lot's continuation names only Resume, not the broken identity.
    await setBatchPause(fixture.api.pool, fixture.config, batchId, false)
    const { enqueued, scheduler } = recordingScheduler()
    await wakePendingSessions(fixture.runner.pool, fixture.config, scheduler)
    assert.strictEqual(enqueued.includes(attemptId), true, 'Resume wakes the group')
    const texts: string[] = []
    let ran = false
    await runner.claim(attemptId, async (session) => {
      ran = true
      for (let item = await session.nextDelivery(); item; item = await session.nextDelivery()) {
        texts.push(item.text)
        session.onDelivered(item.seq)
      }
    })
    assert.strictEqual(ran, true, "the peer's message starts a turn")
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
    assert.strictEqual(unread.rows[0].unread, true, 'the answer is still unread')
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
        await fixture.http(
          `/batches/${batchId}/processing/${jobId}/history?attempt_id=${attemptId}`,
        )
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
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    const heldPeer = await historyFailure(peer.job_id)
    const fromAnchor = await historyFailure(anchor.job_id)
    // Match holds the anchor, so the two lots' advice differs.
    assert.notStrictEqual(heldPeer.recovery, fromAnchor.recovery)
    const peerDetails = await details(peer.job_id)
    assert.strictEqual(peerDetails.status, 200, JSON.stringify(peerDetails.value))
    assert.strictEqual((peerDetails.value as { recovery: string }).recovery, heldPeer.recovery)
    const ownDetails = await details()
    assert.strictEqual((ownDetails.value as { recovery: string }).recovery, fromAnchor.recovery)
    // A job the session doesn't serve isn't a view of it.
    const other = await fixture.db.pool.query<{ id: string }>(
      `SELECT id FROM processing_job WHERE batch_id=$1 AND stage <> 'research' LIMIT 1`,
      [batchId],
    )
    assert.strictEqual((await details(other.rows[0].id)).status, 404)
  })
})
