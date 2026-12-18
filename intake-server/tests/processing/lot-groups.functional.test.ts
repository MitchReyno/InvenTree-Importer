import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'

import type {
  AgentSessionListDto,
  ProcessingSnapshotDto,
  SessionHistoryDto,
} from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { claimSessionSlot, releaseSessionSlot } from '#/agents/session/slots.service.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'

import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { tellOutcome } from '#/processing/match/settle.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { notifyGroup } from '#/processing/lot-groups.service.ts'
import { currentOutcome, readMatch } from '#/processing/match/state.service.ts'
import { sendMatchItem } from '#/processing/match/queue.service.ts'
import { stageModeOf } from '#/processing/match/modes.service.ts'

import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { deliverInstructions, deliverMissingInstructions } from '#/agents/instructions.service.ts'
import { finishedIn, queueLotWork } from '#/processing/lot-work.service.ts'
import { captureLogs } from '#test/support/logs.ts'

import {
  Result,
  tools,
  result,
  stageJobs,
  groupBatch,
  groupItems,
  settleClear,
  anchorOf,
  moveOn,
  sessionList,
  assertPagesShowRows,
  claimedResearchAtCapacity,
  refusingClaims,
  requeueLot,
  lotLeavingDuringSharedPreview,
} from '#test/support/lot-groups.ts'

useSystemClock()

