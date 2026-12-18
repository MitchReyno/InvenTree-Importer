import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type {
  AgentSessionListDto,
  ProcessingSnapshotDto,
  SessionHistoryDto,
  SessionRevisionV2Dto,
} from '@invimport/contracts'
import { formedBatch, type Fixture } from '#test/support/lot-pipeline.ts'
import { headerWork, type HeaderReadConfig } from '#/header/work.service.ts'
import { claimSessionSlot, releaseSessionSlot } from '#/agents/session/slots.service.ts'
import { call, running, withClients, type StageToolResult } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { sessionTools, type SessionToolOutput } from '#/agents/tools/handlers.service.ts'
import { childImageOperations } from '#test/support/decoder-child.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { syntheticTurn } from '#/agents/session/synthetic-turn.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { settlePendingSearches, tellOutcome } from '#/processing/match/settle.service.ts'
import { wakePendingSessions } from '#/agents/session/session-execution.service.ts'
import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from '#test/support/claim-pacing.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'
import { cancelProcessing } from '#/processing/jobs/jobs.service.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.service.ts'
import { lotGroupOf, notifyGroup } from '#/processing/lot-groups.service.ts'
import { currentOutcome, readMatch } from '#/processing/match/state.service.ts'
import { sendMatchItem } from '#/processing/match/queue.service.ts'
import { stageModeOf } from '#/processing/match/modes.service.ts'
import { claimGroupLots } from '#/agents/session/group/group-turn.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'
import { startFreshEligibility } from '#/processing/start-fresh-eligibility.service.ts'
import { deliverInstructions, deliverMissingInstructions } from '#/agents/instructions.service.ts'
import {
  claimLotWork,
  finishLotWork,
  finishedIn,
  queueLotWork,
  settleFailedGroup,
} from '#/processing/lot-work.service.ts'
import { captureLogs } from '#test/support/logs.ts'

useSystemClock()

