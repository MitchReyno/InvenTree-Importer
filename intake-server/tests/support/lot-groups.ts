/** Helpers for the lot-groups cases. The two files share them so each half can run on its own worker. */

import type { TestHooks } from '@invimport/test-kit'
import { assert } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import type {
  AgentSessionListDto,
  ProcessingSnapshotDto,
  SessionHistoryDto,
  SessionRevisionV2Dto,
} from '@invimport/contracts'
import { formedBatch, type Fixture } from './lot-pipeline.ts'

import { call, withClients, type StageToolResult } from './stage-sessions.ts'
import { childImageOperations } from './decoder-child.ts'
import { transaction } from '#/db/database.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import type { SessionToolOutput } from '#/agents/tools/session-tool-context.ts'

import { settlePendingSearches } from '#/processing/match/settle.service.ts'

import { claimLotGroups, lotClaimRuns } from '#/processing/lot-claim.service.ts'
import { UNPACED } from './claim-pacing.ts'
import { supersedeJobAttempts } from '#/processing/supersede.service.ts'

import { finishedIn, queueLotWork } from '#/processing/lot-work.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { syntheticTurn } from '#/agents/session/synthetic-turn.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { replaceSession } from '#/processing/sessions/session-replacement.service.ts'

export type Batch = Awaited<ReturnType<typeof formedBatch>>

export type Result = Omit<StageToolResult, 'images'>

export const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

export function tools(batch: Batch) {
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

export async function result(output: Promise<SessionToolOutput>) {
  return (await output).result as Result
}

/** The lot jobs of a stage with the attempt holding each, and its group's lineage. */
export async function stageJobs(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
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

export async function groupBatch(
  t: Parameters<typeof formedBatch>[0],
  lotsPerSession: { research: number; images: number },
) {
  return formedBatch(t, { stageInputs: true, note: THREE_LOTS, lotsPerSession })
}

export async function groupItems(fixture: Fixture, lineageId: string) {
  const rows = await fixture.db.pool.query<{ payload: SessionRevisionV2Dto }>(
    "SELECT payload FROM agent_session_inbox WHERE session_lineage_id=$1 AND kind='revision' ORDER BY seq",
    [lineageId],
  )
  return rows.rows.map((row) => row.payload)
}

export async function settleClear(fixture: Fixture) {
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

export async function anchorOf(fixture: Fixture, attemptId: string) {
  const rows = await fixture.db.pool.query<{ job_id: string }>(
    'SELECT job_id FROM processing_attempt WHERE id=$1',
    [attemptId],
  )
  return rows.rows[0].job_id
}

/** The lots leave their sessions together and are claimed again in one claim; their new sessions. */
export async function moveOn(fixture: Fixture, batchId: string, jobIds: readonly string[]) {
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

export async function sessionList(fixture: Fixture, filter = 'all') {
  return (await fixture.http(`/agent-sessions?filter=${filter}`)).value as AgentSessionListDto
}

/** Each row's session page, and each folded attempt's, opens the row's session and shows it. */
/**
 * Everything the list and the Processing read point at is on the page they point to: a row's job
 * opens its session, naming the same lots in the same states; a folded attempt with a session is on its lot's page, and one without (the
 * earlier native runner's) is on none, so the list gives it no link; and each step card counts the
 * earlier sessions its job's page lists.
 */
export async function assertPagesShowRows(
  fixture: Fixture,
  batchId: string,
  list: AgentSessionListDto,
) {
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

/** A later session attempt of the attempt's job, as a retry writes one, queued `offset` s later. */
export async function laterSession(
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

/** Earlier terminal jobs leave just one free slot after the lead has been created. */
export async function reserveHistoricalJobs(fixture: Fixture, batchId: string) {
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

export async function claimedResearchAtCapacity(t: Parameters<typeof groupBatch>[0]) {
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

/** A pool whose scan reads but whose claim transactions' connections are refused. */
export function refusingClaims(writer: Pool) {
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

/**
 * One of the two shared photo previews. Each lot-groups file runs one, so each file starts
 * the image decoder child. A functional file that starts none fails the placement guard.
 */
export async function lotLeavingDuringSharedPreview(t: TestHooks, releaseOnPreview: 1 | 2) {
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
}

/** Requeues a lot stage as a release does, through the production path. */
export async function requeueLot(fixture: Fixture, batchId: string, jobId: string) {
  await transaction(fixture.writer.pool, async (client) => {
    const job = await client.query<{
      id: string
      subject_id: string
      stage: 'research' | 'images'
    }>('SELECT id, subject_id, stage FROM processing_job WHERE id=$1 FOR UPDATE', [jobId])
    await queueLotWork(client, fixture.config, batchId, job.rows[0], { requeue: true })
  })
}
