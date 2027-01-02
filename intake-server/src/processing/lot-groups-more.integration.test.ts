import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'

import {
  validate,
  type AgentSessionListDto,
  type ProcessingSnapshotDto,
  type SessionHistoryDto,
} from '@invimport/contracts'

import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { selectSessionsAwaitingSlot } from '#/agents/session/session-starts.repository.ts'
import { startableSessions } from '#/agents/session/session-starts.service.ts'
import { startRules } from '#/agents/session/start-rules.ts'
import { claimSessionSlot, releaseSessionSlot } from '#/agents/session/slots.service.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'

import { syntheticTurn } from '#/agents/session/synthetic-turn.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { settlePendingSearches } from '#/processing/match/settle.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'

import { claimGroupLots } from '#/agents/session/group/group-turn.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'

import {
  claimLotWork,
  finishLotWork,
  finishedIn,
  settleFailedGroup,
} from '#/processing/lot-work.service.ts'
import { captureLogs } from '#test/support/logs.ts'

import {
  groupItems,
  settleClear,
  anchorOf,
  moveOn,
  sessionList,
  assertPagesShowRows,
  laterSession,
  claimedResearchAtCapacity,
  refusingClaims,
  lotLeavingDuringSharedPreview,
} from '#test/support/lot-groups.ts'
import { stageJobs, groupBatch, requeueLot } from '#test/support/lot-jobs.ts'
import { tools, result, type Result } from '#test/support/stage-outputs.ts'

useSystemClock()