describe('lot-groups', () => {
  test('a lot leaving during shared photo preview 1 lets its peer publish in the original attempt', async (t) => {
    await lotLeavingDuringSharedPreview(t, 1)
  })

  for (const settleBeforeTurnEnds of [true, false]) {
    test(`an unfinished member resumes after an unchanged recheck, search settles before turn end=${settleBeforeTurnEnds}`, async (t) => {
      const { batch, lot } = await claimedResearchAtCapacity(t)
      const { fixture, batchId } = batch
      const attempt = lot.attempt_id!
      const state = await runSessionTurn(
        {
          ...batch.deps,
          drivers: {
            'synthetic-session/1': async () => {
              const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
                lot_ids: [lot.lot_id],
              })
              assert.strictEqual(checked.status, 202)
              if (settleBeforeTurnEnds) {
                assert.strictEqual((await settleClear(fixture)).length, 1)
              }
            },
          },
        },
        attempt,
        new AbortController().signal,
      )
      if (settleBeforeTurnEnds) {
        assert.strictEqual(state, 'queued')
      } else {
        assert.strictEqual(state, 'finished')
        const [held] = (await stageJobs(fixture, batchId, 'research')).filter(
          (job) => job.job_id === lot.job_id,
        )
        assert.strictEqual(held.state, 'waiting_for_user')
        assert.strictEqual((await settleClear(fixture)).length, 1)
        // Match cleared, the continuation not yet woken: still queued, never asking the operator.
        const read = await headerWork(
          fixture.db.pool,
          fixture.config as unknown as HeaderReadConfig,
          batchId,
        )
        const research = read.batch_steps?.find((entry) => entry.batch_id === batchId)?.steps
          .research
        assert.strictEqual(research?.waiting, 0, JSON.stringify(research))
        const item = read.work.find(
          (entry) => entry.kind === 'processing' && entry.id === lot.job_id,
        )
        assert.strictEqual(item?.kind === 'processing' && item.parked, true, JSON.stringify(item))
        const scheduler = { getWorkflow: async () => null, enqueue: async () => undefined }
        await wakePendingSessions(fixture.db.pool, fixture.config, scheduler as never)
      }
      const resumed = await runSessionTurn(batch.deps, attempt, new AbortController().signal)
      assert.ok(['finished', 'waiting_input', 'queued'].includes(resumed), resumed)
      assert.ok(
        await transaction(fixture.db.pool, (client) => finishedIn(client, attempt, lot.lot_id)),
      )
    })
  }

  test('a job whose current attempt is no session lists and opens its newest session', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const g1 = images[0].attempt_id!
    const a = await anchorOf(fixture, g1)
    // The earlier native runner's attempt writes a session record with no session state.
    const native = randomUUID()
    const commandId = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
     SELECT $1,actor_id,target_id,target_context_id,kind,handler_version,$2,queue_name,payload_bytes,payload_digest
       FROM command WHERE id=(SELECT command_id FROM processing_attempt WHERE id=$3)`,
      [commandId, `native-${commandId}`, g1],
    )
    await fixture.db.pool.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
     SELECT $1,batch_id,job_id,number+1,input_id,profile_id,$2,channel_digest,'running'
       FROM processing_attempt WHERE id=$3`,
      [native, commandId, g1],
    )
    await fixture.db.pool.query('INSERT INTO agent_session(attempt_id) VALUES($1)', [native])
    await fixture.db.pool.query('UPDATE processing_job SET current_attempt_id=$1 WHERE id=$2', [
      native,
      a,
    ])
    await fixture.db.pool.query(
      `INSERT INTO processing_transition(attempt_id,previous_state,state,created_at)
     VALUES($1,'queued','running',now()-interval '1 day')`,
      [native],
    )

    const list = await sessionList(fixture)
    // Its start, the batch's earliest, stays the batch's first start.
    const started = await fixture.db.pool.query<{ at: Date }>(
      "SELECT min(created_at) AS at FROM processing_transition WHERE attempt_id=$1 AND state='running'",
      [native],
    )
    assert.strictEqual(
      list.batches.find((batch) => batch.batch_id === batchId)!.first_started_at,
      started.rows[0].at.toISOString(),
    )
    assert.ok(!list.sessions.some((row) => row.attempt_id === native))
    assert.ok(list.sessions.some((row) => row.attempt_id === g1))
    assert.ok(
      list.sessions.every((row) => row.earlier_attempts.every((e) => e.attempt_id !== native)),
    )
    const history = (
      (await fixture.http(`/batches/${batchId}/processing/${a}/history`)).value as SessionHistoryDto
    ).session
    assert.strictEqual(history.current_attempt_id, g1)
    await assertPagesShowRows(fixture, batchId, list)

    // Still holding the lane, it folds under the row that counts it.
    await fixture.db.pool.query('INSERT INTO processing_lane(actor_id,attempt_id) VALUES($1,$2)', [
      fixture.identity.actor,
      native,
    ])
    const held = await sessionList(fixture)
    const row = held.sessions.find((session) => session.attempt_id === g1)!
    assert.deepEqual(
      row.earlier_attempts
        .filter((e) => e.attempt_id === native)
        .map((e) => [e.job_id, e.occupies_slot]),
      [[a, true]],
    )
    assert.strictEqual(held.totals.slots_in_use, list.totals.slots_in_use + 1)
    await assertPagesShowRows(fixture, batchId, held)
  })

  test('a folded session names the lot whose page shows it, though another lot keys its row', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const g1 = images[0].attempt_id!
    const a = await anchorOf(fixture, g1)
    const [b, c] = images.filter((job) => job.job_id !== a).map((job) => job.job_id)
    // b and c each leave for a session of their own, then a and b are claimed again together.
    const [g2] = await moveOn(fixture, batchId, [b])
    await moveOn(fixture, batchId, [c])
    const [g4] = await moveOn(fixture, batchId, [a, b])

    const list = await sessionList(fixture)
    const row = list.sessions.find((item) => item.attempt_id === g4)!
    assert.deepEqual(
      row.earlier_attempts.map((attempt) => [attempt.attempt_id, attempt.job_id]).sort(),
      [
        [g1, a],
        [g2, b],
      ].sort(),
    )
    // Whichever lot keys the row, one of the folded sessions belongs to the other lot.
    assert.ok(row.earlier_attempts.some((attempt) => attempt.job_id !== row.job_id))
    await assertPagesShowRows(fixture, batchId, list)

    // A lot's own earlier sessions, not the anchor's numbering, which the helper has checked.
    const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    assert.ok(
      snapshot.jobs.some(
        (job) => job.session_state && job.earlier_sessions !== Number(job.attempt_number) - 1,
      ),
    )
  })

  test('Processing lists an unclaimed lot as waiting, and the group’s row and page name its lots', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const images = await stageJobs(fixture, batchId, 'images')
    const attemptId = images[0].attempt_id!
    // Lot C leaves the group for a new identity; Match then holds lots B and C, so C stays unclaimed.
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, images[2].job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         revision=revision+1 WHERE id=$1`,
        [images[2].job_id],
      )
    })
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [images[1].lot_id, images[2].lot_id],
    })
    assert.strictEqual(checked.status, 202)
    // The group's session holds one slot for all its lots.
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, attemptId),
      ),
    )

    const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    const waiting = snapshot.jobs.find((job) => job.id === images[2].job_id)
    assert.strictEqual(waiting?.state, 'unclaimed')
    assert.strictEqual(waiting?.attempt_id, undefined)
    assert.strictEqual(
      snapshot.jobs.find((job) => job.id === images[0].job_id)?.attempt_id,
      attemptId,
    )

    const list = (await fixture.http('/agent-sessions?filter=all&include_display=true'))
      .value as AgentSessionListDto
    const rows = list.sessions.filter((row) => row.stage === 'images')
    assert.strictEqual(rows.length, 1)
    assert.strictEqual(rows[0].attempt_id, attemptId)
    const lots = new Map(rows[0].lots?.map((lot) => [lot.lot_id, lot]))
    assert.deepEqual([...lots.keys()].sort(), images.map((job) => job.lot_id).sort())
    assert.strictEqual(lots.get(images[0].lot_id)?.membership, 'active')
    assert.strictEqual(lots.get(images[0].lot_id)?.held, false)
    assert.strictEqual(lots.get(images[1].lot_id)?.held, true)
    assert.strictEqual(lots.get(images[2].lot_id)?.membership, 'released')
    assert.strictEqual(lots.get(images[2].lot_id)?.state, 'unclaimed')
    assert.ok(lots.get(images[0].lot_id)?.label)
    assert.strictEqual(list.totals.slots_in_use, 1)

    const history = (
      await fixture.http(`/batches/${batchId}/processing/${images[1].job_id}/history`)
    ).value as SessionHistoryDto
    const attempt = history.session.attempts.find((item) => item.id === attemptId)
    assert.deepEqual(
      attempt?.lots?.map((lot) => [lot.lot_id, lot.membership, lot.held]),
      rows[0].lots?.map((lot) => [lot.lot_id, lot.membership, lot.held]),
    )
  })

  test('a group whose anchor lot Match holds is routed through a lot still working in it', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 3, images: 3 })
    const jobs = await stageJobs(fixture, batchId, 'research')
    const g1 = jobs[0].attempt_id!
    const anchor = await anchorOf(fixture, g1)
    const anchorLot = jobs.find((job) => job.job_id === anchor)!.lot_id
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [anchorLot] })
    assert.strictEqual(checked.status, 202)

    const list = await sessionList(fixture)
    const row = list.sessions.find((session) => session.attempt_id === g1)!
    assert.strictEqual(row.lots?.find((lot) => lot.job_id === anchor)?.held, true)
    const keyed = row.lots?.find((lot) => lot.job_id === row.job_id)
    assert.deepEqual([keyed?.membership, keyed?.held], ['active', false])
    await assertPagesShowRows(fixture, batchId, list)
  })

  test('a lot Match holds just before a group turn is sent keeps its debt; its peer spends its own', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attemptId = jobs[0].attempt_id!
    await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    // Match tells each lot's lane its mode, which the group session acknowledges.
    const capture = (await fixture.http(`/batches/${batchId}`)).value as { revision: string }
    await transaction(fixture.api.pool, async (client) => {
      for (const job of jobs) {
        const row = (await readMatch(client, job.lot_id))!
        const outcome = (await currentOutcome(client, row))!.outcome
        await sendMatchItem(
          client,
          capture,
          job.job_id,
          row,
          0n,
          outcome,
          stageModeOf(outcome, 'research')!,
        )
      }
    })
    const token = await running(fixture, attemptId)
    const page = await result(tools(batch).read_inbox(token, { after_seq: '0' }))
    assert.ok(page.read_token, JSON.stringify(page))
    await result(tools(batch).read_inbox(token, { after_seq: '0', read_token: page.read_token }))
    const owed = async () =>
      (
        await fixture.db.pool.query<{ lot_id: string; continued: boolean }>(
          'SELECT lot_id, continued FROM processing_attempt_mode WHERE attempt_id=$1 AND applied ORDER BY lot_id',
          [attemptId],
        )
      ).rows
    const before = await owed()
    assert.ok(before.length >= 2, JSON.stringify(before))
    assert.ok(before.every((row) => !row.continued))
    const [held, ...peers] = before.map((row) => row.lot_id)
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='queued' WHERE attempt_id=$1",
      [attemptId],
    )
    // As the coordinator does: Match holds one lot while the turn waits for a peer, then it sends.
    let sent = 0
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': async (
          _turn: unknown,
          context: { sendGate?: (send: () => Promise<void>) => Promise<void> },
        ) => {
          await fixture.db.pool.query(
            'UPDATE processing_match SET identity_revision = identity_revision + 1 WHERE lot_id=$1',
            [held],
          )
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    // The turn ran: its group's open questions may leave it waiting, but it settles having run.
    const settled = await runSessionTurn(deps as never, attemptId, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(settled), settled)
    assert.strictEqual(sent, 1)
    const after = new Map((await owed()).map((row) => [row.lot_id, row.continued]))
    assert.strictEqual(after.get(held), false)
    for (const peer of peers) {
      assert.strictEqual(after.get(peer), true, peer)
    }
  })

  test('a session read pinned to a group session is the same through each of its lots', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const g1 = jobs[0].attempt_id!
    const [a, b, c] = jobs.map((job) => job.job_id)
    await runSessionTurn(batch.deps, g1, new AbortController().signal)

    // Lot B's question is answered, then lot A leaves while B and C go on, and B is messaged.
    const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    const asked = snapshot.jobs
      .find((job) => job.id === b)!
      .questions.find((question) => question.state === 'open')!
    const capture = (await fixture.http(`/batches/${batchId}`)).value as { revision: string }
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: asked.revision,
      expected_capture_revision: capture.revision,
      attempt_id: asked.attempt_id,
      input_sha256: asked.input_sha256,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '7', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'bag' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [a],
    )
    await cancelProcessing(fixture.api.pool, fixture.config, batchId, a, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      attempt_id: g1,
    })
    const sent = await fixture.http(`/batches/${batchId}/processing/${b}/inbox`, {
      idempotency_key: randomUUID(),
      text: 'Lot B is on a reel after all.',
      attempt_id: g1,
    })
    assert.strictEqual(sent.status, 200, JSON.stringify(sent.value))

    const through = async (job: string) => {
      const read = await fixture.http(
        `/batches/${batchId}/processing/${job}/history?attempt_id=${g1}`,
      )
      assert.strictEqual(read.status, 200, JSON.stringify(read.value))
      const history = read.value as SessionHistoryDto
      // An inbox entry's ID names its lot only when it isn't the opening lot's own.
      const entries = history.entries.map((entry) => ({
        ...entry,
        id: entry.id.replace(/^inbox:(\d+)$/, `inbox:${job}:$1`),
      }))
      return { current: history.session.current_attempt_id, briefs: history.briefs, entries }
    }
    const viaA = await through(a)
    for (const job of [b, c]) {
      assert.deepEqual(await through(job), viaA, `the read through ${job}`)
    }
    const answer = (answered.value as { answer_id: string }).answer_id
    assert.ok(
      viaA.entries.some(
        (entry) => entry.details.kind === 'answer' && JSON.stringify(entry).includes(answer),
      ),
      'B’s answer is in the read through A',
    )
    assert.ok(viaA.entries.some((entry) => entry.summary.includes('on a reel after all')))
  })

  test('a fresh group opening gives each member a brief within the shared byte budget', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 1 })
    const research = await stageJobs(batch.fixture, batch.batchId, 'research')
    let openingText = ''
    await runSessionTurn(
      {
        ...batch.deps,
        drivers: {
          'synthetic-session/1': async (turn) => {
            openingText = turn.text
          },
        },
      },
      research[0].attempt_id!,
      new AbortController().signal,
    )
    const opening = JSON.parse(openingText)
    assert.deepEqual(
      opening.brief.lots.map((lot: { lot_id: string }) => lot.lot_id).sort(),
      research.map((job) => job.lot_id).sort(),
    )
    assert.ok(opening.brief.shared.some((entry: { kind: string }) => entry.kind === 'batch'))
    assert.ok(Buffer.byteLength(JSON.stringify(opening.brief)) <= 48 * 1024)
    for (const lot of opening.brief.lots) {
      assert.ok(lot.entries.some((entry: { kind: string }) => entry.kind === 'observation'))
    }
  })

  test('a lot back in the queue keeps its earlier session’s answered question in the read', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    const attemptId = research[0].attempt_id!
    await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    const lot = research[1].job_id
    const read = async () =>
      (
        (await fixture.http(`/batches/${batchId}/processing`)).value as ProcessingSnapshotDto
      ).jobs.find((job) => job.id === lot)!
    const asked = (await read()).questions.find((question) => question.state === 'open')!
    assert.strictEqual(asked.attempt_id, attemptId)
    const capture = (await fixture.http(`/batches/${batchId}`)).value as { revision: string }
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: asked.revision,
      expected_capture_revision: capture.revision,
      attempt_id: asked.attempt_id,
      input_sha256: asked.input_sha256,
      steps: [
        { step_id: 'left', value: { kind: 'number', value: '12', basis: 'counted' } },
        { step_id: 'packing', value: { kind: 'choice', option_id: 'reel' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const before = (await read()).questions.find((question) => question.id === asked.id)!
    await requeueLot(fixture, batchId, lot)

    const job = await read()
    assert.strictEqual(job.state, 'unclaimed')
    const kept = job.questions.find((question) => question.id === asked.id)!
    assert.strictEqual(kept.state, 'answered')
    assert.deepEqual(kept.answer, before.answer)
    assert.ok(kept.answer && 'values' in kept.answer)
    assert.strictEqual(kept.answer.answer_id, (answered.value as { answer_id: string }).answer_id)
    assert.deepEqual(
      kept.answer.values.map((value) => value.text),
      ['12 · counted', 'On a reel'],
    )
    assert.ok(job.questions.every((question) => question.state !== 'open'))
  })

  test('a group holding a slot keeps its row while the lots that left it wait to be claimed', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const g1 = images[0].attempt_id!
    await running(fixture, g1)
    await transaction(fixture.runner.pool, (client) => claimSessionSlot(client, fixture.config, g1))
    const a = await anchorOf(fixture, g1)
    await moveOn(fixture, batchId, [a])
    // A lot isn't claimed again while an earlier session of it holds a slot; it waits.
    const rest = images.filter((item) => item.job_id !== a).map((item) => item.job_id)
    assert.deepEqual(await moveOn(fixture, batchId, rest), [null, null])

    const list = await sessionList(fixture)
    assert.strictEqual(list.totals.slots_in_use, 1)
    const row = list.sessions.find((item) => item.attempt_id === g1)!
    assert.ok(rest.includes(row.job_id))
    await assertPagesShowRows(fixture, batchId, list)
  })

  test('grouped evidence fetch requires a lot when two active members share the photo', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      images: true,
      lotsPerSession: { research: 2, images: 2 },
    })
    const jobs = await stageJobs(batch.fixture, batch.batchId, 'images')
    const token = await running(batch.fixture, jobs[0].attempt_id!)
    const photo = await batch.fixture.db.pool.query<{ evidence_id: string }>(
      "SELECT evidence_id FROM media_version WHERE batch_id=$1 AND kind='original'",
      [batch.batchId],
    )
    await withClients(async (open) => {
      const client = await open(batch.server.url, token)
      const fetch = (lot?: string) =>
        call(client, 'fetch_evidence', { ...photo.rows[0], ...(lot && { lot_id: lot }) })
      assert.strictEqual((await fetch()).error, 'validation_failed')
      assert.strictEqual((await fetch(randomUUID())).error, 'validation_failed')
      for (const job of jobs) {
        assert.ok((await fetch(job.lot_id)).delivered)
      }
    })
  })

  test('two claimers racing never take a lot twice', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    // Requeue everything, then claim from two passes at once.
    const jobs = [
      ...(await stageJobs(fixture, batchId, 'research')),
      ...(await stageJobs(fixture, batchId, 'images')),
    ]
    await transaction(fixture.writer.pool, async (client) => {
      for (const job of jobs) {
        await supersedeJobAttempts(client, job.job_id)
        await client.query(
          `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
           revision=revision+1 WHERE id=$1`,
          [job.job_id],
        )
      }
    })
    await Promise.all([
      claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED),
      claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED),
    ])
    const live = await fixture.db.pool.query<{ job_id: string; holders: number }>(
      `SELECT m.job_id, count(*)::int AS holders FROM processing_attempt_lot m
     JOIN processing_attempt a ON a.id=m.attempt_id
     WHERE m.state='active' AND a.state='queued' AND m.job_id = ANY($1::uuid[])
     GROUP BY m.job_id`,
      [jobs.map((job) => job.job_id)],
    )
    assert.strictEqual(live.rows.length, jobs.length)
    assert.ok(live.rows.every((row) => row.holders === 1))
  })

  test('Start fresh accepts the last lot once and waits for its old slot to be released', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    const [job] = await stageJobs(fixture, batchId, 'research')
    const attempt = job.attempt_id!
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, attempt),
      ),
    )
    const current = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [job.job_id],
    )
    const key = randomUUID()
    const body = {
      expected_capture_revision: (await batch.read()).revision,
      expected_revision: current.rows[0].revision,
      attempt_id: attempt,
    }
    const disabled = { ...fixture.config, channelSecret: '' }
    const unavailable = await transaction(fixture.api.pool, (client) =>
      startFreshEligibility(client, disabled, [job.job_id]),
    )
    assert.deepEqual(unavailable.get(job.job_id), {
      allowed: false,
      reason: 'processing_channel_unconfigured',
    })
    await expect(
      replaceSession(fixture.api.pool, disabled, batchId, job.job_id, randomUUID(), body),
    ).rejects.toMatchObject({
      code: 'processing_channel_unconfigured',
    })
    const restart = () =>
      replaceSession(fixture.api.pool, fixture.config, batchId, job.job_id, key, body)
    const accepted = await restart()
    assert.deepEqual(await restart(), accepted)
    const state = async () =>
      (await stageJobs(fixture, batchId, 'research')).find((row) => row.job_id === job.job_id)!
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    assert.strictEqual((await state()).state, 'unclaimed')
    assert.strictEqual((await state()).attempt_id, null)
    await transaction(fixture.runner.pool, (client) => releaseSessionSlot(client, attempt))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const next = await state()
    assert.ok(next.attempt_id)
    assert.notStrictEqual(next.attempt_id, attempt)
  })

  test('a group session reads, proposes and asks for each of its lots, and no other lot', async (t) => {
    const batch = await groupBatch(t, { research: 2, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    const grouped = research.filter(
      (row) => research.filter((other) => other.attempt_id === row.attempt_id).length === 2,
    )
    const alone = research.find((row) => !grouped.includes(row))!
    const session = tools(batch)
    const token = await running(fixture, grouped[0].attempt_id!)
    // read_lot serves both of its lots and refuses the third.
    for (const lot of grouped) {
      assert.strictEqual((await result(session.read_lot(token, { lot_id: lot.lot_id }))).ok, true)
    }
    const outside = await result(session.read_lot(token, { lot_id: alone.lot_id }))
    assert.strictEqual(outside.error, 'tool_not_allowed')
    for (const [method, args, path] of [
      ['ask', { subject_id: 42 }, '/subject_id'],
      ['ask', { subject_id: 'not-a-uuid' }, '/subject_id'],
      ['propose_images', { proposal: { subject_id: '' } }, '/proposal/subject_id'],
      ['propose', { proposal: { subject_id: 42 } }, '/proposal/subject_id'],
      ['propose_images', { proposal: { subject_id: 42 } }, '/proposal/subject_id'],
    ] as const) {
      const invalid = await result(session[method](token, args))
      assert.strictEqual(invalid.error, 'validation_failed')
      assert.ok(
        invalid.issues?.some((issue) => issue.path === path),
        JSON.stringify(invalid),
      )
    }
    // A proposal for a lot outside the group is refused, naming the lot rule.
    const foreign = await result(
      session.propose(token, {
        proposal: {
          schema_version: 'research/1',
          subject_id: alone.lot_id,
          summary: 'Not this session’s lot.',
          sources: [],
          relies_on: { fields: ['identity'], sources: [] },
        },
      }),
    )
    assert.strictEqual(foreign.ok, false)
    assert.strictEqual(foreign.error, 'validation_failed')
  })

  test('Start fresh requeues the exact failed preclaim generation and replays its receipt', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 3, images: 3 })
    const [job] = await stageJobs(fixture, batchId, 'research')
    const failed = await transaction(fixture.db.pool, async (client) => {
      await supersedeJobAttempts(client, job.job_id)
      const updated = await client.query<{ revision: string }>(
        `UPDATE processing_job SET current_attempt_id=NULL,state='failed',unclaimed_since=NULL,
       revision=revision+1 WHERE id=$1 RETURNING revision::text`,
        [job.job_id],
      )
      return updated.rows[0].revision
    })
    const capture = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_batch WHERE id=$1',
      [batchId],
    )
    const body = {
      expected_capture_revision: capture.rows[0].revision,
      expected_revision: failed,
      attempt_id: null,
    }
    const disabled = { ...fixture.config, channelSecret: '' }
    const unavailable = await transaction(fixture.api.pool, (client) =>
      startFreshEligibility(client, disabled, [job.job_id]),
    )
    assert.deepEqual(unavailable.get(job.job_id), {
      allowed: false,
      reason: 'processing_channel_unconfigured',
    })
    await expect(
      replaceSession(fixture.api.pool, disabled, batchId, job.job_id, randomUUID(), body),
    ).rejects.toMatchObject({
      code: 'processing_channel_unconfigured',
    })
    const eligibility = await transaction(fixture.api.pool, (client) =>
      startFreshEligibility(client, fixture.config, [job.job_id]),
    )
    assert.deepEqual(eligibility.get(job.job_id), { allowed: true })
    const key = randomUUID()
    const command = (commandKey: string) =>
      replaceSession(fixture.api.pool, fixture.config, batchId, job.job_id, commandKey, body)
    const first = await command(key)
    assert.deepEqual(first, {
      schema_version: 'bench-intake-processing-receipt/2',
      batch_id: batchId,
      job_ids: [job.job_id],
      attempt_ids: [],
    })
    assert.deepEqual(await command(key), first)
    await expect(command(randomUUID())).rejects.toMatchObject({ code: 'stale_attempt' })
    assert.strictEqual(
      (await stageJobs(fixture, batchId, 'research')).find((row) => row.job_id === job.job_id)
        ?.state,
      'unclaimed',
    )
  })

  test('a failed claim whose only lot waits on an earlier slot is recovered once the slot frees it', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    const [job] = await stageJobs(fixture, batchId, 'research')
    const attempt = job.attempt_id!
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, attempt),
      ),
    )
    const current = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [job.job_id],
    )
    await replaceSession(fixture.api.pool, fixture.config, batchId, job.job_id, randomUUID(), {
      expected_capture_revision: (await batch.read()).revision,
      expected_revision: current.rows[0].revision,
      attempt_id: attempt,
    })
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    await claimLotGroups(refusingClaims(fixture.writer.pool), fixture.config, runs, UNPACED)
    // The old slot still holds the lot: the pair's work waits, so its failure stays open.
    await claimLotGroups(fixture.writer.pool, fixture.config, runs, UNPACED)
    assert.deepEqual(
      log.records.map((record) => record.event),
      ['lot_claim_retrying'],
    )
    await transaction(fixture.runner.pool, (client) => releaseSessionSlot(client, attempt))
    await claimLotGroups(fixture.writer.pool, fixture.config, runs, UNPACED)
    assert.deepEqual(
      log.records.map((record) => [record.event, record.batch_id, record.stage]),
      [
        ['lot_claim_retrying', undefined, undefined],
        ['lot_claim_recovered', batchId, 'research'],
      ],
    )
  })

  test('saved and recovered instructions reach each claimed lot, including a held member', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const lots = await stageJobs(fixture, batchId, 'research')
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [lots[0].lot_id],
    })
    assert.strictEqual(checked.status, 202)
    for (const recover of [false, true]) {
      const instruction = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       SELECT $1,$2,NULL,coalesce(max(version),0)+1,'Keep the tray order',$3
       FROM capture_instruction WHERE batch_id=$2 AND group_id IS NULL`,
        [instruction, batchId, fixture.config.actorId],
      )
      if (recover) {
        await deliverMissingInstructions(fixture.runner.pool, fixture.config)
      }
      await deliverInstructions(fixture.api.pool, fixture.config, batchId)
      assert.strictEqual(await deliverMissingInstructions(fixture.runner.pool, fixture.config), 0)
      const destinations = [lots[0].lineage_id, ...lots.map((lot) => lot.job_id)]
      const given = await fixture.db.pool.query<{ lineage: string }>(
        `SELECT session_lineage_id AS lineage FROM agent_session_inbox
       WHERE session_lineage_id = ANY($1::uuid[]) AND payload->>'instruction_id'=$2`,
        [destinations, instruction],
      )
      assert.deepEqual(
        given.rows.map((row) => row.lineage).sort(),
        lots.map((lot) => lot.job_id).sort(),
      )
    }
    // Release a runnable member before it reads either instruction. Its replacement inherits
    // both pending versions and receives the latest version only once.
    const moved = lots[1]
    await transaction(fixture.writer.pool, (client) =>
      queueLotWork(
        client,
        fixture.config,
        batchId,
        { id: moved.job_id, subject_id: moved.lot_id, stage: 'research' },
        { requeue: true },
      ),
    )
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const replacement = (await stageJobs(fixture, batchId, 'research')).find(
      (lot) => lot.job_id === moved.job_id,
    )!
    assert.notStrictEqual(replacement.attempt_id, moved.attempt_id)
    const token = await running(fixture, replacement.attempt_id!)
    const read = await result(tools(batch).read_inbox(token, { after_seq: '0' }))
    const items = read.items!.flatMap((item) =>
      item.kind === 'instruction' && item.payload.text === 'Keep the tray order'
        ? [item.payload.instruction_id]
        : [],
    )
    assert.strictEqual(items.length, 2)
    assert.strictEqual(new Set(items).size, 2)
  })

  test('a send to a session is refused through a lot Match holds or that left it, and replays', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 3, images: 3 })
    const jobs = await stageJobs(fixture, batchId, 'research')
    const g1 = jobs[0].attempt_id!
    const [a, b, c] = jobs.map((job) => job.job_id)
    const send = (job: string, key = randomUUID(), attempt: string | null = g1) =>
      fixture.http(`/batches/${batchId}/processing/${job}/inbox`, {
        idempotency_key: key,
        text: `To the session through ${job}`,
        ...(attempt ? { attempt_id: attempt } : {}),
      })
    const replayed = randomUUID()
    const first = await send(b, replayed)
    assert.strictEqual(first.status, 200, JSON.stringify(first.value))

    const lotOf = (job: string) => jobs.find((row) => row.job_id === job)!.lot_id
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [lotOf(a), lotOf(b)],
    })
    assert.strictEqual(checked.status, 202)
    const held = await send(a)
    assert.deepEqual(
      [held.status, (held.value as { code: string }).code],
      [409, 'session_not_reading'],
    )
    // A receipt already given stays the same, for the session it was sent to only; a lot's own
    // message, not addressed to a session, waits.
    assert.deepEqual((await send(b, replayed)).value, first.value)
    const elsewhere = await send(b, replayed, randomUUID())
    assert.deepEqual(
      [elsewhere.status, (elsewhere.value as { code: string }).code],
      [409, 'idempotency_conflict'],
    )
    assert.strictEqual((await send(a, randomUUID(), null)).status, 200)
    assert.strictEqual((await send(c)).status, 200)
    assert.strictEqual((await send(c, randomUUID(), randomUUID())).status, 409)

    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [c],
    )
    await cancelProcessing(fixture.api.pool, fixture.config, batchId, c, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      attempt_id: g1,
    })
    assert.strictEqual((await send(c)).status, 409)
  })

  test('cancel takes an unclaimed lot by job and revision, and a claimed lot out of its group', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const images = await stageJobs(fixture, batchId, 'images')
    // A claimed lot of a group with peers: only its membership ends.
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [images[1].job_id],
    )
    const receipt = (await cancelProcessing(
      fixture.api.pool,
      fixture.config,
      batchId,
      images[1].job_id,
      randomUUID(),
      { expected_revision: revision.rows[0].revision, attempt_id: images[1].attempt_id! },
    )) as { attempt_ids: string[] }
    assert.deepEqual(receipt.attempt_ids, [images[1].attempt_id])
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [images[1].attempt_id],
    )
    assert.strictEqual(attempt.rows[0].state, 'queued')
    // A later Match revision goes to this lot's active Research membership only.
    const research = (await stageJobs(fixture, batchId, 'research')).find(
      (job) => job.lot_id === images[1].lot_id,
    )!
    const priorImages = await groupItems(fixture, images[1].job_id)
    const priorResearch = await groupItems(fixture, research.job_id)
    const snapshot = await batch.read()
    await transaction(fixture.writer.pool, (client) =>
      tellOutcome(client, snapshot, images[1].lot_id, 1n, 2n),
    )
    assert.deepEqual(await groupItems(fixture, images[1].job_id), priorImages)
    assert.strictEqual(
      (await groupItems(fixture, research.job_id)).length,
      priorResearch.length + 1,
    )
    // An unclaimed lot: requeued, then cancelled before any claim takes it.
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, images[2].job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         revision=revision+1 WHERE id=$1`,
        [images[2].job_id],
      )
    })
    const unclaimed = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [images[2].job_id],
    )
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: [images[2].lot_id],
    })
    assert.strictEqual(checked.status, 202)
    const key = randomUUID()
    const cancel = () =>
      cancelProcessing(fixture.api.pool, fixture.config, batchId, images[2].job_id, key, {
        expected_revision: unclaimed.rows[0].revision,
      })
    const first = await cancel()
    assert.deepEqual(first, {
      schema_version: 'bench-intake-processing-receipt/2',
      batch_id: batchId,
      job_ids: [images[2].job_id],
      attempt_ids: [],
    })
    // A retry of the same command returns the same receipt.
    assert.deepEqual(await cancel(), first)
    assert.strictEqual((await settleClear(fixture)).length, 1)
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const cancelled = (await stageJobs(fixture, batchId, 'images')).find(
      (row) => row.job_id === images[2].job_id,
    )!
    assert.strictEqual(cancelled.state, 'cancelled')
    assert.strictEqual(cancelled.attempt_id, null)
  })

  test('an active group acknowledges a later control while its earlier drawer chat stays unread', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attemptId = jobs[0].attempt_id!
    const lineageId = jobs[0].lineage_id!
    const token = await running(fixture, attemptId)
    await transaction(fixture.api.pool, (client) =>
      appendSessionInbox(client, {
        binding: fixture.config,
        lineageId,
        actorId: fixture.config.actorId,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'Earlier drawer chat' },
      }),
    )
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: jobs.map((job) => job.lot_id),
    })
    assert.strictEqual(checked.status, 202)
    await transaction(fixture.api.pool, (client) =>
      notifyGroup(client, { lineageId }, randomUUID(), {
        reason: 'Identity check holds this lot.',
        changes: [{ kind: 'match_hold', lot_id: jobs[0].lot_id }],
      }),
    )
    const session = tools(batch)
    type Read = Result & { items?: { id: string; kind: string }[]; read_token?: string }
    const read = async (receipt?: string) =>
      (await result(
        session.read_inbox(token, {
          after_seq: '0',
          ...(receipt ? { read_token: receipt } : {}),
        }),
      )) as Read
    const first = await read()
    assert.ok(first.items?.length)
    assert.ok(first.items.every((item) => item.kind === 'revision'))
    assert.deepEqual((await read()).items, first.items)
    assert.ok(first.read_token)
    assert.deepEqual((await read(first.read_token)).items, [])
    const unread = await fixture.db.pool.query(
      `SELECT 1 FROM agent_session_inbox i LEFT JOIN agent_session_cursor c ON c.session_lineage_id=i.session_lineage_id
     WHERE i.session_lineage_id=$1 AND i.kind='chat' AND i.seq > coalesce(c.acked_seq,0)`,
      [lineageId],
    )
    assert.strictEqual(unread.rowCount, 1)
  })
})
