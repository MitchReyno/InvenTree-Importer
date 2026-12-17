import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import type { PoolClient } from 'pg'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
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
import { processingHeaderWork } from '#/header/processing.service.ts'
import { processingFixture } from '#test/support/processing.ts'
import { acceptEnvelope, claimProcessingCommand } from '#/processing/runner.service.ts'

useSystemClock()

describe('server-read-optimizations', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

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

  async function askQuantityQuestion(
    f: Fixture,
    attemptId: string,
    subjectId: string,
    prompt: string,
  ) {
    const retained = await f.db.pool.query<{ workflow_id: string; payload_bytes: Buffer }>(
      `SELECT command.workflow_id, command.payload_bytes FROM command
     JOIN processing_attempt attempt ON attempt.command_id = command.id
     WHERE attempt.id = $1`,
      [attemptId],
    )
    const claimed = await claimProcessingCommand(
      f.runner.pool,
      f.config,
      retained.rows[0]!.workflow_id,
      strictJson(retained.rows[0]!.payload_bytes.toString('utf8')),
      'processing/2',
    )
    assert.ok(claimed)
    assert.strictEqual(
      await acceptEnvelope(f.runner.pool, f.config, claimed.channelToken, {
        schema_version: 'bench-intake-runner/2',
        job_id: claimed.payload.job_id,
        attempt_id: claimed.payload.attempt_id,
        command_id: claimed.payload.command_id,
        input_sha256: claimed.payload.input_sha256,
        profile_id: 'synthetic-research/2',
        handler_version: 'processing/2',
        sequence: '1',
        kind: 'question',
        payload: {
          kind: 'quantity',
          subject_id: subjectId,
          prompt,
          reason: 'Label smudged.',
        },
      }),
      'accepted',
    )
  }

  test('bounded summary reads match full snapshot counts for inbox and masthead with zero proposal/answer/figure queries', async () => {
    const f = await processingFixture()
    try {
      const capture = await f.seedCapture()
      const batchId = capture.batch.id

      const started = await f.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id],
        stages: ['reading'],
      })
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const initial = await f.http(`/batches/${batchId}/processing`)
      assert.strictEqual(initial.status, 200)
      const reading = (initial.value as ProcessingSnapshotDto).jobs.find(
        (job) => job.stage === 'reading',
      )!
      await askQuantityQuestion(
        f,
        reading.attempt_id!,
        capture.packetA.id,
        'Confirm Packet A count?',
      )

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
          assert.deepEqual(header.batchSteps[0], {
            batch_id: batchId,
            paused: full.paused === true,
            lots: liveLotIds(cap).size,
            steps: countStageWork(fullActive, liveLotIds(cap)),
          })

          // Zero proposal, answer, or figure queries on the summary paths.
          const forbidden = spy.statements.filter(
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
    } finally {
      await f.dispose()
    }
  })

  test('full processingSnapshot batches proposal, question and figure queries across jobs and skips figure queries when there are no questions', async () => {
    const f = await processingFixture()
    try {
      const capture = await f.seedCapture()
      const batchId = capture.batch.id

      // Seed 6 jobs across Packet A and Packet B (reading, identifying, research).
      const started = await f.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: capture.batch.revision,
        subject_ids: [capture.packetA.id, capture.packetB.id],
        stages: ['reading', 'identifying', 'research'],
      })
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const initial = await f.http(`/batches/${batchId}/processing`)
      assert.strictEqual(initial.status, 200)
      const jobs = (initial.value as ProcessingSnapshotDto).jobs
      assert.strictEqual(jobs.length, 6)

      // With 6 jobs and 0 questions: 1 batched proposal query (+1 currentness query), 1 question query, 0 figure queries.
      await transaction(f.api.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const { snapshot: cap } = await captureInTransaction(client, f.config, batchId)
        const spy = instrumentClient(client)
        try {
          const snapshot = await processingSnapshot(client, f.config, cap)
          assert.strictEqual(snapshot.jobs.length, 6)
          const proposalQueries = spy.statements.filter(
            (s) => s.includes('WITH ranked AS') && s.includes('FROM public.processing_proposal'),
          )
          const questionQueries = spy.statements.filter(
            (s) => s.includes('WITH ranked AS') && s.includes('FROM public.processing_question'),
          )
          const figureQueries = spy.statements.filter((s) =>
            s.includes('processing_question_figure'),
          )
          assert.strictEqual(proposalQueries.length, 1)
          assert.strictEqual(questionQueries.length, 1)
          assert.strictEqual(figureQueries.length, 0)
        } finally {
          spy.restore()
        }
      })

      // Add 1 question on the first reading job: figure query runs once (batched), still 1 question query.
      const readingJob = jobs.find(
        (j) => j.stage === 'reading' && j.subject_id === capture.packetA.id,
      )!
      await askQuantityQuestion(f, readingJob.attempt_id!, capture.packetA.id, 'Exact count?')

      await transaction(f.api.pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const { snapshot: cap } = await captureInTransaction(client, f.config, batchId)
        const spy = instrumentClient(client)
        try {
          const snapshot = await processingSnapshot(client, f.config, cap)
          assert.strictEqual(snapshot.jobs.length, 6)
          assert.strictEqual(snapshot.jobs.flatMap((j) => j.questions).length, 1)
          const questionQueries = spy.statements.filter(
            (s) => s.includes('WITH ranked AS') && s.includes('FROM public.processing_question'),
          )
          const figureQueries = spy.statements.filter((s) =>
            s.includes('processing_question_figure'),
          )
          assert.strictEqual(questionQueries.length, 1)
          assert.strictEqual(figureQueries.length, 1)
        } finally {
          spy.restore()
        }
      })
    } finally {
      await f.dispose()
    }
  })
})
