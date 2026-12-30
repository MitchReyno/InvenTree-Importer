import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { inspect } from 'node:util'
import type { Pool, PoolClient, QueryConfig } from 'pg'
import { transaction } from '#/db/database.ts'
import { captureInTransaction, lockCaptureForEdit } from '#/capture/capture.service.ts'
import {
  inboxProcessing,
  processingActivity,
  processingSnapshot,
  processingSummary,
} from '#/processing/read.service.ts'
import {
  activeSubjectJobs,
  countStageWork,
  countSteps,
  liveLotIds,
  retiredLotIds,
} from '#/processing/steps.ts'
import { processingService } from '#/processing/processing.service.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'
import { readSessionHistory } from '#/agents/tools/history.service.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { processingHeaderWork } from '#/header/processing.service.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('server-read-optimizations', () => {
  function instrumentClient(client: PoolClient) {
    const statements: string[] = []
    const original = client.query.bind(client)
    client.query = ((...args: Parameters<PoolClient['query']>) => {
      const first = args[0] as unknown
      const text =
        typeof first === 'string'
          ? first
          : typeof (first as { text?: unknown } | undefined)?.text === 'string'
            ? (first as { text: string }).text
            : ''
      statements.push(text)
      return (original as (...a: unknown[]) => unknown)(...args)
    }) as PoolClient['query']
    return {
      statements,
      restore() {
        client.query = original
      },
    }
  }

  type Batch = Awaited<ReturnType<typeof formedBatch>>

  /** Runs the lot's Research session until it waits on the question its script asks. */
  async function askResearchQuestion(batch: Batch, lotId: string) {
    const research = (await batch.successors(lotId)).find((row) => row.stage === 'research')
    assert.ok(research)
    const turn = await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)
    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const open = await batch.fixture.db.pool.query(
      "SELECT 1 FROM processing_question WHERE attempt_id=$1 AND state='open'",
      [research.attempt_id],
    )
    assert.strictEqual(open.rowCount, 1)
  }

  test('bounded summary reads match full snapshot counts for inbox and masthead with zero proposal/answer/figure queries', async (t) => {
    const batch = await formedBatch(t)
    const { fixture: f, batchId } = batch
    await askResearchQuestion(batch, (await batch.lot('led 0603 red')).id)

    // Pause the batch to verify paused flag parity as well.
    await f.db.pool.query(
      'INSERT INTO agent_batch_pause (batch_id, actor_id, paused_at) VALUES ($1, $2, NOW()) ON CONFLICT (batch_id) DO NOTHING',
      [batchId, f.identity.actor],
    )

    await transaction(f.api.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const { snapshot: cap } = await captureInTransaction(client, f.config, batchId)
      const full = await processingSnapshot(client, f.config, cap)

      const spy = instrumentClient(client)
      try {
        const summary = await processingSummary(client, f.config, cap)
        const inbox = await inboxProcessing(client, f.config, cap)
        const activity = await processingActivity(client, f.config)
        // The header's Match work reads proposals, so its reads aren't held to the rule below.
        const statements = [...spy.statements]
        const header = await processingHeaderWork(client, f.config, activity, batchId)

        // Exact parity with full snapshot projections.
        assert.strictEqual(summary.paused, full.paused === true)
        const fullActive = activeSubjectJobs(full.jobs, retiredLotIds(cap))
        assert.deepEqual(inbox, {
          open_questions: fullActive.flatMap((j) => j.questions).filter((q) => q.state === 'open')
            .length,
          active_jobs: fullActive.filter((j) => j.state === 'running' || j.state === 'queued')
            .length,
          steps: countSteps(fullActive),
        })
        const { match_work: matchWork, ...counted } = header.batchSteps[0]
        assert.ok(matchWork)
        assert.deepEqual(counted, {
          batch_id: batchId,
          paused: full.paused === true,
          lots: liveLotIds(cap).size,
          steps: countStageWork(fullActive, liveLotIds(cap)),
        })

        // The header searches the other batches for a doubtful value once, however many there are.
        const search = spy.statements.filter((sql) => sql.includes('WITH record AS MATERIALIZED'))
        assert.lengthOf(search, 1)
        // Zero proposal, answer, or figure queries on the summary paths.
        const forbidden = statements.filter(
          (sql) =>
            sql.includes('processing_proposal') ||
            sql.includes('processing_answer') ||
            sql.includes('processing_question_figure'),
        )
        assert.deepEqual(forbidden, [])
      } finally {
        spy.restore()
      }
    })
  })

  test('full processingSnapshot batches proposal, question and figure queries across jobs and skips figure queries when there are no questions', async (t) => {
    const batch = await formedBatch(t)
    const { fixture: f, batchId } = batch
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    // The lead and both lots' Research and Images sessions.
    await batch.successors(led.id)
    await batch.successors(crystal.id)
    const jobCount = 5

    async function statementCounts() {
      return transaction(f.api.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const { snapshot: cap } = await captureInTransaction(client, f.config, batchId)
        const spy = instrumentClient(client)
        try {
          const snapshot = await processingSnapshot(client, f.config, cap)
          assert.strictEqual(snapshot.jobs.length, jobCount)
          return {
            questions: snapshot.jobs.flatMap((job) => job.questions).length,
            proposalQueries: spy.statements.filter(
              (sql) =>
                sql.includes('WITH ranked AS') && sql.includes('FROM public.processing_proposal'),
            ).length,
            questionQueries: spy.statements.filter(
              (sql) =>
                sql.includes('WITH ranked AS') && sql.includes('FROM public.processing_question'),
            ).length,
            figureQueries: spy.statements.filter((sql) =>
              sql.includes('processing_question_figure'),
            ).length,
          }
        } finally {
          spy.restore()
        }
      })
    }

    // No questions: one batched proposal query, one question query and no figure query.
    assert.deepEqual(await statementCounts(), {
      questions: 0,
      proposalQueries: 1,
      questionQueries: 1,
      figureQueries: 0,
    })

    // One question: the figure query runs once, and there is still one question query.
    await askResearchQuestion(batch, led.id)
    assert.deepEqual(await statementCounts(), {
      questions: 1,
      proposalQueries: 1,
      questionQueries: 1,
      figureQueries: 1,
    })
  })

  test('processingSnapshot skips unread continuation wake/idle queries and reuses group delivery lookups', async (t) => {
    const batch = await formedBatch(t)
    const { fixture: f, batchId } = batch
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    await batch.successors(led.id)
    await batch.successors(crystal.id)
    await askResearchQuestion(batch, led.id)

    await transaction(f.api.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const { snapshot: cap } = await captureInTransaction(client, f.config, batchId)
      const spy = instrumentClient(client)
      try {
        const snapshot = await processingSnapshot(client, f.config, cap)
        assert.strictEqual(snapshot.jobs.length, 5)
        const byStage = snapshot.jobs.map((job) => ({
          stage: job.stage,
          session: job.session_state,
          continuation: job.continuation,
        }))
        assert.strictEqual(byStage.filter((job) => job.continuation?.action === 'queued').length, 3)
        assert.strictEqual(
          byStage.filter((job) => job.continuation?.action === 'message').length,
          2,
        )
        // Only the two idle sessions (lead + waiting_input) read owed modes; the 3 queued groups
        // skip resumeOwed, and waiting_input skips resumeWithdrawn and reuses its delivery lineages.
        const owedModeQueries = spy.statements.filter(
          (sql) =>
            sql.includes('FROM public.processing_attempt_mode') &&
            (sql.includes('NOT continued') || sql.includes('NOT pm.continued')),
        ).length
        const memberQueries = spy.statements.filter((sql) =>
          sql.includes('SELECT m.job_id, j.subject_id AS lot_id, m.input_id, m.state'),
        ).length
        assert.strictEqual(owedModeQueries, 2, `owedModeQueries=${owedModeQueries}`)
        // 4 grouped views: each reads attemptMembers once (not 4-6x via deliveryLineages/needsWake/turnOwed).
        assert.strictEqual(memberQueries, 4, `memberQueries=${memberQueries}`)
      } finally {
        spy.restore()
      }
    })
  })

  /** Every statement `work` sends on the pool, each with its values. */
  async function sentOn(pool: Pool, work: () => Promise<unknown>) {
    const sent: string[] = []
    const connect = pool.connect.bind(pool)
    pool.connect = (async () => {
      const client = await connect()
      const query = client.query
      client.query = ((statement: string | QueryConfig, values?: unknown[]) => {
        const { text, values: own = [] } =
          typeof statement === 'string' ? { text: statement } : statement
        sent.push(inspect([text, values ?? own], { depth: null, maxStringLength: null }))
        return (query as (...args: unknown[]) => unknown).call(client, statement, values)
      }) as PoolClient['query']
      const release = client.release.bind(client)
      client.release = (error) => {
        client.query = query
        client.release = release
        release(error)
      }
      return client
    }) as Pool['connect']
    try {
      await work()
    } finally {
      pool.connect = connect
    }
    return sent
  }

  test('the browser’s reads ask each question once, however many lots and sessions need it', async (t) => {
    const batch = await formedBatch(t)
    const { fixture: f, batchId } = batch
    for (const label of ['led 0603 red', '16 mhz crystal']) {
      const lot = await batch.lot(label)
      for (const row of await batch.successors(lot.id)) {
        await runSessionTurn(batch.deps, row.attempt_id, new AbortController().signal)
      }
    }
    const service = processingService(f.api.pool, f.config, lockCaptureForEdit)
    const readRecords = recordsReader(f.api.pool, f.config, f.config, true)

    // The same checks, each asking PostgreSQL itself.
    const fresh = await transaction(f.api.pool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const { snapshot } = await captureInTransaction(client, f.config, batchId)
      return processingSnapshot(client, f.config, snapshot, { startFresh: true })
    })
    assert.strictEqual(fresh.jobs.length, 5)
    assert.isAbove(fresh.jobs.filter((job) => job.start_fresh?.allowed).length, 0)
    assert.deepEqual(await service.read(batchId), fresh)

    const reads = {
      processing: () => service.read(batchId),
      records: () => readRecords.withProcessing(batchId),
      sessions: () => listAgentSessions(f.api.pool, f.config, { batch_id: batchId }),
      history: () => readSessionHistory(f.api.pool, f.config, batchId, fresh.jobs[0].id),
    }
    const counts: Record<string, number> = {}
    for (const [name, read] of Object.entries(reads)) {
      const sent = await sentOn(f.api.pool, read)
      const repeated = sent.filter((statement, index) => sent.indexOf(statement) !== index)
      assert.deepEqual(repeated, [], name)
      counts[name] = sent.length
    }
    // 149, 161 and 145 when last set; asking afresh, they were 534, 593 and 639.
    assert.isAtMost(counts.processing, 150)
    assert.isAtMost(counts.records, 170)
    assert.isAtMost(counts.sessions, 150)
  })
})