describe('lot-groups', () => {
  type Batch = Awaited<ReturnType<typeof formedBatch>>
  type Result = Omit<StageToolResult, 'images'>

  const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

  function tools(batch: Batch) {
    return sessionTools({
      pool: batch.fixture.runner.pool,
      writerPool: batch.fixture.writer.pool,
      config: batch.fixture.config,
      store: batch.store,
      statusIntervalMs: 0,
      imageBudget: new Map(),
      deliveredMedia: new Map(),
      figurePreviewWaitMs: 0,
    })
  }

  async function result(output: Promise<SessionToolOutput>) {
    return (await output).result as Result
  }

  /** The lot jobs of a stage with the attempt holding each, and its group's lineage. */
  async function stageJobs(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
    const rows = await fixture.db.pool.query<{
      job_id: string
      lot_id: string
      state: string
      attempt_id: string | null
      lineage_id: string | null
      membership: string | null
    }>(
      `SELECT j.id AS job_id, j.subject_id AS lot_id, j.state, j.current_attempt_id AS attempt_id,
       g.lineage_id, m.state AS membership
     FROM processing_job j
     LEFT JOIN processing_lot_group g ON g.attempt_id=j.current_attempt_id
     LEFT JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
     WHERE j.batch_id=$1 AND j.stage=$2 ORDER BY j.unclaimed_since NULLS LAST, j.id`,
      [batchId, stage],
    )
    return rows.rows
  }

  async function groupBatch(
    t: Parameters<typeof formedBatch>[0],
    lotsPerSession: { research: number; images: number },
  ) {
    return formedBatch(t, { stageInputs: true, note: THREE_LOTS, lotsPerSession })
  }

  async function groupItems(fixture: Fixture, lineageId: string) {
    const rows = await fixture.db.pool.query<{ payload: SessionRevisionV2Dto }>(
      "SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='revision' ORDER BY seq",
      [lineageId],
    )
    return rows.rows.map((row) => row.payload)
  }

  async function settleClear(fixture: Fixture) {
    return settlePendingSearches(
      fixture.api.pool,
      fixture.config,
      async (request) => ({
        schema_version: 'bench-intake-match-result/1',
        lot_id: request.lot_id,
        generation: request.generation,
        target_context_id: fixture.config.targetContextId,
        searched: 'remote',
        keys: request.keys,
        candidates: [],
        verdict: 'none',
        notes: [],
      }),
      1,
    )
  }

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
    // The anchor lot leaves for a new identity and a later claim gives it a group of its own.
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

  async function anchorOf(fixture: Fixture, attemptId: string) {
    const rows = await fixture.db.pool.query<{ job_id: string }>(
      'SELECT job_id FROM processing_attempt WHERE id=$1',
      [attemptId],
    )
    return rows.rows[0].job_id
  }

  /** The lots leave their sessions together and are claimed again in one claim; their new sessions. */
  async function moveOn(fixture: Fixture, batchId: string, jobIds: readonly string[]) {
    await transaction(fixture.writer.pool, async (client) => {
      for (const jobId of jobIds) {
        await supersedeJobAttempts(client, jobId)
        await client.query(
          `UPDATE processing_job SET current_attempt_id=NULL, state='unclaimed', unclaimed_since=now(),
           revision=revision+1 WHERE id=$1`,
          [jobId],
        )
      }
    })
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const jobs = await stageJobs(fixture, batchId, 'images')
    return jobIds.map((jobId) => jobs.find((job) => job.job_id === jobId)!.attempt_id)
  }

  async function sessionList(fixture: Fixture, filter = 'all') {
    return (await fixture.http(`/agent-sessions?filter=${filter}`)).value as AgentSessionListDto
  }

  /** Each row's session page, and each folded attempt's, opens the row's session and shows it. */
  /**
   * Everything the list and the Processing read point at is on the page they point to: a row's job
   * opens its session, naming the same lots in the same states; a folded attempt with a session is on its lot's page, and one without (the
   * earlier native runner's) is on none, so the list gives it no link; and each step card counts the
   * earlier sessions its job's page lists.
   */
  async function assertPagesShowRows(fixture: Fixture, batchId: string, list: AgentSessionListDto) {
    const page = async (jobId: string) =>
      (
        (await fixture.http(`/batches/${batchId}/processing/${jobId}/history`))
          .value as SessionHistoryDto
      ).session
    for (const row of list.sessions) {
      const opened = await page(row.job_id)
      assert.strictEqual(opened.current_attempt_id, row.attempt_id)
      // The page names the row's lots, each as the row has it.
      const shown = opened.attempts.find((attempt) => attempt.id === row.attempt_id)
      assert.deepEqual(shown?.lots ?? [], row.lots ?? [], `lots of ${row.attempt_id}`)
      for (const earlier of row.earlier_attempts) {
        const shown = await page(earlier.job_id)
        assert.strictEqual(shown.current_attempt_id, row.attempt_id)
        assert.strictEqual(
          shown.attempts.some((attempt) => attempt.id === earlier.attempt_id),
          earlier.session_state !== null,
          `folded ${earlier.attempt_id}`,
        )
      }
    }
    const snapshot = (await fixture.http(`/batches/${batchId}/processing`))
      .value as ProcessingSnapshotDto
    for (const job of snapshot.jobs.filter((item) => item.session_state)) {
      assert.strictEqual(
        job.earlier_sessions,
        (await page(job.id)).attempts.length - 1,
        `job ${job.id}`,
      )
    }
  }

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

  /** A later session attempt of the attempt's job, as a retry writes one, queued `offset` s later. */
  async function laterSession(
    fixture: Fixture,
    from: string,
    number: number,
    state: 'cancelled' | 'queued',
    offset: number,
  ) {
    const attemptId = randomUUID()
    const commandId = randomUUID()
    await fixture.db.pool.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
     SELECT $1,actor_id,target_id,target_context_id,kind,handler_version,$2,queue_name,payload_bytes,payload_digest
       FROM command WHERE id=(SELECT command_id FROM processing_attempt WHERE id=$3)`,
      [commandId, `retry-${commandId}`, from],
    )
    await fixture.db.pool.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
     SELECT $1,batch_id,job_id,$2,input_id,profile_id,$3,channel_digest,$4
       FROM processing_attempt WHERE id=$5`,
      [attemptId, number, commandId, state, from],
    )
    await fixture.db.pool.query(
      `INSERT INTO agent_session(attempt_id,queued_at,session_state,session_lineage_id)
     SELECT $1,now()+($2 * interval '1 second'),$3,job_id FROM processing_attempt WHERE id=$1`,
      [attemptId, offset, state],
    )
    return attemptId
  }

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

  test('at concurrency one a queued group with only a stale pin leaves the slot to its peer', async (t) => {
    const batch = await groupBatch(t, { research: 1, images: 1 })
    const { fixture, batchId } = batch
    const jobs = await stageJobs(fixture, batchId, 'research')
    const stale = jobs[0]
    const next = jobs[1]
    // Put the two groups ahead of all other queued work for this fixture.
    await fixture.db.pool.query(
      "UPDATE agent_session SET queued_since='2000-01-01Z',turn_count=1 WHERE attempt_id=$1",
      [stale.attempt_id],
    )
    await fixture.db.pool.query(
      "UPDATE agent_session SET queued_since='2000-01-02Z' WHERE attempt_id=$1",
      [next.attempt_id],
    )
    const claim = () =>
      transaction(fixture.runner.pool, (client) =>
        claimSessionSlot(client, fixture.config, next.attempt_id!, () => 1),
      )
    assert.strictEqual(await claim(), false)
    await fixture.db.pool.query(
      `UPDATE capture_evidence_observation SET revision=revision+1, visible_count=7 WHERE id IN
       (SELECT evidence_observation_id FROM capture_lot_evidence_observation WHERE lot_id=$1)`,
      [stale.lot_id],
    )
    assert.strictEqual(await claim(), true)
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
    const scheduler = { getWorkflow: async () => null, enqueue: async () => undefined }
    await wakePendingSessions(fixture.db.pool, fixture.config, scheduler as never)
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
    const scheduler = { getWorkflow: async () => null, enqueue: async () => undefined }
    await wakePendingSessions(fixture.db.pool, fixture.config, scheduler as never)
    assert.strictEqual(await sessionState(), parked)
    const settled = await settleClear(fixture)
    assert.strictEqual(settled.length, 1)
    await wakePendingSessions(fixture.db.pool, fixture.config, scheduler as never)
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

  /** Earlier terminal jobs leave just one free slot after the lead has been created. */
  async function reserveHistoricalJobs(fixture: Fixture, batchId: string) {
    await transaction(fixture.db.pool, async (client) => {
      const lots = await client.query<{ id: string }>(
        `INSERT INTO capture_subject(id,batch_id,kind,label)
       SELECT gen_random_uuid(),$1,'lot','Earlier packet ' || n FROM generate_series(1,49) AS n
       RETURNING id`,
        [batchId],
      )
      const ids = lots.rows.map((lot) => lot.id)
      await client.query(
        `INSERT INTO capture_lot(batch_id,id,source_id,contribution_key)
       SELECT b.id,lot,b.source_id,gen_random_uuid() FROM capture_batch b
       CROSS JOIN unnest($2::uuid[]) lot WHERE b.id=$1`,
        [batchId, ids],
      )
      await client.query(
        `INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id)
       SELECT id,lot,revision,actor_id FROM capture_batch CROSS JOIN unnest($2::uuid[]) lot WHERE id=$1`,
        [batchId, ids],
      )
      await client.query(
        `INSERT INTO processing_job(id,batch_id,subject_id,stage,state,current_attempt_id,queue_generation)
       SELECT gen_random_uuid(),$1,lot,stage,'cancelled',NULL,1 FROM unnest($2::uuid[]) lot
       CROSS JOIN unnest(ARRAY['research','images']) stage`,
        [batchId, ids],
      )
    })
  }

  async function claimedResearchAtCapacity(t: Parameters<typeof groupBatch>[0]) {
    const batch = await formedBatch(t, {
      stageInputs: true,
      note: '16 MHz crystal',
      lotsPerSession: { research: 3, images: 3 },
      beforeMatch: reserveHistoricalJobs,
    })
    const { fixture, batchId } = batch
    const subject = (await batch.read()).lots.find((item) => item.origin === 'agent')
    assert.ok(subject)
    const start = await fixture.http(`/batches/${batchId}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: (await batch.read()).revision,
      subject_ids: [subject.id],
      stages: ['research'],
    })
    assert.strictEqual(start.status, 202, JSON.stringify(start.value))
    await claimLotGroups(fixture.writer.pool, fixture.config, lotClaimRuns(), UNPACED)
    const lot = (await stageJobs(fixture, batchId, 'research')).find(
      (job) => job.lot_id === subject.id,
    )!
    return { batch, lot }
  }

  test('an unstarted member can requeue for a new decision even when its missing sibling exceeds capacity', async (t) => {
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
    const replacement = (await stageJobs(fixture, batchId, 'research')).find(
      (row) => row.job_id === lot.job_id,
    )!
    assert.ok(replacement.attempt_id)
    assert.notStrictEqual(replacement.attempt_id, lot.attempt_id)
    assert.strictEqual(
      (await stageJobs(fixture, batchId, 'images')).some((row) => row.lot_id === lot.lot_id),
      false,
    )
    await runSessionTurn(batch.deps, replacement.attempt_id, new AbortController().signal)
    assert.ok(
      await transaction(fixture.db.pool, (client) =>
        finishedIn(client, replacement.attempt_id!, lot.lot_id),
      ),
    )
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

  for (const releaseOnPreview of [1, 2]) {
    test(`a lot leaving during shared photo preview ${releaseOnPreview} lets its peer publish in the original attempt`, async (t) => {
      const batch = await formedBatch(t, {
        stageInputs: true,
        images: true,
        lotsPerSession: { research: 2, images: 2 },
      })
      const { fixture, batchId } = batch
      const jobs = await stageJobs(fixture, batchId, 'images')
      assert.strictEqual(jobs.length, 2)
      const attempt = jobs[0].attempt_id!
      assert.strictEqual(jobs[1].attempt_id, attempt)
      let leaving: (typeof jobs)[number] | undefined
      const decoder = childImageOperations()
      let previews = 0
      let released = false
      const server = await startSessionToolServer({
        ...batch.serverOptions,
        imageOperations: {
          ...decoder,
          preview: async (input) => {
            const rendered = await decoder.preview(input)
            previews += 1
            if (previews === releaseOnPreview) {
              assert.ok(leaving)
              const current = await fixture.db.pool.query<{ revision: string }>(
                'SELECT revision::text FROM processing_job WHERE id=$1',
                [leaving.job_id],
              )
              await replaceSession(
                fixture.api.pool,
                fixture.config,
                batchId,
                leaving.job_id,
                randomUUID(),
                {
                  expected_capture_revision: (await batch.read()).revision,
                  expected_revision: current.rows[0].revision,
                  attempt_id: attempt,
                },
              )
              released = true
            }
            return rendered
          },
        },
      })
      try {
        const state = await runSessionTurn(
          {
            ...batch.deps,
            toolUrl: server.url,
            drivers: {
              'synthetic-session/1': (turn, context) =>
                withClients(async (open) => {
                  const client = await open(turn.toolUrl, turn.capability)
                  await syntheticTurn(turn, context, async (name, args) => {
                    if (name === 'preview_images' && !leaving) {
                      leaving = jobs.find((job) => job.lot_id === args.lot_id)
                      assert.ok(leaving)
                    }
                    const reply = await call(client, name, args)
                    if (name === 'fetch_evidence' && reply.image_items && reply.view_seq) {
                      await context.releaseView?.(reply.view_seq)
                    }
                    if (name === 'preview_images') {
                      const withheld = released && args.lot_id === leaving?.lot_id
                      assert.strictEqual(reply.image_items, withheld ? 0 : 1)
                      assert.strictEqual(reply.ok, !withheld)
                      if (withheld) assert.strictEqual(reply.error, 'capability_refused')
                    }
                    return reply
                  })
                }),
            },
          },
          attempt,
          new AbortController().signal,
        )
        assert.ok(released)
        assert.ok(leaving)
        assert.strictEqual(previews, 2)
        const peer = jobs.find((job) => job !== leaving)!
        assert.ok(['queued', 'waiting_input', 'finished'].includes(state), state)
        assert.ok(
          await transaction(fixture.db.pool, (client) => finishedIn(client, attempt, peer.lot_id)),
        )
      } finally {
        await server.close()
      }
    })
  }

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
    ).batch_steps?.find((entry) => entry.batch_id === batchId)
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

  test('a released lot leaves its group, the group is told and goes on, and the lot is claimed again', async (t) => {
    const batch = await groupBatch(t, { research: 5, images: 8 })
    const { fixture, batchId } = batch
    const images = await stageJobs(fixture, batchId, 'images')
    const attemptId = images[0].attempt_id!
    const lineageId = images[0].lineage_id!
    // Another change to lot A's identity requeues its Images: A is released, B and C stay.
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

  /** A pool whose scan reads but whose claim transactions' connections are refused. */
  function refusingClaims(writer: Pool) {
    return new Proxy(writer, {
      get: (pool, name) => {
        if (name === 'connect') {
          return async () => {
            throw new Error('connection refused')
          }
        }
        const value: unknown = Reflect.get(pool, name, pool)
        return typeof value === 'function' ? value.bind(pool) : value
      },
    })
  }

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
      assert.deepEqual(allowed.get(job), { allowed: true })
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
    type Read = Result & { items?: { id: string; lot_id?: string }[]; read_token?: string }
    const first = (await result(session.read_inbox(token, { after_seq: '0' }))) as Read
    const firstChats = first.items!.filter((item) => item.lot_id)
    assert.deepEqual(
      firstChats.map((item) => item.lot_id).sort(),
      [research[0].lot_id, research[1].lot_id].sort(),
    )
    // The response was lost: a read without its token gives the same items again.
    const again = (await result(session.read_inbox(token, { after_seq: '0' }))) as Read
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
      claimGroupLots(client, group, 0n),
    )
    assert.strictEqual(unchanged.changed, false)

    await fixture.db.pool.query(
      `INSERT INTO capture_lot_retirement(batch_id,lot_id,revision,actor_id)
     SELECT id,$2,revision,actor_id FROM capture_batch WHERE id=$1`,
      [batchId, research[0].lot_id],
    )
    const claim = await transaction(fixture.runner.pool, (client) =>
      claimGroupLots(client, group, 0n),
    )
    assert.strictEqual(claim.changed, true)
    assert.notStrictEqual(claim.state, 'cancelled')
    const membership = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt_lot WHERE attempt_id=$1 AND job_id=$2',
      [attemptId, research[0].job_id],
    )
    assert.strictEqual(membership.rows[0].state, 'cancelled')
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

  /** Requeues a lot stage as a release does, through the production path. */
  async function requeueLot(fixture: Fixture, batchId: string, jobId: string) {
    await transaction(fixture.writer.pool, async (client) => {
      const job = await client.query<{
        id: string
        subject_id: string
        stage: 'research' | 'images'
      }>('SELECT id, subject_id, stage FROM processing_job WHERE id=$1 FOR UPDATE', [jobId])
      await queueLotWork(client, fixture.config, batchId, job.rows[0], { requeue: true })
    })
  }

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
      })
    assert.strictEqual((await chat('While in the first session.')).status, 200)
    await requeueLot(fixture, batchId, lot)
    assert.strictEqual((await chat('While waiting for the next.')).status, 200)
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
    // What the lot was sent while it waited belongs to the session that claimed it next.
    const next = (await read(g2)).value as SessionHistoryDto
    assert.ok(
      next.entries.some(
        (entry) =>
          entry.details.kind === 'chat' && entry.details.text === 'While waiting for the next.',
      ),
    )
    assert.strictEqual((await read(randomUUID())).status, 404)
  })
})