describe('lot-groups', () => {
  test('a lot leaving during shared photo preview 2 lets its peer publish in the original attempt', async (t) => {
    await lotLeavingDuringSharedPreview(t, 2)
  })

  test('a claim groups a stage’s lots up to the sealed cap, one session and slot for the group', async (t) => {
    const batch = await groupBatch(t, { research: 2, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    assert.strictEqual(research.length, 3)
    // The two oldest share one group; the third waits for the next claim, which takes it alone.
    const attempts = new Set(research.map((row) => row.attempt_id))
    assert.strictEqual(attempts.size, 2)
    const sizes = [...attempts].map((id) => research.filter((row) => row.attempt_id === id).length)
    const pair = [...attempts].find(
      (id) => research.filter((row) => row.attempt_id === id).length === 2,
    )!
    const group = await transaction(fixture.db.pool, (client) => lotGroupOf(client, pair!))
    assert.strictEqual(group?.lotsPerSession, 2)
    // A claim that finds one lot is a group of one.
    const single = research.find((row) => row.attempt_id !== pair)!
    assert.ok(single.lineage_id)
    assert.deepEqual(sizes.sort(), [1, 2])
    // Images takes all three in one group under its cap of 8.
    const images = await stageJobs(fixture, batchId, 'images')
    assert.strictEqual(new Set(images.map((row) => row.attempt_id)).size, 1)
    // Each lot's input names its group, and is the lot's own.
    const inputs = await fixture.db.pool.query<{
      group: { lot_ids: string[]; lots_per_session: number }
      subject: string
    }>(
      `SELECT convert_from(i.manifest_bytes,'UTF8')::jsonb->'group' AS group,
       convert_from(i.manifest_bytes,'UTF8')::jsonb->>'subject_id' AS subject
     FROM processing_attempt_lot m JOIN processing_input i ON i.id=m.input_id
     WHERE m.attempt_id=$1`,
      [images[0].attempt_id],
    )
    assert.strictEqual(inputs.rows.length, 3)
    for (const row of inputs.rows) {
      assert.strictEqual(row.group.lots_per_session, 8)
      assert.deepEqual([...row.group.lot_ids].sort(), images.map((job) => job.lot_id).sort())
    }
    assert.deepEqual(
      inputs.rows.map((row) => row.subject).sort(),
      images.map((job) => job.lot_id).sort(),
    )
    // A group's session runs on its own lineage and takes one slot for all its lots.
    const turn = await runSessionTurn(
      batch.deps,
      images[0].attempt_id!,
      new AbortController().signal,
    )
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const slots = await fixture.db.pool.query<{ claimed: number }>(
      'SELECT count(*)::int AS claimed FROM agent_slot WHERE attempt_id=$1',
      [images[0].attempt_id],
    )
    assert.strictEqual(slots.rows[0].claimed, 0)
  })

  test('an earlier session still holding a slot is carried under its row, past the bound', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 1 })
    const images = await stageJobs(fixture, batchId, 'images')
    const first = images[0].attempt_id!
    const job = images[0].job_id
    // Cancelled, its turn's child hasn't exited, so it still holds its slot.
    await running(fixture, first)
    await transaction(fixture.runner.pool, (client) =>
      claimSessionSlot(client, fixture.config, first),
    )
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      first,
    ])
    let newest = first
    for (let index = 1; index <= 22; index += 1) {
      newest = await laterSession(
        fixture,
        first,
        1 + index,
        index < 22 ? 'cancelled' : 'queued',
        index,
      )
    }
    await fixture.db.pool.query('UPDATE processing_job SET current_attempt_id=$1 WHERE id=$2', [
      newest,
      job,
    ])

    const list = await sessionList(fixture)
    assert.strictEqual(list.totals.slots_in_use, 1)
    const row = list.sessions.find((item) => item.attempt_id === newest)!
    assert.strictEqual(row.job_id, job)
    assert.strictEqual(row.earlier_attempt_count, 22)
    assert.strictEqual(row.earlier_attempts.length, 21)
    const held = row.earlier_attempts.at(-1)!
    assert.deepEqual([held.attempt_id, held.job_id, held.occupies_slot], [first, job, true])
    assert.ok(row.earlier_attempts.slice(0, -1).every((attempt) => !attempt.occupies_slot))
    await assertPagesShowRows(fixture, batchId, list)
  })

  test('drawer chat waits while Match holds every lot, then arrives when one lot clears', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attemptId = jobs[0].attempt_id!
    const lineageId = jobs[0].lineage_id!
    const sessionState = async () => {
      const state = await fixture.db.pool.query(
        'SELECT session_state FROM agent_session WHERE attempt_id=$1',
        [attemptId],
      )
      return state.rows[0].session_state
    }
    await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    const parked = await sessionState()
    assert.ok(['finished', 'waiting_input'].includes(parked))
    const checked = await fixture.http(`/batches/${batchId}/match/checks`, {
      lot_ids: jobs.map((job) => job.lot_id),
    })
    assert.strictEqual(checked.status, 202)
    await transaction(fixture.api.pool, (client) =>
      appendSessionInbox(client, {
        binding: fixture.config,
        lineageId,
        actorId: fixture.config.actorId,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'How is the tray going?' },
      }),
    )
    await wakePendingSessions(fixture.db.pool, fixture.config)
    assert.strictEqual(await sessionState(), parked)
    const settled = await settleClear(fixture)
    assert.strictEqual(settled.length, 1)
    await wakePendingSessions(fixture.db.pool, fixture.config)
    assert.strictEqual(await sessionState(), 'queued')
    const token = await running(fixture, attemptId)
    const inbox = await result(tools(batch).read_inbox(token, { after_seq: '0' }))
    assert.ok(
      inbox.items?.some(
        (item: { kind: string; payload: unknown }) =>
          item.kind === 'chat' &&
          (item.payload as { text: string }).text === 'How is the tray going?',
      ),
    )
  })

  test('a synthetic group turn publishes for every lot, and a lot’s item reaches it with its lot', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    assert.strictEqual(new Set(research.map((row) => row.attempt_id)).size, 1)
    const attemptId = research[0].attempt_id!
    const turn = await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const subjects = await fixture.db.pool.query<{ subject: string; kind: string }>(
      `SELECT convert_from(value_bytes,'UTF8')::jsonb->>'subject_id' AS subject,
       convert_from(value_bytes,'UTF8')::jsonb->>'schema_version' AS kind
     FROM processing_proposal WHERE attempt_id=$1`,
      [attemptId],
    )
    assert.deepEqual(
      [...new Set(subjects.rows.map((row) => row.subject))].sort(),
      research.map((row) => row.lot_id).sort(),
    )
    // Each lot's question is the lot's own job's, whichever lot anchors the attempt.
    const questions = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_question WHERE attempt_id=$1 ORDER BY job_id',
      [attemptId],
    )
    assert.deepEqual(
      questions.rows.map((row) => row.job_id),
      research.map((row) => row.job_id).sort(),
    )
    // Chat for one lot goes to that lot's own lineage and wakes the group's session.
    await transaction(fixture.api.pool, (client) =>
      appendSessionInbox(client, {
        binding: fixture.config,
        lineageId: research[1].job_id,
        actorId: fixture.config.actorId,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'Check the second lot again.' },
      }),
    )
    // Two lots' items with the same sequence are two entries on every page that shows both.
    const chat = (lineageId: string, text: string) =>
      transaction(fixture.api.pool, (client) =>
        appendSessionInbox(client, {
          binding: fixture.config,
          lineageId,
          actorId: fixture.config.actorId,
          idempotencyKey: randomUUID(),
          kind: 'chat',
          payload: { text },
        }),
      )
    const nextSeq = async (lineageId: string) =>
      Number(
        (
          await fixture.db.pool.query<{ seq: string }>(
            'SELECT coalesce(max(seq),0)::text AS seq FROM agent_session_inbox WHERE session_lineage_id=$1',
            [lineageId],
          )
        ).rows[0].seq,
      ) + 1
    const [first, second] = [research[0].job_id, research[1].job_id]
    while ((await nextSeq(first)) !== (await nextSeq(second))) {
      const behind = (await nextSeq(first)) < (await nextSeq(second)) ? first : second
      await chat(behind, 'Catching up.')
    }
    await chat(first, 'Same number, first lot.')
    await chat(second, 'Same number, second lot.')
    for (const job of research) {
      const page = (await fixture.http(`/batches/${batchId}/processing/${job.job_id}/history`))
        .value as SessionHistoryDto
      const ids = page.entries.map((entry) => entry.id)
      assert.strictEqual(new Set(ids).size, ids.length, `page of ${job.job_id}`)
      const texts = page.entries.flatMap((entry) =>
        entry.details.kind === 'chat' ? [entry.details.text] : [],
      )
      assert.ok(
        texts.includes('Same number, first lot.') && texts.includes('Same number, second lot.'),
      )
    }
    // Every lot's page shows the session's items, whichever lot's lineage holds them.
    for (const job of research) {
      const page = (await fixture.http(`/batches/${batchId}/processing/${job.job_id}/history`))
        .value as SessionHistoryDto
      assert.strictEqual(page.session.current_attempt_id, attemptId)
      assert.ok(
        page.entries.some(
          (entry) =>
            entry.details.kind === 'chat' && entry.details.text === 'Check the second lot again.',
        ),
        `page of ${job.job_id}`,
      )
    }
    await wakePendingSessions(fixture.db.pool, fixture.config)
    const state = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [attemptId],
    )
    assert.strictEqual(state.rows[0].session_state, 'queued')
    const resumed = await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(resumed), resumed)
    // The reply names the chat, and the lot's own cursor moved past it.
    const cursor = await fixture.db.pool.query<{ acked_seq: string }>(
      'SELECT acked_seq::text FROM agent_session_cursor WHERE session_lineage_id=$1',
      [research[1].job_id],
    )
    const newest = await fixture.db.pool.query<{ seq: string }>(
      'SELECT max(seq)::text AS seq FROM agent_session_inbox WHERE session_lineage_id=$1',
      [research[1].job_id],
    )
    assert.strictEqual(cursor.rows[0].acked_seq, newest.rows[0].seq)
  })

  test('lots claimed again one by one leave each group a row whose lot opens that session', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const g1 = images[0].attempt_id!
    await running(fixture, g1)
    await transaction(fixture.runner.pool, (client) => claimSessionSlot(client, fixture.config, g1))
    // The running group's anchor lot moves on, then a second lot does, each into a group of its own.
    const a = await anchorOf(fixture, g1)
    const [g2] = await moveOn(fixture, batchId, [a])
    const b = images.find((job) => job.job_id !== a)!.job_id
    const [g3] = await moveOn(fixture, batchId, [b])
    const c = images.find((job) => job.job_id !== a && job.job_id !== b)!.job_id

    const list = await sessionList(fixture)
    const rows = list.sessions.filter((row) => row.stage === 'images')
    assert.deepEqual(
      rows.map((row) => [row.attempt_id, row.job_id]).sort(),
      [
        [g1, c],
        [g2, a],
        [g3, b],
      ].sort(),
    )
    assert.strictEqual(new Set(list.sessions.map((row) => row.job_id)).size, list.sessions.length)
    assert.strictEqual(list.counts.all, list.sessions.length)
    assert.strictEqual(
      list.batches.find((batch) => batch.batch_id === batchId)!.sessions,
      list.sessions.length,
    )
    assert.ok(rows.every((row) => row.earlier_attempt_count === 0))
    await assertPagesShowRows(fixture, batchId, list)
    // The group still runs in its slot: one Working row, one slot in use.
    const working = await sessionList(fixture, 'working')
    assert.deepEqual(
      working.sessions.map((row) => row.attempt_id),
      [g1],
    )
    assert.strictEqual(working.counts.working, 1)
    assert.strictEqual(working.totals.slots_in_use, 1)
    // b's item after it left g1 is on b's page only, not on c's, which still shows g1.
    await transaction(fixture.api.pool, (client) =>
      appendSessionInbox(client, {
        binding: fixture.config,
        lineageId: b,
        actorId: fixture.config.actorId,
        idempotencyKey: randomUUID(),
        kind: 'chat',
        payload: { text: 'Only for the second group.' },
      }),
    )
    const chatted = async (jobId: string) =>
      (
        (await fixture.http(`/batches/${batchId}/processing/${jobId}/history`))
          .value as SessionHistoryDto
      ).entries.some(
        (entry) =>
          entry.details.kind === 'chat' && entry.details.text === 'Only for the second group.',
      )
    assert.strictEqual(await chatted(b), true)
    assert.strictEqual(await chatted(c), false)
  })

  test('an unstarted member keeps its session for a new decision even when its missing sibling exceeds capacity', async (t) => {
    const { batch, lot } = await claimedResearchAtCapacity(t)
    const { fixture, batchId } = batch
    const check = await fixture.http(`/batches/${batchId}/match/checks`, { lot_ids: [lot.lot_id] })
    assert.strictEqual(check.status, 202)
    const settled = await settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      async (request) => ({
        schema_version: 'bench-intake-match-result/1',
        lot_id: request.lot_id,
        generation: request.generation,
        target_context_id: fixture.config.targetContextId,
        searched: 'remote',
        keys: request.keys,
        notes: [],
        verdict: 'possible',
        candidates: [
          {
            kind: 'part',
            part: { pk: '29', name: 'Possible crystal', has_image: true },
            verdict: 'possible',
            matched_by: [{ key: { kind: 'ipn', ipn: 'XTAL-16' }, reason: 'ipn' }],
            missing: [],
            parameters_known: true,
            stock: [],
          },
        ],
      }),
    )
    assert.deepEqual(settled, ['question'])
    const match = await fixture.http(`/batches/${batchId}/match`)
    const question = match.value.questions.find(
      (item: { lot_id: string; state: string }) =>
        item.lot_id === lot.lot_id && item.state === 'open',
    )
    assert.ok(question)
    const answered = await fixture.http(
      `/batches/${batchId}/match/questions/${question.id}/answers`,
      {
        expected_question_revision: question.revision,
        steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'new_part' } }],
      },
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const kept = (await stageJobs(fixture, batchId, 'research')).find(
      (row) => row.job_id === lot.job_id,
    )!
    assert.ok(kept.attempt_id)
    assert.strictEqual(kept.attempt_id, lot.attempt_id)
    assert.strictEqual(
      (await stageJobs(fixture, batchId, 'images')).some((row) => row.lot_id === lot.lot_id),
      false,
    )
    await runSessionTurn(batch.deps, kept.attempt_id, new AbortController().signal)
    assert.ok(
      await transaction(fixture.db.pool, (client) =>
        finishedIn(client, kept.attempt_id!, lot.lot_id),
      ),
    )
  })

  test('a group whose anchor lot was cancelled is routed through a lot still in it', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const g1 = images[0].attempt_id!
    const a = await anchorOf(fixture, g1)
    const revision = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM processing_job WHERE id=$1',
      [a],
    )
    await cancelProcessing(fixture.api.pool, fixture.config, batchId, a, randomUUID(), {
      expected_revision: revision.rows[0].revision,
      attempt_id: g1,
    })

    const list = await sessionList(fixture)
    const row = list.sessions.find((session) => session.attempt_id === g1)!
    assert.notStrictEqual(row.job_id, a)
    assert.strictEqual(row.lots?.find((lot) => lot.job_id === row.job_id)?.membership, 'active')
    await assertPagesShowRows(fixture, batchId, list)
  })

  test('a member released after read_inbox does not fail peers when its publication is refused', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attempt = jobs[0].attempt_id!
    let released: string | undefined
    let readInbox = false
    const state = await runSessionTurn(
      {
        ...batch.deps,
        drivers: {
          'synthetic-session/1': async (turn, context) => {
            await withClients(async (open) => {
              const client = await open(turn.toolUrl, turn.capability)
              await syntheticTurn(turn, context, async (name, args) => {
                if (name === 'read_inbox') {
                  readInbox = true
                }
                if (name === 'propose' && !released) {
                  assert.ok(readInbox)
                  const proposal = args.proposal as { subject_id: string }
                  const job = jobs.find((item) => item.lot_id === proposal.subject_id)!
                  const current = await fixture.db.pool.query<{ revision: string }>(
                    'SELECT revision::text FROM processing_job WHERE id=$1',
                    [job.job_id],
                  )
                  await replaceSession(
                    fixture.api.pool,
                    fixture.config,
                    batchId,
                    job.job_id,
                    randomUUID(),
                    {
                      expected_capture_revision: (await batch.read()).revision,
                      expected_revision: current.rows[0].revision,
                      attempt_id: attempt,
                    },
                  )
                  released = job.lot_id
                }
                return await call(client, name, args)
              })
            })
          },
        },
      },
      attempt,
      new AbortController().signal,
    )
    assert.ok(released)
    assert.ok(['queued', 'waiting_input', 'finished'].includes(state), state)
    for (const peer of jobs.filter((item) => item.lot_id !== released)) {
      assert.ok(
        await transaction(fixture.db.pool, (client) => finishedIn(client, attempt, peer.lot_id)),
      )
    }
  })

  test('a group failure keeps a peer with current output ready and retries the unfinished lot', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attemptId = jobs[0].attempt_id!
    await runSessionTurn(batch.deps, attemptId, new AbortController().signal)
    // One lot's output went stale. The failed turn has already projected Failed to all three.
    await transaction(fixture.db.pool, async (client) => {
      const lost = await client.query(
        `INSERT INTO processing_proposal_stale(proposal_id,reason)
       SELECT id,'source_superseded' FROM processing_proposal
       WHERE attempt_id=$1 AND processing_proposal_job(id)=$2 ON CONFLICT DO NOTHING`,
        [attemptId, jobs[0].job_id],
      )
      assert.ok(lost.rowCount)
      await client.query("UPDATE processing_job SET state='failed' WHERE current_attempt_id=$1", [
        attemptId,
      ])
      await client.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [attemptId])
      await client.query("UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1", [
        attemptId,
      ])
    })
    await transaction(fixture.writer.pool, (client) =>
      settleFailedGroup(client, fixture.config, attemptId),
    )
    const after = await stageJobs(fixture, batchId, 'research')
    assert.strictEqual(after.find((row) => row.job_id === jobs[0].job_id)?.state, 'unclaimed')
    assert.ok(
      after
        .filter((row) => row.job_id !== jobs[0].job_id)
        .every((row) => row.state === 'ready' && row.membership === 'finished'),
    )
  })

  test('at concurrency one a queued group with only a stale pin waits for no slot, though its claim still repairs it', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const stale = jobs[0]
    const queue = async () => {
      const sessions = await startableSessions(fixture.runner.pool, fixture.config)
      const [slots] = await transaction(fixture.runner.pool, (client) =>
        selectSessionsAwaitingSlot(client, startRules(fixture.config)),
      )
      return { read: sessions.map((session) => session.attemptId), waiting: slots.waiting }
    }
    const before = await queue()
    await fixture.db.pool.query(
      `UPDATE capture_evidence_observation SET revision=revision+1,
         readings=jsonb_set(readings, '{markings}', '["corrected"]') WHERE id IN
       (SELECT evidence_observation_id FROM capture_lot_evidence_observation WHERE lot_id=$1)`,
      [stale.lot_id],
    )
    const after = await queue()
    assert.include(after.read, stale.attempt_id)
    // Its Images group pins the same identity.
    assert.strictEqual(after.waiting, before.waiting - 2)
  })

  test('a history pinned to a session shows that session after its lot has moved on', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const g1 = jobs[0].attempt_id!
    const lot = jobs[0].job_id
    await runSessionTurn(batch.deps, g1, new AbortController().signal)
    const chat = (text: string) =>
      fixture.http(`/batches/${batchId}/processing/${lot}/inbox`, {
        idempotency_key: randomUUID(),
        text,
        attempt_id: g1,
      })
    assert.strictEqual((await chat('While in the first session.')).status, 200)
    await requeueLot(fixture, batchId, lot)
    assert.strictEqual((await chat('While waiting for the next.')).status, 409)
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const g2 = (await stageJobs(fixture, batchId, 'research')).find(
      (row) => row.job_id === lot,
    )!.attempt_id!
    assert.notStrictEqual(g2, g1)

    const read = async (attempt?: string) =>
      fixture.http(
        `/batches/${batchId}/processing/${lot}/history${attempt ? `?attempt_id=${attempt}` : ''}`,
      )
    const latest = (await read()).value as SessionHistoryDto
    assert.strictEqual(latest.session.current_attempt_id, g2)
    const pinned = (await read(g1)).value as SessionHistoryDto
    assert.strictEqual(pinned.session.current_attempt_id, g1)
    const chats = pinned.entries.flatMap((entry) =>
      entry.details.kind === 'chat' ? [entry.details.text] : [],
    )
    assert.deepEqual(chats, ['While in the first session.'])
    const outbox = pinned.entries.filter((entry) => entry.id.startsWith('outbox:'))
    assert.ok(outbox.length > 0)
    assert.ok(outbox.every((entry) => entry.id.startsWith(`outbox:${g1}:`)))
    // What was sent to the first session is never given to the one that claimed the lot next.
    const next = (await read(g2)).value as SessionHistoryDto
    assert.ok(next.entries.every((entry) => entry.details.kind !== 'chat'))
    assert.strictEqual((await read(randomUUID())).status, 404)
  })

  test('a group that every lot left folds under the next session its anchor lot anchors', async (t) => {
    const { fixture, batchId } = await groupBatch(t, { research: 5, images: 8 })
    const images = await stageJobs(fixture, batchId, 'images')
    const first = images[0].attempt_id!
    const anchor = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_attempt WHERE id=$1',
      [first],
    )
    const anchorJob = anchor.rows[0].job_id
    // The anchor lot leaves first, so the next claim takes it first and it anchors the next group.
    const leave = (jobIds: string[]) =>
      transaction(fixture.writer.pool, async (client) => {
        for (const jobId of jobIds) {
          await supersedeJobAttempts(client, jobId)
          await client.query(
            `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed',
             unclaimed_since=clock_timestamp(), revision=revision+1 WHERE id=$1`,
            [jobId],
          )
        }
      })
    await leave([anchorJob])
    await leave(images.map((job) => job.job_id).filter((jobId) => jobId !== anchorJob))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const next = (await stageJobs(fixture, batchId, 'images'))[0].attempt_id!
    assert.notStrictEqual(next, first)

    const list = (await fixture.http('/agent-sessions?filter=all')).value as AgentSessionListDto
    const rows = list.sessions.filter((row) => row.stage === 'images')
    assert.deepEqual(
      rows.map((row) => [row.attempt_id, row.job_id]),
      [[next, anchorJob]],
    )
    assert.strictEqual(rows[0].earlier_attempt_count, 1)
    assert.deepEqual(
      rows[0].earlier_attempts.map((attempt) => attempt.attempt_id),
      [first],
    )
  })

  test('a group whose anchor lot leaves keeps its own row, opened by a lot still in it', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const images = await stageJobs(fixture, batchId, 'images')
    const attemptId = images[0].attempt_id!
    const anchor = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_attempt WHERE id=$1',
      [attemptId],
    )
    const anchorJob = images.find((job) => job.job_id === anchor.rows[0].job_id)!
    // The anchor lot leaves, as after a relink, and a later claim gives it a group of its own.
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, anchorJob.job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         revision=revision+1 WHERE id=$1`,
        [anchorJob.job_id],
      )
    })
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const reclaimed = (await stageJobs(fixture, batchId, 'images')).find(
      (job) => job.job_id === anchorJob.job_id,
    )!
    assert.notStrictEqual(reclaimed.attempt_id, attemptId)

    const list = (await fixture.http('/agent-sessions?filter=all')).value as AgentSessionListDto
    const rows = list.sessions.filter((row) => row.stage === 'images')
    assert.deepEqual(
      rows.map((row) => row.attempt_id).sort(),
      [attemptId, reclaimed.attempt_id].sort(),
    )
    const first = rows.find((row) => row.attempt_id === attemptId)!
    // The first group's row opens a lot it still serves, whose current attempt it is.
    assert.notStrictEqual(first.job_id, anchorJob.job_id)
    assert.strictEqual(first.latest_on_job, true)
    assert.strictEqual(
      first.lots?.find((lot) => lot.job_id === anchorJob.job_id)?.membership,
      'released',
    )
    assert.strictEqual(first.earlier_attempt_count, 0)
    // The new group's row doesn't fold the first group, which still has its own row.
    assert.strictEqual(
      rows.find((row) => row.attempt_id === reclaimed.attempt_id)?.earlier_attempt_count,
      0,
    )
    assert.strictEqual(list.counts.all, list.sessions.length)
  })

  test('a cancelled non-anchor lot restarts while peers run, and waits if the old group has emptied', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 1 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attempt = jobs[0].attempt_id!
    const anchor = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_attempt WHERE id=$1',
      [attempt],
    )
    const [a, b] = jobs.filter((row) => row.job_id !== anchor.rows[0].job_id)
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, attempt),
      ),
    )
    const revision = async (job: string) =>
      (
        await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM processing_job WHERE id=$1',
          [job],
        )
      ).rows[0].revision
    const cancel = async (job: string) =>
      cancelProcessing(fixture.api.pool, fixture.config, batchId, job, randomUUID(), {
        attempt_id: attempt,
        expected_revision: await revision(job),
      })
    const restart = async (job: string) => {
      const allowed = await transaction(fixture.api.pool, (client) =>
        startFreshEligibility(client, fixture.config, [job]),
      )
      assert.deepEqual(allowed.get(job), { allowed: true, settings_revision: null })
      await replaceSession(fixture.api.pool, fixture.config, batchId, job, randomUUID(), {
        attempt_id: attempt,
        expected_revision: await revision(job),
        expected_capture_revision: (await batch.read()).revision,
      })
      await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
      return (await stageJobs(fixture, batchId, 'research')).find((row) => row.job_id === job)!
    }
    await cancel(a.job_id)
    const moved = await restart(a.job_id)
    assert.ok(moved.attempt_id && moved.attempt_id !== attempt)
    await cancel(anchor.rows[0].job_id)
    await cancel(b.job_id)
    assert.strictEqual((await restart(b.job_id)).state, 'unclaimed')
    await transaction(fixture.runner.pool, (client) => releaseSessionSlot(client, attempt))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    assert.ok(
      (await stageJobs(fixture, batchId, 'research')).find((row) => row.job_id === b.job_id)
        ?.attempt_id,
    )
  })

  test('a failed group requeues its unfinished lots once, and a second failure leaves them Failed', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const fail = async (attemptId: string) => {
      await fixture.db.pool.query("UPDATE processing_attempt SET state='failed' WHERE id=$1", [
        attemptId,
      ])
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='failed' WHERE attempt_id=$1",
        [attemptId],
      )
    }
    const first = (await stageJobs(fixture, batchId, 'research'))[0].attempt_id!
    assert.ok(
      await transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, first),
      ),
    )
    await fail(first)
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const waiting = await stageJobs(fixture, batchId, 'research')
    assert.ok(waiting.every((row) => row.state === 'unclaimed' && row.attempt_id === null))
    await transaction(fixture.runner.pool, (client) => releaseSessionSlot(client, first))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const again = await stageJobs(fixture, batchId, 'research')
    assert.ok(again.every((row) => row.state === 'queued' && row.attempt_id !== first))
    const second = again[0].attempt_id!
    await fail(second)
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const settled = await stageJobs(fixture, batchId, 'research')
    // Failed twice in a row: no third session; Start fresh moves each on.
    assert.ok(settled.every((row) => row.attempt_id === second))
    const memberships = await fixture.db.pool.query<{ state: string }>(
      'SELECT DISTINCT state FROM processing_attempt_lot WHERE attempt_id=$1',
      [second],
    )
    assert.deepEqual(
      memberships.rows.map((row) => row.state),
      ['failed'],
    )
  })

  test('a fresh group turn whose lot leaves before the send is put back and opens without it', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const attemptId = jobs[0].attempt_id!
    const departed = jobs.find((job) => job.attempt_id === attemptId && job !== jobs[0])!
    const openings: string[][] = []
    let sent = 0
    const deps = {
      ...batch.deps,
      drivers: {
        'synthetic-session/1': async (
          turn: { text: string },
          context: { sendGate?: (send: () => Promise<void>) => Promise<void> },
        ) => {
          openings.push((JSON.parse(turn.text) as { lots: string[] }).lots)
          // As Match does when its outcome skips the stage, while the turn waits for a peer.
          if (openings.length === 1) {
            await transaction(fixture.writer.pool, (client) =>
              finishLotWork(client, departed.job_id),
            )
          }
          await context.sendGate!(async () => void sent++)
        },
      },
    }
    assert.strictEqual(
      await runSessionTurn(deps as never, attemptId, new AbortController().signal),
      'queued',
    )
    assert.ok(openings[0].includes(departed.lot_id))
    assert.strictEqual(sent, 0)
    // Claimed again, the opening names only the lots still in the group.
    await runSessionTurn(deps as never, attemptId, new AbortController().signal)
    assert.strictEqual(sent, 1)
    assert.ok(
      openings[1].length > 0 && !openings[1].includes(departed.lot_id),
      JSON.stringify(openings),
    )
  })

  test('the Processing read says which lot Match took out of a running group', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const [left, ...others] = await stageJobs(fixture, batchId, 'research')
    const stays = others.find((job) => job.attempt_id === left.attempt_id)!
    await running(fixture, left.attempt_id!)
    await transaction(fixture.writer.pool, (client) => finishLotWork(client, left.job_id))

    const read = await fixture.http(`/batches/${batchId}/processing`)
    validate('ProcessingSnapshot', read.value)
    const jobs = new Map((read.value as ProcessingSnapshotDto).jobs.map((job) => [job.id, job]))
    // Both still read with the group's running session; only the standing tells them apart.
    for (const { job_id } of [left, stays]) {
      assert.strictEqual(jobs.get(job_id)?.session_state, 'running')
      assert.strictEqual(jobs.get(job_id)?.attempt_id, left.attempt_id)
    }
    assert.strictEqual(jobs.get(left.job_id)?.continuation?.lot?.standing, 'departed')
    assert.isUndefined(jobs.get(stays.job_id)?.continuation?.lot)
  })

  test('a parked unfinished member can be cancelled independently of its finished group turn', async (t) => {
    const batch = await groupBatch(t, { research: 3, images: 3 })
    const { fixture, batchId } = batch
    const [lot, peer] = await stageJobs(fixture, batchId, 'research')
    const state = await runSessionTurn(
      {
        ...batch.deps,
        drivers: {
          'synthetic-session/1': async () => {
            const check = await fixture.http(`/batches/${batchId}/match/checks`, {
              lot_ids: [lot.lot_id],
            })
            assert.strictEqual(check.status, 202)
          },
        },
      },
      lot.attempt_id!,
      new AbortController().signal,
    )
    assert.strictEqual(state, 'finished')
    const current = await fixture.db.pool.query<{ revision: string; state: string }>(
      'SELECT revision::text,state FROM processing_job WHERE id=$1',
      [lot.job_id],
    )
    assert.strictEqual(current.rows[0].state, 'waiting_for_user')
    // The lot waits for its search, not for the operator: its stage counts it behind Match's hold.
    const header = (
      await headerWork(fixture.db.pool, fixture.config as unknown as HeaderReadConfig, batchId)
    ).batch_steps.find((entry) => entry.batch_id === batchId)
    assert.strictEqual(header?.steps.research.waiting, 0)
    assert.ok((header?.steps.research.queued ?? 0) >= 1, JSON.stringify(header?.steps.research))
    const cancelled = await fixture.http(
      `/batches/${batchId}/processing/${lot.job_id}/cancellation`,
      {
        expected_revision: current.rows[0].revision,
        attempt_id: lot.attempt_id!,
      },
    )
    assert.strictEqual(cancelled.status, 200, JSON.stringify(cancelled.value))
    const jobs = await stageJobs(fixture, batchId, 'research')
    assert.strictEqual(jobs.find((row) => row.job_id === lot.job_id)?.membership, 'cancelled')
    assert.strictEqual(jobs.find((row) => row.job_id === peer.job_id)?.membership, 'active')
  })

  test('read_inbox in a group redelivers after a lost response and acknowledges only what it gave', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    const attemptId = research[0].attempt_id!
    const session = tools(batch)
    const token = await running(fixture, attemptId)
    const chat = (lineageId: string, text: string) =>
      transaction(fixture.api.pool, (client) =>
        appendSessionInbox(client, {
          binding: fixture.config,
          lineageId,
          actorId: fixture.config.actorId,
          idempotencyKey: randomUUID(),
          kind: 'chat',
          payload: { text },
        }),
      )
    await chat(research[0].job_id, 'first lot')
    await chat(research[1].job_id, 'second lot')
    type Read = Result & {
      items?: { id: string; seq: string; lot_id?: string }[]
      read_token?: string
    }
    const first = (await result(session.read_inbox(token, { after_seq: '0' }))) as Read
    const firstChats = first.items!.filter((item) => item.lot_id)
    assert.deepEqual(
      firstChats.map((item) => item.lot_id).sort(),
      [research[0].lot_id, research[1].lot_id].sort(),
    )
    // The response was lost: a read without its token gives the same items again, and a sequence
    // acknowledges nothing.
    const given = first.items!.at(-1)!.seq
    const again = (await result(session.read_inbox(token, { after_seq: given }))) as Read
    assert.deepEqual(
      again.items!.map((item) => item.id),
      first.items!.map((item) => item.id),
    )
    // Lot A leaves the group before the next read acknowledges: its item stays pending for A's
    // next session, while B's is acknowledged.
    await transaction(fixture.writer.pool, (client) =>
      supersedeJobAttempts(client, research[0].job_id),
    )
    await result(session.read_inbox(token, { after_seq: '0', read_token: again.read_token }))
    const cursors = await fixture.db.pool.query<{ lineage: string; acked: string }>(
      `SELECT session_lineage_id AS lineage, acked_seq::text AS acked FROM agent_session_cursor
     WHERE session_lineage_id = ANY($1::uuid[])`,
      [[research[0].job_id, research[1].job_id]],
    )
    const acked = new Map(cursors.rows.map((row) => [row.lineage, row.acked]))
    assert.strictEqual(acked.get(research[0].job_id) ?? '0', '0')
    assert.notStrictEqual(acked.get(research[1].job_id) ?? '0', '0')
    // A forged token naming more than a read gave is refused.
    const forged = Buffer.from(
      JSON.stringify({ attempt_id: attemptId, given: { [research[1].job_id]: '99' }, mac: 'x' }),
    ).toString('base64url')
    const refused = await result(session.read_inbox(token, { after_seq: '0', read_token: forged }))
    assert.strictEqual(refused.ok, false)
  })

  test('a released lot leaves its group, the group is told and goes on, and the lot is claimed again', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const images = await stageJobs(fixture, batchId, 'images')
    const attemptId = images[0].attempt_id!
    const lineageId = images[0].lineage_id!
    // A relink of lot A requeues its Images: A is released, B and C stay.
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, images[0].job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         revision=revision+1 WHERE id=$1`,
        [images[0].job_id],
      )
    })
    const after = await stageJobs(fixture, batchId, 'images')
    const released = after.find((row) => row.job_id === images[0].job_id)!
    assert.strictEqual(released.state, 'unclaimed')
    const attempt = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [attemptId],
    )
    assert.strictEqual(attempt.rows[0].state, 'queued')
    const membership = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
      [attemptId, images[0].job_id],
    )
    assert.strictEqual(membership.rows[0].state, 'released')
    const told = await groupItems(fixture, lineageId)
    assert.deepEqual(told.at(-1)?.changes, [
      { kind: 'lot_left', lot_id: images[0].lot_id, why: 'released' },
    ])
    // The released lot joins a later group of its own.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const claimed = (await stageJobs(fixture, batchId, 'images')).find(
      (row) => row.job_id === images[0].job_id,
    )!
    assert.strictEqual(claimed.state, 'queued')
    assert.notStrictEqual(claimed.attempt_id, attemptId)
    assert.notStrictEqual(claimed.lineage_id, lineageId)
  })

  test('a claim that fails once is recovered when that pair next claims, and not before', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const [first] = await stageJobs(fixture, batchId, 'images')
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, first.job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         revision=revision+1 WHERE id=$1`,
        [first.job_id],
      )
    })
    const log = captureLogs(t)
    const runs = lotClaimRuns()
    const refusing = refusingClaims(fixture.writer.pool)
    await claimLotGroups(refusing, fixture.config, runs, UNPACED)
    await claimLotGroups(refusing, fixture.config, runs, UNPACED)
    await claimLotGroups(fixture.writer.pool, fixture.config, runs, UNPACED)
    await claimLotGroups(fixture.writer.pool, fixture.config, runs, UNPACED)
    assert.deepEqual(
      log.records.map((record) => [record.event, record.batch_id, record.stage]),
      [
        ['lot_claim_retrying', undefined, undefined],
        ['lot_claim_recovered', batchId, 'images'],
      ],
    )
    const claimed = (await stageJobs(fixture, batchId, 'images')).find(
      (row) => row.job_id === first.job_id,
    )!
    assert.strictEqual(claimed.state, 'queued')
  })

  test('a claim takes only the queue entry it read: a requeue since then wins', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    const [job] = await stageJobs(fixture, batchId, 'research')
    await transaction(fixture.writer.pool, async (client) => {
      await supersedeJobAttempts(client, job.job_id)
      await client.query(
        `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
         queue_generation=queue_generation+1, revision=revision+1 WHERE id=$1`,
        [job.job_id],
      )
    })
    const read = await fixture.db.pool.query<{ generation: string }>(
      'SELECT queue_generation::text AS generation FROM processing_job WHERE id=$1',
      [job.job_id],
    )
    // A newer entry replaces the one a claim read: claiming the old one fails whole.
    await fixture.db.pool.query(
      'UPDATE processing_job SET queue_generation=queue_generation+1 WHERE id=$1',
      [job.job_id],
    )
    await expect(
      transaction(fixture.writer.pool, (client) =>
        claimLotWork(client, job.attempt_id!, [
          { jobId: job.job_id, generation: read.rows[0].generation },
        ]),
      ),
    ).rejects.toThrow(/lot_claim_entry_changed/)
    // The next pass claims the current entry, as a group of one on its own lineage.
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const [claimed] = await stageJobs(fixture, batchId, 'research')
    assert.strictEqual(claimed.state, 'queued')
    assert.ok(claimed.lineage_id, 'a one-lot claim is a group')
  })

  test('a claim that only takes a retired lot out of its group reports a Processing change', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const research = await stageJobs(fixture, batchId, 'research')
    const attemptId = research[0].attempt_id!
    const group = (await lotGroupOf(fixture.db.pool, attemptId))!
    const unchanged = await transaction(fixture.runner.pool, (client) =>
      claimGroupLots(client, group),
    )
    assert.strictEqual(unchanged.changed, false)

    await fixture.db.pool.query(
      `INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id)
     SELECT id,$2,revision,actor_id FROM capture_batch WHERE id=$1`,
      [batchId, research[0].lot_id],
    )
    const claim = await transaction(fixture.runner.pool, (client) => claimGroupLots(client, group))
    assert.strictEqual(claim.changed, true)
    assert.notStrictEqual(claim.state, 'cancelled')
    const membership = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
      [attemptId, research[0].job_id],
    )
    assert.strictEqual(membership.rows[0].state, 'cancelled')
  })
})
