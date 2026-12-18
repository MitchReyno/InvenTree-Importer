import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { ProcessingEnvelopeDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { acceptEnvelope, claimProcessingCommand } from '#/processing/runner.service.ts'
import { loadProcessingAuthority } from '#/processing/authority.service.ts'
import { processingAttempts, processingMessages } from '#/processing/schema.ts'

useSystemClock()

describe('drizzle-processing-bigint', () => {
  const ABOVE_SAFE_INTEGER = '9007199254740993'
  const NEXT_ATTEMPT = '9007199254740994'
  const PRIOR_SEQUENCE = '9007199254740992'

  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function read(fixture: Fixture, batchId: string): Promise<ProcessingSnapshotDto> {
    const response = await fixture.http(`/batches/${batchId}/processing`)
    assert.strictEqual(response.status, 200)
    return response.value
  }

  async function claim(fixture: Fixture, attemptId: string) {
    const commands = await fixture.db.pool.query(
      `SELECT command.workflow_id,command.payload_bytes FROM command
     JOIN processing_attempt attempt ON attempt.command_id=command.id WHERE attempt.id=$1`,
      [attemptId],
    )
    const retained = commands.rows[0]
    return claimProcessingCommand(
      fixture.runner.pool,
      fixture.config,
      retained.workflow_id,
      strictJson(retained.payload_bytes.toString('utf8')),
      'processing/2',
    )
  }

  test('a session start keeps the capture revision and attempt number above the safe integer range', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        ABOVE_SAFE_INTEGER,
      ])
      const start = () =>
        fixture.http(`/batches/${capture.batch.id}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: ABOVE_SAFE_INTEGER,
          subject_ids: [capture.packetA.id],
          stages: ['research'],
        })
      const started = await start()
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const first = (await read(fixture, capture.batch.id)).jobs[0]
      assert.strictEqual(first.attempt_number, '1')
      const sealed = await fixture.db.pool.query<{ revision: string }>(
        `SELECT i.capture_revision::text AS revision FROM processing_input i
         JOIN processing_attempt a ON a.input_id=i.id WHERE a.id=$1`,
        [first.attempt_id],
      )
      assert.deepEqual(sealed.rows, [{ revision: ABOVE_SAFE_INTEGER }])

      await fixture.db.pool.query('UPDATE processing_attempt SET number=$2 WHERE id=$1', [
        first.attempt_id,
        ABOVE_SAFE_INTEGER,
      ])
      const restarted = await start()
      assert.strictEqual(restarted.status, 202, JSON.stringify(restarted.value))
      const current = (await read(fixture, capture.batch.id)).jobs[0]
      assert.notStrictEqual(current.attempt_id, first.attempt_id)
      assert.strictEqual(current.attempt_number, NEXT_ATTEMPT)
    } finally {
      await fixture.dispose()
    }
  })

  test('a session turn keeps its message sequence above the safe integer range', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
    assert.ok(research)
    await fixture.db.pool.query('UPDATE processing_attempt SET last_sequence=$2 WHERE id=$1', [
      research.attempt_id,
      PRIOR_SEQUENCE,
    ])

    const turn = await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)

    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const stored = await fixture.db.pool.query<{ first: string; last: string; held: string }>(
      `SELECT min(m.sequence)::text AS first, max(m.sequence)::text AS last, a.last_sequence::text AS held
       FROM processing_message m JOIN processing_attempt a ON a.id=m.attempt_id
       WHERE m.attempt_id=$1 GROUP BY a.last_sequence`,
      [research.attempt_id],
    )
    assert.strictEqual(stored.rows[0].first, ABOVE_SAFE_INTEGER)
    assert.strictEqual(stored.rows[0].held, stored.rows[0].last)
    assert.ok(BigInt(stored.rows[0].last) > BigInt(ABOVE_SAFE_INTEGER))
    const job = (await read(fixture, batch.batchId)).jobs.find(
      (item) => item.id === research.job_id,
    )
    assert.ok(job)
    assert.ok(job.proposals.length > 0, 'the read still lists what the turn published')
  })

  test('processing keeps attempt number, capture revision and message sequence above the safe integer range', async () => {
    const fixture = await processingFixture({ profileId: 'synthetic-research/2' })
    try {
      const capture = await fixture.seedCapture()
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        ABOVE_SAFE_INTEGER,
      ])
      const started = await fixture.http(
        `/batches/${capture.batch.id}/processing`,
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: ABOVE_SAFE_INTEGER,
          subject_ids: [capture.packetA.id],
          stages: ['reading'],
        },
        randomUUID(),
      )
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const first = (await read(fixture, capture.batch.id)).jobs[0]
      const firstAuthority = await transaction(fixture.db.pool, (client) =>
        loadProcessingAuthority(client, fixture.config, first.attempt_id!),
      )
      assert.strictEqual(firstAuthority.row.captureRevision.toString(), ABOVE_SAFE_INTEGER)
      assert.strictEqual(firstAuthority.row.number.toString(), '1')

      await fixture.db.pool.query('UPDATE processing_attempt SET number=$2 WHERE id=$1', [
        first.attempt_id,
        ABOVE_SAFE_INTEGER,
      ])
      const restarted = await fixture.http(
        `/batches/${capture.batch.id}/processing`,
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: ABOVE_SAFE_INTEGER,
          subject_ids: [capture.packetA.id],
          stages: ['reading'],
        },
        randomUUID(),
      )
      assert.strictEqual(restarted.status, 202, JSON.stringify(restarted.value))
      const current = (await read(fixture, capture.batch.id)).jobs[0]
      assert.strictEqual(current.attempt_number, NEXT_ATTEMPT)
      const restartedAuthority = await transaction(fixture.db.pool, (client) =>
        loadProcessingAuthority(client, fixture.config, current.attempt_id!),
      )
      assert.strictEqual(restartedAuthority.row.number.toString(), NEXT_ATTEMPT)
      assert.strictEqual(restartedAuthority.row.captureRevision.toString(), ABOVE_SAFE_INTEGER)

      const command = await claim(fixture, current.attempt_id!)
      assert.ok(command)
      await fixture.db.pool.query('UPDATE processing_attempt SET last_sequence=$2 WHERE id=$1', [
        current.attempt_id,
        PRIOR_SEQUENCE,
      ])
      const message: ProcessingEnvelopeDto = {
        schema_version: 'bench-intake-runner/2',
        job_id: command.payload.job_id,
        attempt_id: command.payload.attempt_id,
        command_id: command.payload.command_id,
        input_sha256: command.payload.input_sha256,
        profile_id: 'synthetic-research/2',
        handler_version: 'processing/2',
        sequence: ABOVE_SAFE_INTEGER,
        kind: 'terminal',
        payload: { state: 'ready' },
      }
      assert.strictEqual(
        await acceptEnvelope(fixture.runner.pool, fixture.config, command.channelToken, message),
        'accepted',
      )
      assert.strictEqual(
        await acceptEnvelope(fixture.runner.pool, fixture.config, command.channelToken, message),
        'duplicate',
      )
      const stored = await executeDatabaseQuery(
        queryDatabase(fixture.db.pool)
          .select({
            sequence: processingMessages.sequence,
            lastSequence: processingAttempts.lastSequence,
          })
          .from(processingMessages)
          .innerJoin(processingAttempts, eq(processingAttempts.id, processingMessages.attemptId))
          .where(eq(processingMessages.attemptId, current.attempt_id!)),
      )
      assert.strictEqual(stored[0]?.sequence.toString(), ABOVE_SAFE_INTEGER)
      assert.strictEqual(stored[0]?.lastSequence.toString(), ABOVE_SAFE_INTEGER)

      await expect(() =>
        executeDatabaseQuery(
          queryDatabase(fixture.runner.pool)
            .insert(processingMessages)
            .values({
              id: randomUUID(),
              attemptId: current.attempt_id!,
              sequence: BigInt(ABOVE_SAFE_INTEGER),
              envelopeBytes: Buffer.from('x'),
              envelopeDigest: Buffer.alloc(32),
              disposition: 'stale',
            }),
        ),
      ).rejects.toMatchObject({ code: '23505' })
    } finally {
      await fixture.dispose()
    }
  })
})
