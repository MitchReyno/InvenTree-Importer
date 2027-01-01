import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { check, fc } from '@invimport/test-kit/sequence'
import { seedPhoto } from '#test/support/sessions.ts'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { assert, test, describe } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { QueryResult } from 'pg'
import { photoWithNote, settleMatch } from '#test/support/lot-pipeline.ts'
import { runSessionTurn, syntheticSessionDriver } from '#/agents/session/session-runner.service.ts'
import { RES_0144, matchFixture, operatorLots, answer } from '#test/support/match-lots.ts'
import { matchOf, openQuestion } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

useSystemClock()

describe('starting stages on a matched lot', () => {
  for (const readySecondsAgo of [0, 60]) {
    test(`Start waits for an unassigned ready original (${readySecondsAgo}s old) before the first lead`, async (t) => {
      const { fixture, reader } = await matchFixture(t)
      const { capture, a } = await operatorLots(fixture, MPN)
      const batchId = capture.batch.id
      await settleMatch(fixture, reader)
      const before = await matchOf(fixture, batchId)
      await seedPhoto(fixture, batchId, { width: 640, height: 480 }, 'Unassigned', readySecondsAgo)
      const snapshot = (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      const start = await fixture.http(`/batches/${batchId}/processing`, {
        schema_version: 'bench-intake-processing/1',
        expected_capture_revision: snapshot.revision,
        subject_ids: [a.id],
        stages: ['images'],
      })
      assert.strictEqual(start.status, 409, JSON.stringify(start.value))
      assert.strictEqual((start.value as { code: string }).code, 'match_waiting')
      assert.strictEqual(
        (
          await triggerExamine(fixture.writer.pool, fixture.config, {
            quietMs: 0,
          })
        ).created.length,
        1,
      )
      assert.deepEqual(await matchOf(fixture, batchId), before)
    })
  }

  test(
    'Start, an operator decision and Examine identity publication preserve fresh batch decisions in any order',
    { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 180_000 },
    async (t) => {
      const own = ownedResources(t)
      const { fixture, reader } = await matchFixture({ after: own }, RES_0144)
      const root = await realpath(await mkdtemp(join(tmpdir(), 'start-before-examine-')))
      own(() => rm(root, { recursive: true, force: true }))
      const server = await startSessionToolServer({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 0,
      })
      own(() => server.close())
      // Each lane advances in causal order. Shuffling their turns exercises both sides of each race.
      const events = ['examine', 'examine', 'examine', 'match', 'match', 'start', 'start'] as const
      await check(
        'intake/fresh-batch-start',
        'operator decision',
        [fc.shuffledSubarray([...events], { minLength: events.length })],
        async (order) => {
          const { capture, a } = await operatorLots(fixture, MPN)
          const batchId = capture.batch.id
          let photo = false
          let attempt: string | undefined
          let searched = false
          let decided = false
          const operatorMatch = async () =>
            (await matchOf(fixture, batchId)).lots.find((lot) => lot.lot_id === a.id)
          for (const event of order) {
            if (event === 'examine') {
              const before = await operatorMatch()
              if (!photo) {
                await photoWithNote(fixture, batchId, 'Tray', '16 MHz crystal')
                photo = true
              } else if (!attempt) {
                await triggerExamine(fixture.writer.pool, fixture.config, {
                  quietMs: 0,
                })
                const lead = await fixture.db.pool.query<{ current_attempt_id: string }>(
                  "SELECT current_attempt_id FROM processing_job WHERE batch_id=$1 AND stage='examine'",
                  [batchId],
                )
                assert.strictEqual(lead.rowCount, 1)
                attempt = lead.rows[0].current_attempt_id
              } else {
                const leadAttempt = attempt
                const result = await ownedTask(own, (signal) =>
                  runSessionTurn(
                    {
                      pool: fixture.runner.pool,
                      config: fixture.config,
                      toolUrl: server.url,
                      host: {
                        stateRoot: root,
                        codexExecutable: 'unused',
                        claudeExecutable: 'unused',
                        env: {},
                      },
                      drivers: { 'synthetic-session/1': syntheticSessionDriver },
                    },
                    leadAttempt,
                    signal,
                  ),
                )
                assert.strictEqual(result, 'finished')
                const batch = await matchOf(fixture, batchId)
                assert.ok(
                  batch.lots.some((lot) => lot.identity?.kind === 'examine'),
                  'lead published its identity',
                )
              }
              assert.deepEqual(await operatorMatch(), before)
            } else if (event === 'match') {
              if (!searched) {
                await settleMatch(fixture, reader)
                searched = true
              } else {
                const question = openQuestion(await matchOf(fixture, batchId), a.id)!
                const result = await fixture.http(
                  `/batches/${batchId}/match/questions/${question.id}/answers`,
                  answer(question, 'new_part'),
                )
                assert.strictEqual(result.status, 200, JSON.stringify(result.value))
                decided = true
              }
            } else {
              const snapshot = (await fixture.http(`/batches/${batchId}`))
                .value as CaptureSnapshotDto
              const result = await fixture.http(`/batches/${batchId}/processing`, {
                schema_version: 'bench-intake-processing/1',
                expected_capture_revision: snapshot.revision,
                subject_ids: [a.id],
                stages: ['images'],
              })
              assert.strictEqual(
                result.status,
                decided && (!photo || attempt) ? 202 : 409,
                JSON.stringify(result.value),
              )
            }
            const jobs: QueryResult<{ stage: string; subject_id: string | null }> =
              await fixture.db.pool.query(
                'SELECT stage,subject_id FROM processing_job WHERE batch_id=$1',
                [batchId],
              )
            assert.strictEqual(
              new Set(jobs.rows.map((job) => `${job.stage}/${job.subject_id}`)).size,
              jobs.rowCount,
            )
          }
        },
      )
    },
  )

  test('a Start that would take the batch past its job limit queues nothing, counted across lots', async (t) => {
    const { fixture, reader } = await matchFixture(t)
    const { capture, a, b } = await operatorLots(fixture, MPN)
    const jobs = async () =>
      Number(
        (
          await fixture.db.pool.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM processing_job WHERE batch_id=$1',
            [capture.batch.id],
          )
        ).rows[0].count,
      )
    // Placeholder jobs fill the batch to 99, so neither lot's two stages can be queued for it.
    const filler = await fixture.db.pool.connect()
    try {
      await filler.query('BEGIN')
      await filler.query('SET LOCAL session_replication_role = replica')
      await filler.query(
        `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       SELECT gen_random_uuid(),$1,gen_random_uuid(),'research',gen_random_uuid(),'ready'
       FROM generate_series(1, 99 - $2::int)`,
        [capture.batch.id, await jobs()],
      )
      await filler.query('COMMIT')
    } finally {
      filler.release()
    }
    assert.strictEqual(await jobs(), 99)
    await settleMatch(fixture, reader)
    assert.strictEqual(await jobs(), 99)
    // Images for each lot fits alone; both together pass the limit, so neither is queued.
    const snapshot = (await fixture.http(`/batches/${capture.batch.id}`))
      .value as CaptureSnapshotDto
    const start = await fixture.http(`/batches/${capture.batch.id}/processing`, {
      schema_version: 'bench-intake-processing/1',
      expected_capture_revision: snapshot.revision,
      subject_ids: [a.id, b.id],
      stages: ['images'],
    })
    assert.strictEqual((start.value as { code: string }).code, 'processing_capacity')
    assert.strictEqual(await jobs(), 99)
  })
})
